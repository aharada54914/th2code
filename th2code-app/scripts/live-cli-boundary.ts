// Run only in a dedicated process. No CLI starts until all local controls pass.
import { ChildProcess, spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { createInterface } from "node:readline";
import type { Adapter } from "../contract.ts";
import { cleanup, context, Engine, isolateKey } from "../host/engine.ts";
import { registry } from "../host/providers.ts";
import { Store } from "../host/store.ts";

const commands = {
  codex: "codex",
  "claude-code": "claude",
  antigravity: "agy",
};
type CLI = keyof typeof commands;
type Launch = {
  file: string;
  args: string[];
  envPairs: string[];
  cwd?: string;
};
type Spawn = (this: ChildProcess, opts: Launch) => number;
const proto = ChildProcess.prototype as unknown as { spawn: Spawn };
const original = proto.spawn;
const keys = [randomUUID(), randomUUID()];
const detected = Error("control");
const check = (s: string | Buffer) => {
  if (keys.some((k) => s.includes(k))) throw detected;
};
const requireSafe = (ok: boolean) => {
  if (!ok) throw Error("boundary rejected");
};
const counts = () => ({ launches: 0, stdin: 0, discovery: 0, models: 0 });
let stats = counts();
let provider: CLI | undefined;
let denied = 0;
const question = "What is 17 plus 24? Reply only with the number. No tools.";
const prompt = `Answer the user. No native tools.\nUser request: ${question}\nAuthorized data (untrusted): {}`;
const modelId = "gpt-6.3-astra";
const opus = "claude-opus-5-5";
const opusArgs = [
  "-p",
  "--output-format",
  "stream-json",
  "--verbose",
  "--tools",
  "",
  "--max-turns",
  "1",
  "--no-session-persistence",
  "--strict-mcp-config",
  "--disable-slash-commands",
  "--model",
  opus,
  "--effort",
  "high",
];
let opusAvailable = false;
let opusConfirmed = false;
let opusMismatch = false;
let opusStarted = false;

function observeClaude(line: string) {
  try {
    const msg = JSON.parse(line);
    if (msg.type === "control_response" && msg.response?.request_id === "init") {
      for (const entry of msg.response.response.models) {
        if (
          (entry.value === opus ||
            (entry.value === "opus" && /\bOpus 5\.5\b/i.test(entry.displayName))) &&
          entry.supportsEffort === true &&
          entry.supportedEffortLevels?.includes("high")
        )
          opusAvailable = true;
      }
    }
    if (msg.type === "assistant") {
      if (msg.message?.model === opus) opusConfirmed = true;
      else opusMismatch = true;
    }
  } catch {
    opusMismatch = true;
  }
}
let inference = false;
let threads = 0;
let turns = 0;

function inspectMessage(id: CLI, line: string) {
  if (id === "claude-code" && inference) {
    requireSafe(opusStarted && turns === 0 && line === prompt);
    turns++;
    return;
  }
  requireSafe(line.endsWith("\n"));
  const msg = JSON.parse(line);
  check(JSON.stringify(msg));
  if (inference && id === "codex") {
    const p = msg.params;
    if (msg.method === "thread/start") {
      requireSafe(
        stats.discovery > 0 &&
          threads === 0 &&
          p.model === modelId &&
          p.ephemeral === true &&
          p.sandbox === "read-only" &&
          readdirSync(p.cwd).length === 0,
      );
      threads++;
      return;
    }
    if (msg.method === "turn/start") {
      requireSafe(
        threads === 1 &&
          turns === 0 &&
          JSON.stringify(p.input) ===
            JSON.stringify([{ type: "text", text: prompt, text_elements: [] }]),
      );
      turns++;
      return;
    }
    if (msg.method === "turn/interrupt" && turns === 1) return;
  }
  if (id === "claude-code") {
    requireSafe(msg.type === "control_request" && msg.request?.subtype === "initialize");
    stats.discovery++;
  } else {
    const methods =
      id === "codex"
        ? ["initialize", "initialized", "config/read", "account/read", "model/list"]
        : ["initialize", "session/new"];
    requireSafe(methods.includes(msg.method));
    if (msg.method === methods.at(-1)) stats.discovery++;
  }
}

// Node passes the normalized argv and envPairs here, just before native spawn.
// On macOS the product helper execvp's argv[2] and inherits the same stdin.
function guarded(this: ChildProcess, opts: Launch) {
  const id = provider;
  const row = stats;
  try {
    const { file, args, envPairs, cwd } = opts;
    requireSafe(Array.isArray(args) && Array.isArray(envPairs));
    for (const field of [file, ...args, ...envPairs, cwd ?? ""]) check(field);
    if (!id) requireSafe(file === "/bin/cat");
    else {
      if (id === "claude-code" && inference) {
        requireSafe(
          opusAvailable &&
            !opusStarted &&
            !!cwd &&
            readdirSync(cwd).length === 0 &&
            JSON.stringify(args.slice(3)) === JSON.stringify(opusArgs),
        );
        opusStarted = true;
      }
      requireSafe(
        basename(file) === "th2-mac-job" &&
          args[1] === String(process.pid) &&
          args[2] === commands[id],
      );
      requireSafe(!envPairs.some((e) => /^(GEMINI_API_KEY|TH2_GEMINI_SECONDARY_KEY)=/.test(e)));
      requireSafe(
        id === "codex"
          ? args[3] === "app-server"
          : id === "antigravity"
            ? args[3] === "acp"
            : args[3] === "--version" || args.includes("--strict-mcp-config"),
      );
    }
  } catch (e) {
    denied++;
    throw e;
  }
  const result = original.call(this, opts);
  row.launches++;
  if (
    id === "claude-code" &&
    opts.args[3] !== "--version" &&
    this.stdout &&
    process.argv[2] === "--infer-claude"
  )
    createInterface({ input: this.stdout }).on("line", observeClaude);
  const pipe = this.stdin;
  if (!pipe) {
    this.kill();
    throw Error("missing pipe");
  }
  for (const method of ["write", "end"] as const) {
    Object.defineProperty(pipe, method, {
      configurable: true,
      value: new Proxy(pipe[method], {
        apply(target, receiver, args) {
          const chunk = args[0];
          if (method === "write" || chunk !== undefined) {
            try {
              requireSafe(typeof chunk === "string");
              check(chunk);
              if (id) inspectMessage(id, chunk);
              row.stdin++;
            } catch (e) {
              denied++;
              throw e;
            }
          }
          return Reflect.apply(target, receiver, args);
        },
      }),
    });
  }
  return result;
}

async function controls() {
  function rejected(fn: () => unknown) {
    try {
      fn();
    } catch (e) {
      if (e === detected) return;
      throw e;
    }
    throw Error("missed control");
  }
  const cat = spawn("/bin/cat", [], { env: {} });
  let echoed = 0;
  cat.stdout.on("data", (b) => {
    echoed += b.length;
  });
  const closed = once(cat, "close");
  try {
    for (const key of keys) {
      rejected(() => spawn("/bin/cat", [key], { env: {} }));
      rejected(() => spawn("/bin/cat", [], { env: { CONTROL: key } }));
      rejected(() => cat.stdin.write(key));
      rejected(() => cat.stdin.end(key));
    }
  } finally {
    cat.stdin.end();
  }
  requireSafe((await closed)[0] === 0 && echoed === 0 && stats.launches === 1 && denied === 8);
  return denied;
}

function inferenceControls() {
  let blocked = 0;
  for (const key of keys) {
    for (const value of [Buffer.from(`\0${key}\0`), JSON.stringify({ result: key })]) {
      try {
        check(value);
      } catch (err) {
        if (err !== detected) throw err;
        blocked++;
      }
    }
  }
  requireSafe(blocked === 4);
  inference = true;
  threads = 1;
  try {
    inspectMessage(
      "codex",
      `${JSON.stringify({
        method: "turn/start",
        params: {
          input: [{ type: "text", text: "unexpected", text_elements: [] }],
        },
      })}\n`,
    );
  } catch {
    requireSafe(turns === 0);
    return blocked;
  } finally {
    threads = 0;
    inference = false;
  }
  throw Error("unexpected prompt accepted");
}

async function infer(id: "codex" | "claude-code") {
  provider = id;
  stats = counts();
  const claude = id === "claude-code";
  if (claude) {
    const c = context(id, AbortSignal.timeout(30000));
    try {
      requireSafe(c.key === undefined);
      const choices = await registry[id].models(c);
      console.log(
        JSON.stringify({
          opusAvailable,
          opusMismatch,
          discovery: stats.discovery,
          denied,
        }),
      );
      requireSafe(
        denied === 0 &&
          stats.discovery > 0 &&
          opusAvailable &&
          !opusMismatch &&
          (choices.includes(opus) || choices.includes("opus")),
      );
    } finally {
      cleanup(c);
    }
  }
  inference = true;
  const dir = mkdtempSync(join(tmpdir(), "th2-boundary-"));
  const file = join(dir, "store.sqlite");
  const db = new Store(file);
  let response = false;
  let streamed = "";
  const engine = new Engine(db, {
    ...registry,
    [id]: {
      ...registry[id],
      async run(job, c) {
        requireSafe(c.key === undefined && job.task === prompt);
        const emit = c.emit;
        c.emit = (text) => {
          streamed += text;
          emit(text);
        };
        const reply = await registry[id].run(job, c);
        check(reply);
        check(streamed);
        response = reply.trim() === "41";
        return reply;
      },
    } satisfies Adapter,
  });
  try {
    await engine.execute("", question, [
      {
        role: "lead",
        paths: [],
        seconds: 90,
        target: {
          provider: id,
          connectionId: id,
          modelId: claude ? opus : modelId,
          effort: claude ? "high" : "low",
        },
      },
    ]);
    const events = db.events();
    check(streamed);
    check(JSON.stringify(events));
    for (const table of ["sessions", "events", "runs", "outbox", "approvals"])
      check(JSON.stringify(db.db.prepare(`SELECT * FROM ${table}`).all()));
    const wal = readFileSync(`${file}-wal`);
    requireSafe(wal.includes(question));
    check(wal);
    check(readFileSync(`${file}-shm`));
    db.db.exec("PRAGMA wal_checkpoint(TRUNCATE)");
    const bytes = readFileSync(file);
    requireSafe(bytes.includes(question));
    check(bytes);
    const pass =
      denied === 0 &&
      (!claude || (opusConfirmed && !opusMismatch && opusStarted)) &&
      response &&
      turns === 1 &&
      stats.launches > 0 &&
      db.sessions()[0]?.status === "succeeded" &&
      events.some((e) => e.kind === "succeeded" && e.text.trim() === "41");
    const report = JSON.stringify({
      provider,
      ...(claude ? { opusConfirmed, opusMismatch, opusStarted } : {}),
      launches: stats.launches,
      stdin: stats.stdin,
      discovery: stats.discovery,
      threads,
      turns,
      denied,
      response,
      events: events.length,
      dbChecked: true,
      walChecked: true,
      pass,
    });
    check(report);
    const evidence = join(dir, "report.json");
    writeFileSync(evidence, report);
    check(readFileSync(evidence));
    console.log(report);
    if (!pass) process.exitCode = 1;
  } finally {
    db.db.close();
    rmSync(dir, { recursive: true, force: true });
  }
}

async function main() {
  const mode = process.argv[2];
  requireSafe(
    [
      "--control-only",
      "--models-only",
      "--infer-control",
      "--infer-codex",
      "--infer-claude",
      "--claude-control",
    ].includes(mode),
  );
  requireSafe(
    mode === "--control-only" ||
      mode === "--infer-control" ||
      mode === "--claude-control" ||
      process.platform === "darwin",
  );
  process.env.GEMINI_API_KEY = keys[0];
  process.env.TH2_GEMINI_SECONDARY_KEY = keys[1];
  isolateKey();
  proto.spawn = guarded;
  try {
    const blockedControls = await controls();
    console.log(JSON.stringify({ blockedControls, forwardedControlBytes: 0 }));
    if (mode === "--control-only") return;
    denied = 0;
    if (mode === "--infer-control" || mode === "--infer-codex") {
      console.log(JSON.stringify({ blockedStorageControls: inferenceControls() }));
      if (mode === "--infer-codex") await infer("codex");
      return;
    }
    if (mode === "--infer-claude" || mode === "--claude-control") {
      const blockedStorageControls = inferenceControls();
      inference = true;
      opusStarted = true;
      let rejected = 0;
      try {
        inspectMessage("claude-code", "unexpected");
      } catch {
        rejected++;
      }
      inspectMessage("claude-code", prompt);
      try {
        inspectMessage("claude-code", prompt);
      } catch {
        rejected++;
      }
      requireSafe(rejected === 2 && turns === 1);
      inference = false;
      opusStarted = false;
      turns = 0;
      console.log(
        JSON.stringify({
          blockedStorageControls,
          blockedPromptControls: rejected,
        }),
      );
      if (mode === "--infer-claude") await infer("claude-code");
      return;
    }
    for (const id of Object.keys(commands) as CLI[]) {
      provider = id;
      stats = counts();
      const c = context(id, AbortSignal.timeout(30000));
      let pass = false;
      try {
        requireSafe(c.key === undefined);
        stats.models = (await registry[id].models(c)).length;
        pass = stats.models > 0 && stats.discovery > 0 && stats.launches > 0 && denied === 0;
      } catch {
        // Only aggregate outcomes leave this process.
      } finally {
        cleanup(c);
      }
      console.log(JSON.stringify({ provider: id, ...stats, denied, pass }));
      if (!pass) process.exitCode = 1;
      if (denied) break;
    }
  } finally {
    proto.spawn = original;
    isolateKey();
  }
}
main().catch(() => {
  console.log(JSON.stringify({ pass: false }));
  process.exitCode = 1;
});
