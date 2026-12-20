import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { Engine, providers, command } from "../host/engine.ts";
import { Store } from "../host/store.ts";
import { registry } from "./replay.ts";
import type { Adapter, Member, Provider } from "../contract.ts";
import { fixture } from "../scripts/fixture.mjs";
function member(provider: Provider, role: Member["role"], paths: string[] = []): Member {
  return {
    role,
    target: { provider, modelId: provider + "-local", connectionId: provider },
    paths,
    seconds: 10,
  };
}
test("A02 independent children, negative control, reviewed hash, parent delivery", async (t) => {
  const cwd = fixture();
  t.after(() => rmSync(cwd, { recursive: true, force: true }));
  const store = new Store(":memory:");
  let finalPrompt = "";
  const engine = new Engine(store, {
    ...registry,
    codex: {
      ...registry.codex,
      async run(job, context) {
        if (job.task.startsWith("Summarize")) finalPrompt = job.task;
        return registry.codex.run(job, context);
      },
    },
  });
  const paths = ["src/label.js", "test/label.test.js"];
  await engine.execute(cwd, readFileSync(join(cwd, "USER-TASK.md"), "utf8"), [
    member("codex", "lead", paths),
    member("claude-code", "implement", [paths[0]]),
    member("gemini-api", "test", [paths[1]]),
    member("antigravity", "review", paths),
  ]);
  const events = store.events();
  assert.equal(store.sessions()[0].status, "succeeded", JSON.stringify(events.slice(-2)));
  const find = (agent: number, kind: string) =>
    events.find((e) => e.agent === agent && e.kind === kind)!;
  assert.ok(find(2, "running").seq < find(1, "succeeded").seq);
  assert.equal(find(3, "review").text, find(0, "applied").text);
  assert.match(find(0, "command").text, /exit 1[\s\S]*trim whitespace/);
  assert.match(finalPrompt, /旧実装 \+ 新テスト exit 1 \(ERR_ASSERTION\)[\s\S]*node --test exit 0/);
  assert.match(events.at(-1)!.text, /exit 0/);
  assert.match(readFileSync(join(cwd, paths[0]), "utf8"), /value.trim/);
  assert.deepEqual(store.deliver(store.sessions()[0].id), []);
});
test("A03 all distinct provider pairs preserve routing, no duplicate delivery", async () => {
  for (const p of providers)
    for (const q of providers) {
      const calls: string[] = [];
      const ports = Object.fromEntries(
        providers.map((v) => [
          v,
          {
            async models() {
              return [];
            },
            async run(j) {
              calls.push(v + " " + j.target.modelId);
              return calls.length === 1 ? '{"jobs":[1]}' : "ok";
            },
          } satisfies Adapter,
        ]),
      ) as unknown as Record<Provider, Adapter>;
      const engine = new Engine(new Store(":memory:"), ports);
      const child = member(q, "custom");
      child.target.modelId = "different";
      await engine.execute("", "request", [member(p, "lead"), child]);
      assert.deepEqual(calls, [p + " " + p + "-local", q + " different", p + " " + p + "-local"]);
    }
});
test("A04 A07 simultaneous same native ID, duplicate reply, cancellation", async () => {
  const store = new Store(":memory:");
  let ready!: () => void;
  const both = new Promise<void>((r) => (ready = r));
  let count = 0;
  const adapter: Adapter = {
    async models() {
      return [];
    },
    async run(job, c) {
      if (job.role === "lead") return '{"jobs":[1,2]}';
      const result = c.ask("same", job.agentId, ["no"]);
      if (++count === 2) ready();
      return result;
    },
  };
  const engine = new Engine(store, { ...registry, codex: adapter });
  const running = engine.execute("", "task", [
    member("codex", "lead"),
    member("codex", "custom"),
    member("codex", "custom"),
  ]);
  await both;
  const [a, b] = [...engine.pending.keys()];
  assert.throws(() => engine.reply(a, "yes"));
  engine.reply(a, "no");
  assert.throws(() => engine.reply(a, "no"));
  engine.stop(store.sessions()[0].id);
  assert.throws(() => engine.reply(b, "no"));
  await running;
  assert.equal(store.sessions()[0].status, "cancelled");
  assert.equal(engine.active.size, 0);
  assert.equal(store.events().filter((e) => e.kind === "applied").length, 0);
});
test("A05 A09 no policy editing or excessive delegation", () => {
  for (const x of [
    { type: "policy" },
    { type: "state", approval: true },
    {
      type: "start",
      members: Array(5).fill(member("codex", "lead")),
      task: "x",
    },
  ])
    assert.throws(() => command.parse(x));
});
test("A07 cancel queued child before planning ends, siblings continue within two slots", async () => {
  const store = new Store(":memory:");
  let max = 0,
    active = 0;
  const calls: number[] = [];
  const adapter: Adapter = {
    async models() {
      return [];
    },
    async run(j) {
      if (j.role === "lead") return '{"jobs":[1,2,3]}';
      max = Math.max(max, ++active);
      calls.push(Number(j.agentId.split("/")[1]));
      await new Promise((r) => setTimeout(r, 10));
      active--;
      return "yes";
    },
  };
  const engine = new Engine(store, { ...registry, codex: adapter });
  const run = engine.execute("", "task", [
    member("codex", "lead"),
    ...Array.from({ length: 3 }, () => member("codex", "custom")),
  ]);
  engine.stop(store.sessions()[0].id, 3);
  await run;
  assert.deepEqual(calls, [1, 2]);
  assert.equal(max, 2);
  assert.equal(store.sessions()[0].status, "failed");
});
test("A05 test writers cannot replace source or remove existing cases", async (t) => {
  const cwd = fixture();
  t.after(() => rmSync(cwd, { recursive: true, force: true }));
  for (const [p, role] of [
    ["src/label.js", "test"],
    ["test/label.test.js", "test"],
    ["test/label.test.js", "implement"],
  ] as const) {
    const store = new Store(":memory:");
    const adapter: Adapter = {
      async models() {
        return [];
      },
      async run(j) {
        if (j.role === "lead") return '{"jobs":[1]}';
        return JSON.stringify({
          files: { [p]: "// delete all" },
          summary: "unsafe",
        });
      },
    };
    const engine = new Engine(store, { ...registry, codex: adapter });
    await engine.execute(cwd, "request", [
      member("codex", "lead", [p]),
      member("codex", role, [p]),
    ]);
    assert.equal(store.sessions()[0].status, "failed");
    assert.ok(
      store
        .events()
        .some((e) => e.agent === 1 && e.kind === "failed" && /担当外|追記/.test(e.text)),
    );
  }
});
test("A04 follow-up stays with the child after completion without sibling history, tools or new deliveries", async () => {
  const db = new Store(":memory:");
  const team = [
    member("codex", "lead"),
    member("claude-code", "implement"),
    member("codex", "custom"),
  ];
  db.open({
    id: "old",
    task: "original",
    project: "repo",
    members: team,
    status: "succeeded",
  });
  db.event("old", 1, "succeeded", "own-result");
  db.event("old", 2, "succeeded", "private-sibling");
  let calls = 0;
  const engine = new Engine(db, {
    ...registry,
    "claude-code": {
      async models() {
        return [];
      },
      async run(job, c) {
        calls++;
        assert.equal(job.sessionId, "old");
        assert.equal(job.agentId, "old/1");
        assert.equal(job.role, "implement");
        assert.match(job.task, /own-result/);
        assert.doesNotMatch(job.task, /private-sibling/);
        if (calls === 2) assert.match(job.task, /first-answer/);
        await assert.rejects(c.tool("propose", {}), /参照のみ/);
        return calls === 1 ? "first-answer" : "next-answer";
      },
    },
  });
  await assert.rejects(engine.follow("other", "old", 1, "ask"));
  await assert.rejects(engine.follow("repo", "old", 3, "ask"));
  await engine.follow("repo", "old", 1, "first");
  await engine.follow("repo", "old", 1, "next");
  assert.equal(calls, 2);
  assert.equal(db.sessions().length, 1);
  assert.equal(db.sessions()[0].status, "succeeded");
  assert.equal(db.events().at(-1)?.text, "next-answer");
  assert.equal(db.events().at(-1)?.agent, 1);
  assert.equal(db.db.prepare("SELECT COUNT(*) AS n FROM outbox").get()?.n, 0);
});
for (const decision of ["retry", "decline", "stop", "timeout", "failsAgain"]) {
  test("A09 one-shot child retry " + decision, async () => {
    const store = new Store(":memory:");
    const calls: string[] = [];
    let stale: (s: string) => void = () => {};
    const adapter: Adapter = {
      async models() {
        return [];
      },
      async run(j, c) {
        const i = Number(j.agentId.split("/").at(-1));
        calls.push(i + "/" + j.attempt);
        if (!i) {
          if (j.task.startsWith("Plan")) return '{"jobs":[1,2]}';
          assert.match(j.task, /sibling/);
          assert.match(j.task, /recovered/);
          assert.doesNotMatch(j.task, /429/);
          return "summary";
        }
        if (i === 1) return "sibling";
        if (j.attempt === 1) {
          stale = c.emit;
          throw Error("429");
        }
        stale("late");
        if (decision === "failsAgain") throw Error("429");
        return "recovered";
      },
    };
    const engine = new Engine(
      store,
      { ...registry, codex: adapter },
      decision === "timeout" ? 40 : 2000,
    );
    const result = engine.execute("repo", "task", [
      member("codex", "lead"),
      member("codex", "custom"),
      member("codex", "custom"),
    ]);
    for (let n = 0; n < 100 && !engine.retries.size; n++)
      await new Promise((r) => setTimeout(r, 1));
    const [key] = engine.retries.keys();
    assert.ok(key);
    const id = store.sessions()[0].id;
    assert.throws(() => store.begin(id, "invalid", 1, 2));
    if (decision === "stop") engine.stop(id);
    else if (decision !== "timeout") engine.decideRetry(key, decision !== "decline");
    await result;
    assert.throws(() => engine.decideRetry(key, true));
    assert.equal(engine.retries.size, 0);
    assert.equal(engine.active.size, 0);
    assert.equal(
      store.events().some((e) => e.text === "late"),
      false,
    );
    const retried = decision === "retry" || decision === "failsAgain";
    assert.deepEqual(calls, [
      "0/1",
      "1/1",
      "2/1",
      ...(retried ? ["2/2"] : []),
      ...(decision === "retry" ? ["0/1"] : []),
    ]);
    assert.equal(
      store.sessions()[0].status,
      decision === "retry" ? "succeeded" : decision === "stop" ? "cancelled" : "failed",
    );
    const rows = store.db
      .prepare("SELECT id,status FROM runs WHERE agent=2 ORDER BY attempt")
      .all();
    assert.equal(rows[0].status, "failed");
    if (retried) assert.notEqual(rows[0].id, rows[1].id);
    assert.equal(
      store.db.prepare("SELECT count(*) n FROM outbox WHERE delivered=1").get()?.n,
      decision === "retry" ? 2 : 0,
    );
    store.db.close();
  });
}

