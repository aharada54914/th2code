import { test } from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import {
  mkdtempSync,
  mkdirSync,
  readFileSync,
  writeFileSync,
  rmSync,
  symlinkSync,
  existsSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { localProtocol } from "../host/localProtocol.ts";
import { Development, previewURL, localPreview } from "../host/workspace.ts";
import { launchSpec } from "../host/workJobs.ts";
import type { Step } from "../work.ts";

function fixture(t: import("node:test").TestContext, approve = true) {
  const root = mkdtempSync(join(tmpdir(), "th2-work-"));
  const d = new Development(
    () => root,
    async () => approve,
    () => {},
  );
  t.after(() => {
    d.jobs.stopAll();
    rmSync(root, { recursive: true, force: true });
  });
  async function start(steps: Step[]) {
    return (await d.handle(root, { op: "run", steps })).id!;
  }
  async function finish(id: string) {
    const limit = Date.now() + 10000;
    for (;;) {
      const job = d.jobs.list(root).find((j) => j.id === id)!;
      if (!job.running) return job;
      assert(Date.now() < limit, "job did not exit");
      await delay(15);
    }
  }
  return { d, root, start, finish };
}
test("project-scoped files, nested instructions, untracked edits and conflict-safe rollback", async (t) => {
  const { d, root } = fixture(t);
  const file = "src/試験.txt";
  const send = (raw: unknown) => d.handle(root, raw);
  await send({ op: "write", value: file, previous: null, text: "alpha" });
  await send({ op: "write", value: file, previous: "alpha", text: "beta" });
  assert.deepEqual((await send({ op: "search", value: "beta" })).files, [file]);
  await send({ op: "undo", value: "" });
  assert.equal(readFileSync(join(root, file), "utf8"), "alpha");
  await send({ op: "delete", value: file });
  await send({ op: "undo", value: "" });
  assert.equal(readFileSync(join(root, file), "utf8"), "alpha");
  writeFileSync(join(root, file), "changed");
  await assert.rejects(send({ op: "undo", value: "" }), /変更/);
  for (const value of [
    "../outside",
    ".env",
    ".git/config",
    "/etc/passwd",
    "src/../../outside",
    "C:\\file",
  ])
    await assert.rejects(send({ op: "read", value }));
  if (process.platform !== "win32") {
    symlinkSync(tmpdir(), join(root, "link"));
    await assert.rejects(
      send({ op: "write", value: "link/outside", previous: null, text: "x" }),
      /リンク/,
    );
  }
  writeFileSync(join(root, "AGENTS.md"), "parent");
  writeFileSync(join(root, "src/AGENTS.md"), "child");
  assert.match((await send({ op: "instructions", value: file })).text!, /parent[\s\S]+child/);
  const path = join(root, ".agents/skills/example/SKILL.md");
  mkdirSync(join(root, ".agents/skills/example"), { recursive: true });
  writeFileSync(path, "---\nname: example\ndescription: test\n---\nhello");
  assert((await send({ op: "skills" })).skills?.some((s) => s.path === path));
  assert.match((await send({ op: "skill", value: path })).text!, /hello/);
  await assert.rejects(send({ op: "skill", value: join(root, file) }));
});
test("unapproved actions, cross-project access and external previews fail closed", async (t) => {
  const { root, d, start } = fixture(t, false);
  await assert.rejects(start([{ kind: "shell", command: "echo hello" }]), /キャンセル/);
  await assert.rejects(
    d.handle(root, { op: "write", value: "a", text: "abc", previous: null }),
    /キャンセル/,
  );
  assert(!existsSync(join(root, "a")));
  await assert.rejects(d.handle(root + "X", { op: "browse", value: "" }));
  for (const url of [
    "https://ingest.t3.codes",
    "file:///tmp",
    "http://localhost.example.org",
    "http://localhost@foo",
    "http://u:p@localhost",
  ])
    assert.throws(() => previewURL(url));
  assert.equal(previewURL("http://127.0.0.1:1234/").port, "1234");
});
test(
  "local workflows run in parallel, stop on error and accept terminal input",
  { skip: process.platform !== "linux" },
  async (t) => {
    const { d, root, start, finish } = fixture(t);
    const shell = (command: string): Step => ({ command, kind: "shell" });
    const a = await start([shell("read name; echo received-$name")]);
    const b = await start([shell("echo first"), shell("exit 4"), shell("echo unreachable")]);
    const result = await finish(b);
    assert.equal(result.code, 4);
    assert.equal(result.output.includes("unreachable"), false);
    d.jobs.control(root, a, "answer");
    assert.match((await finish(a)).output, /received-answer/);
    const c = await start([shell("sleep 30")]);
    d.jobs.control(root, c);
    assert.notEqual((await finish(c)).code, 0);
  },
);
test(
  "MCP tools and ACP prompts with offline JSON-RPC children",
  { skip: process.platform !== "linux" },
  async (t) => {
    const { start, finish } = fixture(t);
    const code = `require("node:readline").createInterface({input:process.stdin}).on("line",line=>{
   const {method,id,params}=JSON.parse(line);
   if(!id)return;
   if(method==="session/prompt") console.log(JSON.stringify({method:"session/update",params:{update:{sessionUpdate:"agent_message_chunk",content:{text:params.prompt[0].text}}}}));
   console.log(JSON.stringify({id,result:{sessionId:"1",stopReason:"end_turn",tools:["echo"],method}}))
 })`;
    for (const kind of ["acp", "mcp"] as const) {
      const result = await finish(
        await start([
          {
            kind,
            command: process.execPath,
            args: ["-e", code],
            input: kind === "acp" ? "hello" : "",
          },
        ]),
      );
      assert.equal(result.code, 0, result.output);
      assert.match(result.output, kind === "acp" ? /hello/ : /tools\/list/);
    }
  },
);
test("ACP checks the selected model before prompting", async () => {
  const code = `
    const { options, reply } = JSON.parse(process.argv[1]);
    require("node:readline").createInterface({ input: process.stdin }).on("line", line => {
      const { method, id, params } = JSON.parse(line);
      console.error(method, params.configId ?? "-", params.value ?? params.modelId ?? "-");
      const result = method === "session/new" ? { sessionId: "1", configOptions: options }
        : method === "session/prompt" ? { stopReason: "end_turn" }
        : method.startsWith("session/set_") && params.configId !== "autopilot" ? reply : {};
      console.log(JSON.stringify({ jsonrpc: "2.0", id, result }));
    });
  `;
  async function check(configId: string, reply: object, mismatch = false, model = "wanted") {
    const options: object[] = [{ id: "autopilot" }];
    if (configId)
      options.push({
        id: configId,
        category: configId === "model" ? undefined : "model",
        currentValue: "initial",
      });
    const child = spawn(process.execPath, ["-e", code, JSON.stringify({ options, reply })]);
    const closed = once(child, "close");
    let calls = "";
    child.stderr.setEncoding("utf8").on("data", (chunk) => (calls += chunk));
    const run = localProtocol(
      child,
      { kind: "acp", command: process.execPath, model, input: "private" },
      process.cwd(),
      () => {},
      async () => false,
      new AbortController().signal,
    );
    if (mismatch)
      await assert.rejects(run, { message: "ACP モデル不一致 (指定: wanted, 実際: other)" });
    else await run;
    assert.equal((await closed)[0], 0, calls);
    const expected = [
      "initialize - -",
      "session/new - -",
      "session/set_config_option autopilot off",
    ];
    const requested = model.trim();
    if (requested)
      expected.push(
        configId
          ? `session/set_config_option ${configId} ${requested}`
          : `session/set_model - ${requested}`,
      );
    if (!mismatch) expected.push("session/prompt - -");
    assert.deepEqual(calls.trim().split(/\r?\n/), expected);
  }
  await check(
    "engine",
    {
      configOptions: [{ id: "engine", currentValue: "other", name: "private" }],
    },
    true,
  );
  await check("model", { configOptions: [{ id: "model", currentValue: "other" }] }, true);
  await check("model", { configOptions: [{ id: "model", currentValue: "wanted" }] });
  await check("model", { configOptions: [{ id: "model", currentValue: "" }] });
  await check("engine", {});
  const configOptions = [{ id: "model", category: "model", currentValue: "unrelated" }];
  await check("engine", { configOptions });
  await check("engine", { configOptions, models: { currentModelId: "other" } }, true);
  await check(
    "engine",
    { configOptions, models: { currentModelId: "wanted" }, currentModelId: "other" },
    true,
  );
  await check("engine", { currentModelId: "wanted" }, false, " wanted ");
  await check("", { currentModelId: "other" }, true, " wanted ");
  await check("model", {}, false, " \t ");
  await check("model", { currentModelId: "other" }, false, " auto ");
  await check("", { models: { currentModelId: "other" } }, true);
  await check("", { currentModelId: "other" }, true);
  await check("", { currentModelId: "wanted" });
  await check("", {});
  await check("model", {}, false, "");
  await check("model", { currentModelId: "other" }, false, "auto");
});

test("development CLI enables native actions without bypassing sandbox or permissions", () => {
  const codex = launchSpec({ command: "codex", kind: "agent", input: "private" }, ["photo.png"]);
  assert.equal(codex.stdin, "private");
  assert.deepEqual(codex.args, [
    "exec",
    "--sandbox",
    "workspace-write",
    "--image",
    "photo.png",
    "-",
  ]);
  const claude = launchSpec({ command: "claude", kind: "agent", input: "private" }, []);
  assert(!claude.args.includes("--tools"));
  assert(!claude.args.includes("--dangerously-skip-permissions"));
});

test(
  "Git commits and worktrees operate on the selected offline fixture only",
  { skip: process.platform !== "linux" },
  async (t) => {
    const { root, start, finish } = fixture(t);
    const git = async (command: string, ...args: string[]) => {
      const job = await finish(await start([{ kind: "git", command, args }]));
      assert.equal(job.code, 0, job.output);
      return job.output;
    };
    await git("init", "-b", "main");
    await git("config", "user.name", "offline");
    await git("config", "user.email", "offline@example.invalid");
    await git("config", "commit.gpgsign", "false");
    writeFileSync(join(root, "sample.txt"), "sample");
    await git("add", "--", "sample.txt");
    await git("commit", "-m", "initial");
    await git("switch", "-c", "testing");
    await git("switch", "--", "main");
    await git("worktree", "add", "--", "other");
    assert.match(await git("worktree", "list"), /other/);
    await git("worktree", "remove", "--", "other");
    assert.equal(existsSync(join(root, "other")), false);
  },
);

test("configured Gemini keys cannot enter development tasks through text, files or image bytes", async (t) => {
  const { root, d, start } = fixture(t);
  const saved = process.env.GEMINI_API_KEY;
  const key = "synthetic-key-private-canary";
  process.env.GEMINI_API_KEY = key;
  t.after(() => {
    if (saved === undefined) delete process.env.GEMINI_API_KEY;
    else process.env.GEMINI_API_KEY = saved;
  });
  writeFileSync(join(root, "AGENTS.md"), key);
  await assert.rejects(d.handle(root, { op: "instructions", value: "" }), /秘密値/);
  await assert.rejects(start([{ kind: "agent", command: "codex", input: key }]), /秘密値/);
  await assert.rejects(
    start([
      {
        kind: "agent",
        command: "codex",
        images: [
          {
            name: "input.png",
            data: "data:image/png;base64," + Buffer.from(key).toString("base64"),
          },
        ],
      },
    ]),
    /秘密値/,
  );
  assert.deepEqual(d.jobs.list(root), []);
});

test("preview allows only local reads and forwards neither redirects nor credentials", async (t) => {
  const { createServer } = await import("node:http");
  const hits: string[] = [];
  const server = createServer((request, response) => {
    hits.push(request.url ?? "");
    if (request.url === "/redirect") {
      response.writeHead(302, { location: "/unexpected" });
      response.end();
    } else {
      response.end(request.headers.authorization || request.headers.cookie || "local");
    }
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  t.after(() => server.close());
  const address = server.address();
  assert(address && typeof address !== "string");
  const target = previewURL("http://127.0.0.1:" + address.port + "/");
  const response = await localPreview(
    target,
    new Request(target, { headers: { authorization: "dummy", cookie: "synthetic" } }),
  );
  assert.equal(await response.text(), "local");
  assert.equal((await localPreview(target, new Request(target + "redirect"))).status, 403);
  assert.equal((await localPreview(target, new Request(target, { method: "POST" }))).status, 403);
  assert.equal((await localPreview(target, new Request("http://localhost:3000/"))).status, 403);
  await assert.rejects(localPreview(target, new Request("https://ingest.t3.codes/")));
  assert.deepEqual(hits, ["/", "/redirect"]);
});