for (const answered of [false, true])
  test("A04 changed request expires the run, answered=" + answered, async () => {
    const store = new Store(":memory:");
    let exposed = -1,
      alias = false,
      results: string[] = [];
    const adapter: Adapter = {
      async models() {
        return [];
      },
      async run(_job, c) {
        const options = ["no"];
        const first = c.ask("same", "read", options);
        const key = [...engine.pending.keys()][0];
        options.push("yes");
        alias = engine.pending.get(key)!.card.options.includes("yes");
        if (answered) engine.reply(key, "no");
        const next = c.ask("same", "write", ["yes"]);
        exposed = engine.pending.size;
        for (const id of engine.pending.keys()) engine.reply(id, "yes");
        results = (await Promise.allSettled([first, next])).map((r) => r.status);
        return "ignored";
      },
    };
    const engine = new Engine(store, { ...registry, codex: adapter });
    await engine.execute("", "task", [member("codex", "lead")]);
    assert.equal(exposed, 0);
    assert.equal(alias, false);
    assert.deepEqual(results, [answered ? "fulfilled" : "rejected", "rejected"]);
    assert.equal(store.sessions()[0].status, "failed");
    assert.equal(engine.pending.size, 0);
  });

test("A02 test-only additions preserve the original suite and reject ambiguous or out-of-scope payloads", async (t) => {
  const path = "test/label.test.js";
  const addition = 'test("trim whitespace",()=>assert.equal(normalizeLabel("　 hi "), "hi"));\n';
  const append = { [path]: addition };
  for (const payload of [
    { append },
    { append, files: { [path]: addition } },
    { append: { "src/label.js": addition } },
    { append: { "test/other.test.js": addition } },
    { append: { [path]: "  " } },
    { append: {} },
  ]) {
    const cwd = fixture();
    const store = new Store(":memory:");
    t.after(() => {
      store.db.close();
      rmSync(cwd, { recursive: true, force: true });
    });
    const before = readFileSync(join(cwd, path), "utf8");
    const engine = new Engine(store, {
      ...registry,
      "gemini-api": {
        ...registry["gemini-api"],
        async run(job) {
          assert.match(job.task, /"append":/);
          assert.ok(job.task.includes(JSON.stringify(before)));
          return JSON.stringify({ ...payload, summary: "test" });
        },
      },
    });
    const both = ["src/label.js", path];
    await engine.execute(cwd, "trim", [
      member("codex", "lead", both),
      member("claude-code", "implement", [both[0]]),
      member("gemini-api", "test", [path]),
      member("antigravity", "review", both),
    ]);
    const ok = payload.append === append && !("files" in payload);
    assert.equal(
      store.sessions()[0].status,
      ok ? "succeeded" : "failed",
      JSON.stringify(store.events().slice(-4)),
    );
    assert.equal(readFileSync(join(cwd, path), "utf8"), ok ? before + addition : before);
  }
});
