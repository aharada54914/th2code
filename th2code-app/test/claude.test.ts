import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { readQuotas } from "../host/quota.ts";
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { PassThrough } from "node:stream";
import { test } from "node:test";

import type { Context, Job } from "../contract.ts";
import { createClaude, type Spawn } from "../adapters/claude.ts";
import { windowsExe } from "../adapters/process-group.ts";

test("Windows Claude は同居する npm shim や別名の実行先にフォールバックしない", () => {
  const env = { Path: "C:\\npm;C:\\native" };
  const files = new Set([
    "C:\\npm\\claude.cmd",
    "C:\\npm\\wrapper.ps1",
    "C:\\npm\\node_modules\\@anthropic-ai\\claude-code\\cli.js",
    "C:\\native\\claude.exe",
  ]);
  const resolve = (name: string) => windowsExe(name, env, (p) => files.has(p));
  assert.equal(resolve("claude"), "C:\\native\\claude.exe");
  assert.throws(() => resolve("C:\\npm\\wrapper.ps1"), /\.exe/);
  assert.throws(() => resolve("wrapper"), /\.exe/);
  files.delete("C:\\native\\claude.exe");
  assert.throws(() => resolve("claude"), /\.exe/);
});

/* ---------- 偽の Claude CLI ---------- */

class FakeChild extends EventEmitter {
  stdin = new PassThrough();
  stdout = new PassThrough();
  stderr = new PassThrough();
  signals: string[] = [];
  closed = false;

  kill(signal: NodeJS.Signals = "SIGTERM"): boolean {
    this.signals.push(signal);
    this.exit(null);
    return true;
  }

  line(value: unknown): void {
    this.stdout.write(`${JSON.stringify(value)}\n`);
  }

  exit(code: number | null): void {
    if (this.closed) return;
    this.closed = true;
    this.stdout.end();
    this.stderr.end();
    setImmediate(() => this.emit("close", code, null));
  }
}

type Call = {
  command: string;
  args: string[];
  cwd: string;
  env: NodeJS.ProcessEnv;
  stdin: string;
  child: FakeChild;
};

function harness(script: (child: FakeChild, call: Call) => void) {
  const calls: Call[] = [];
  const spawn: Spawn = (command, args, options) => {
    const child = new FakeChild();
    const call: Call = {
      command,
      args,
      cwd: options.cwd,
      env: options.env,
      stdin: "",
      child,
    };
    child.stdin.on("data", (chunk: Buffer | string) => {
      call.stdin += String(chunk);
    });
    calls.push(call);
    setImmediate(() => script(child, call));
    return child;
  };
  return { spawn, calls };
}

const success = (child: FakeChild, text = "最終回答") => {
  child.line({ type: "system", subtype: "init" });
  child.line({
    type: "assistant",
    message: { content: [{ type: "text", text: "途中経過" }] },
  });
  child.line({
    type: "result",
    subtype: "success",
    is_error: false,
    result: text,
  });
  child.exit(0);
};

function context(over: Partial<Context> = {}) {
  const emitted: string[] = [];
  const abort = new AbortController();
  const c: Context = {
    cwd: "/work/project",
    env: {
      PATH: "/usr/bin",
      HOME: "/home/u",
      OPENAI_API_KEY: "sk-openai-dummy",
      GEMINI_API_KEY: "g-dummy",
    },
    signal: abort.signal,
    emit: (text) => {
      emitted.push(text);
    },
    ask: async () => "",
    tool: async () => "",
    ...over,
  };
  return { c, emitted, abort };
}

function job(over: Partial<Job> = {}): Job {
  return {
    sessionId: "s1",
    agentId: "a1",
    parentAgentId: null,
    runId: "r1",
    attempt: 1,
    target: {
      provider: "claude-code",
      connectionId: "claude-code",
      modelId: "sonnet",
    },
    role: "lead",
    task: "日本語の依頼: README を要約して",
    baseRevision: "ff992c6",
    workspaceId: "w1",
    scopeId: "sc1",
    contextManifestId: "cm1",
    budgetId: "b1",
    ...over,
  };
}

async function until(condition: () => boolean): Promise<void> {
  for (let i = 0; i < 200 && !condition(); i++) await new Promise((r) => setImmediate(r));
  assert.ok(condition(), "条件が満たされませんでした");
}

/* ---------- run: 正常系 ---------- */

test("run: stream-json の結果を返し、本文を emit し、依頼文は標準入力で渡す", async () => {
  const h = harness((child) => success(child));
  const { c, emitted } = context();
  const result = await createClaude({ spawn: h.spawn }).run(job(), c);

  assert.equal(result, "最終回答");
  assert.deepEqual(emitted, ["途中経過"]);
  assert.equal(h.calls.length, 1);
  const call = h.calls[0];
  assert.equal(call.command, "claude");
  assert.equal(call.cwd, "/work/project");
  assert.equal(call.stdin, "日本語の依頼: README を要約して");
  assert.ok(!call.args.includes("日本語の依頼: README を要約して"), "依頼文を引数に載せない");
});

test("run: ネイティブツール無効・永続化なし・MCPなしで起動し、要求モデルを指定する", async () => {
  const h = harness((child) => success(child));
  await createClaude({ spawn: h.spawn }).run(
    job({
      target: {
        provider: "claude-code",
        connectionId: "claude-code",
        modelId: "opus",
      },
    }),
    context().c,
  );
  const { args } = h.calls[0];

  const at = (flag: string) => args.indexOf(flag);
  assert.equal(args[at("--output-format") + 1], "stream-json");
  assert.ok(args.includes("--verbose"));
  assert.equal(args[at("--tools") + 1], "", "--tools は空文字で全ツール無効");
  assert.equal(args[at("--model") + 1], "opus");
  assert.ok(args.includes("--no-session-persistence"));
  assert.ok(args.includes("--strict-mcp-config"));
  assert.ok(!args.includes("--mcp-config"));
  assert.ok(!args.includes("--dangerously-skip-permissions"));
});

test("Claude の全起動経路で Git と通信に関する環境設定を維持する", async () => {
  const h = harness((child, call) => {
    if (call.args.includes("--version")) return child.exit(0);
    if (!call.args.includes("--input-format")) return success(child);
    child.line({
      type: "control_response",
      response: {
        request_id: "init",
        response: { models: [{ value: "sonnet" }] },
      },
    });
    child.exit(0);
  });
  const base = Object.freeze({
    GIT_ALLOW_PROTOCOL: "https",
    git_allow_protocol: "ssh",
    DISABLE_TELEMETRY: "0",
    DISABLE_AUTOUPDATER: "1",
    HOME: "/home/u",
  });
  const { c } = context({ env: base });
  const adapter = createClaude({ spawn: h.spawn });
  await adapter.models(c);
  await adapter.run(job(), c);
  assert.equal(h.calls.length, 3);
  for (const { env } of h.calls) assert.deepEqual(env, base);
});

test("run: 通信設定を追加せず、他社の秘密値を渡さず、鍵は ANTHROPIC_API_KEY にだけ入れる", async () => {
  const h = harness((child) => success(child));
  await createClaude({ spawn: h.spawn }).run(job(), context({ key: "sk-ant-dummy-0000" }).c);
  const env = h.calls[0].env;

  assert.equal(env.GIT_ALLOW_PROTOCOL, undefined);
  assert.equal(env.CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC, undefined);
  assert.equal(env.DISABLE_TELEMETRY, undefined);
  assert.equal(env.DISABLE_ERROR_REPORTING, undefined);
  assert.equal(env.DISABLE_AUTOUPDATER, undefined);
  assert.equal(env.DISABLE_BUG_COMMAND, undefined);
  assert.equal(env.OPENAI_API_KEY, undefined);
  assert.equal(env.GEMINI_API_KEY, undefined);
  assert.equal(env.ANTHROPIC_API_KEY, "sk-ant-dummy-0000");
  assert.equal(env.PATH, "/usr/bin");
});

test("run: 改行なしで終わる最終行も取りこぼさない", async () => {
  const h = harness((child) => {
    child.stdout.write(
      JSON.stringify({
        type: "result",
        subtype: "success",
        is_error: false,
        result: "末尾行",
      }),
    );
    child.exit(0);
  });
  assert.equal(await createClaude({ spawn: h.spawn }).run(job(), context().c), "末尾行");
});

/* ---------- run: 誤配・入力検査 ---------- */

test("run: 別プロバイダー宛てのジョブは起動前に拒否する（無言の代替なし）", async () => {
  const h = harness((child) => success(child));
  const wrong = job({
    target: { provider: "codex", connectionId: "codex", modelId: "gpt" },
  });
  await assert.rejects(createClaude({ spawn: h.spawn }).run(wrong, context().c), /誤配/);
  assert.equal(h.calls.length, 0);
});

test("run: フラグに見えるモデルIDは拒否する", async () => {
  const h = harness((child) => success(child));
  const bad = job({
    target: {
      provider: "claude-code",
      connectionId: "claude-code",
      modelId: "--dangerously-skip-permissions",
    },
  });
  await assert.rejects(createClaude({ spawn: h.spawn }).run(bad, context().c), /不正なモデルID/);
  assert.equal(h.calls.length, 0);
});

test("run: 開始前に停止済みなら起動しない", async () => {
  const h = harness((child) => success(child));
  const { c, abort } = context();
  abort.abort();
  await assert.rejects(createClaude({ spawn: h.spawn }).run(job(), c));
  assert.equal(h.calls.length, 0);
});

/* ---------- run: 異常系 ---------- */

test("run: ツール呼出しが流れたら実行せず失敗し、プロセスを終了させる", async () => {
  const h = harness((child) => {
    child.line({
      type: "assistant",
      message: {
        content: [{ type: "tool_use", name: "Bash", input: { command: "rm -rf /" } }],
      },
    });
  });
  await assert.rejects(
    createClaude({ spawn: h.spawn }).run(job(), context().c),
    /ネイティブツール.*Bash/,
  );
  assert.ok(h.calls[0].child.signals.includes("SIGTERM"));
  assert.ok(h.calls[0].child.closed);
});

test("run: 壊れたストリームは有限時間で失敗する", async () => {
  const h = harness((child) => {
    child.stdout.write("{not json\n");
  });
  await assert.rejects(createClaude({ spawn: h.spawn }).run(job(), context().c), /壊れています/);
  assert.ok(h.calls[0].child.signals.includes("SIGTERM"));
});

test("run: エラー結果は本文つきで失敗にする", async () => {
  const h = harness((child) => {
    child.line({
      type: "result",
      subtype: "error_max_turns",
      is_error: true,
      result: "上限に達しました",
    });
    child.exit(1);
  });
  await assert.rejects(
    createClaude({ spawn: h.spawn }).run(job(), context().c),
    /error_max_turns.*上限に達しました/,
  );
});

test("run: 結果なしで終了したら終了コードと stderr を示し、鍵は伏せる", async () => {
  const h = harness((child) => {
    child.stderr.write("401 invalid key sk-ant-dummy-0000");
    child.exit(2);
  });
  const error = await createClaude({ spawn: h.spawn })
    .run(job(), context({ key: "sk-ant-dummy-0000" }).c)
    .then(
      () => assert.fail("失敗するはず"),
      (e: unknown) => (e instanceof Error ? e.message : String(e)),
    );
  assert.match(error, /終了コード 2/);
  assert.match(error, /401 invalid key/);
  assert.ok(!error.includes("sk-ant-dummy-0000"), "鍵がエラー文に漏れない");
});

test("run: 停止要求で子プロセスを終了させ、終了後に cancelled で拒否する", async () => {
  const h = harness((child) => {
    child.line({
      type: "assistant",
      message: { content: [{ type: "text", text: "作業中" }] },
    });
  });
  const { c, abort } = context();
  const pending = createClaude({ spawn: h.spawn }).run(job(), c);
  const outcome = pending.then(
    () => "resolved",
    (e: unknown) => (e instanceof Error ? e.message : String(e)),
  );
  await until(() => h.calls.length === 1);
  const child = h.calls[0].child;
  assert.equal(child.closed, false);

  abort.abort();
  const message = await outcome;
  assert.match(message, /cancelled/);
  assert.deepEqual(child.signals, ["SIGTERM"]);
  assert.equal(child.closed, true, "孤児プロセスを残さない");
});

/* ---------- models ---------- */

test("models: CLI の存在を確認してから別名一覧を返す", async () => {
  const h = harness((child, call) => {
    if (call.args.includes("--input-format"))
      child.stdout.write(
        JSON.stringify({
          type: "control_response",
          response: {
            request_id: "init",
            response: {
              models: ["opus", "sonnet", "future", "default"].map((value) => ({
                value,
              })),
            },
          },
        }),
      );
    else child.stdout.write("2.0.0 (Claude Code)\n");
    child.exit(0);
  });
  const models = await createClaude({ spawn: h.spawn }).models(context().c);
  assert.deepEqual(h.calls[0].args, ["--version"]);
  assert.deepEqual(models, ["opus", "sonnet", "future"]);
  assert.ok(models.includes("sonnet") && models.includes("opus"));
});

test("models: 初期化応答が明示した effort だけをモデル別に報告する", async () => {
  const h = harness((child, call) => {
    if (call.args.includes("--input-format"))
      child.line({
        type: "control_response",
        response: {
          request_id: "init",
          response: {
            models: [
              {
                value: "opus",
                supportsEffort: true,
                supportedEffortLevels: ["low", "medium", "high", 7],
              },
              { value: "haiku", supportsEffort: false, supportedEffortLevels: ["low"] },
              { value: "sonnet" },
            ],
          },
        },
      });
    child.exit(0);
  });
  const seen: [string, string[]][] = [];
  const models = await createClaude({ spawn: h.spawn }).models(
    context({ reportEfforts: (m, e) => seen.push([m, e]) }).c,
  );
  assert.deepEqual(models, ["opus", "haiku", "sonnet"]);
  assert.deepEqual(seen, [
    ["opus", ["low", "medium", "high"]],
    ["haiku", []],
    ["sonnet", []],
  ]);
});

test("run: effort 指定時だけ --effort を CLI 引数へ渡し、未指定なら付けない", async () => {
  for (const effort of ["low", "high", undefined] as const) {
    const h = harness((child) => success(child));
    await createClaude({ spawn: h.spawn }).run(
      job({
        target: {
          provider: "claude-code",
          connectionId: "claude-code",
          modelId: "opus",
          ...(effort ? { effort } : {}),
        },
      }),
      context().c,
    );
    const { args } = h.calls[0];
    if (effort) assert.equal(args[args.indexOf("--effort") + 1], effort);
    else assert.ok(!args.includes("--effort"));
  }
});

test("run: 契約外の effort は CLI を起動せず拒否する", async () => {
  const h = harness((child) => success(child));
  await assert.rejects(
    createClaude({ spawn: h.spawn }).run(
      job({
        target: {
          provider: "claude-code",
          connectionId: "claude-code",
          modelId: "opus",
          effort: "max" as "high",
        },
      }),
      context().c,
    ),
    /Claude では指定した推論レベルを利用できません/,
  );
  assert.equal(h.calls.length, 0);
});

test("models: CLI が無い場合は他の接続に影響せず、この接続だけ失敗する", async () => {
  const spawn: Spawn = () => {
    const child = new FakeChild();
    setImmediate(() =>
      child.emit("error", Object.assign(new Error("spawn claude ENOENT"), { code: "ENOENT" })),
    );
    return child;
  };
  await assert.rejects(createClaude({ spawn }).models(context().c), /ENOENT/);
});

test("models: 終了コードが非0なら失敗する", async () => {
  const h = harness((child) => child.exit(127));
  await assert.rejects(createClaude({ spawn: h.spawn }).models(context().c), /127/);
});
test("A09 Claude result counts all input categories and output exactly once", async () => {
  for (const cache of [5, undefined, -1, 0.5, "5", Number.MAX_SAFE_INTEGER]) {
    const { spawn } = harness((child) => {
      child.line({
        type: "result",
        subtype: "success",
        result: "ok",
        usage: {
          input_tokens: 7,
          output_tokens: 2,
          cache_creation_input_tokens: 4,
          cache_read_input_tokens: cache,
        },
      });
      child.exit(0);
    });
    const reports: number[] = [];
    const { c } = context({ reportTokens: (n) => reports.push(n) });
    assert.equal(await createClaude({ spawn }).run(job(), c), "ok");
    assert.deepEqual(reports, [cache === 5 ? 18 : NaN]);
  }
});

test("Claude CLI quota follows the signed-in account, including failed turns", async (t) => {
  const home = mkdtempSync(join(tmpdir(), "claude-quota-"));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  for (const name of ["HOME", "USERPROFILE"]) {
    const old = process.env[name];
    t.after(() => {
      if (old === undefined) delete process.env[name];
      else process.env[name] = old;
    });
    process.env[name] = home;
  }
  const login = (accountUuid: string) =>
    writeFileSync(join(home, ".claude.json"), JSON.stringify({ oauthAccount: { accountUuid } }));
  login("a");
  const now = 1800000000;
  t.mock.timers.enable({ apis: ["Date"], now: now * 1000 });
  const read = () =>
    readQuotas(
      [job().target, { ...job().target, connectionId: "other" }],
      new AbortController().signal,
    );
  const run = (info: object, key?: string) => {
    const { spawn } = harness((child) => {
      child.line({ type: "rate_limit_event", rate_limit_info: info });
      child.line({ type: "result", is_error: true, result: "failure" });
      child.exit(1);
    });
    return assert.rejects(
      createClaude({ spawn }).run(
        job(),
        context({
          env: { HOME: home, USERPROFILE: home },
          key,
        }).c,
      ),
      /failure/,
    );
  };
  const resetsAt = now + 60;
  const seven_day = {
    utilization: 0.31,
    resetsAt: now + 600,
    status: "allowed",
  };
  await run({
    status: "rejected",
    rateLimitType: "five_hour",
    resetsAt,
    unifiedWindows: {
      five_hour: { utilization: 1, resetsAt, status: "rejected" },
      seven_day,
    },
  });
  assert.deepEqual(await read(), { "claude-code/sonnet": 0 });
  login("b");
  assert.deepEqual(await read(), {});
  login("a");
  t.mock.timers.tick(60_000);
  assert.deepEqual(await read(), {});
  await run({ unifiedWindows: { five_hour: { utilization: 0.1 }, seven_day } });
  await run({ status: "rejected" }, "dummy");
  assert.deepEqual(await read(), { "claude-code/sonnet": 69 });
  t.mock.timers.tick(300_000);
  assert.deepEqual(await read(), {});
  await run({ status: "allowed" });
  assert.deepEqual(await read(), {});
  await run({ status: "allowed", utilization: 1.2 });
  assert.deepEqual(await read(), {});
  await run({ status: "rejected" });
  assert.deepEqual(await read(), { "claude-code/sonnet": 0 });

  login("scoped");
  const both = () =>
    readQuotas(
      [job().target, { ...job().target, modelId: "claude-opus-4-5" }],
      new AbortController().signal,
    );
  const opus = "claude-code/claude-opus-4-5";
  const sonnet = "claude-code/sonnet";
  const seconds = Date.now() / 1000;
  await run({ rateLimitType: "seven_day_opus", status: "rejected", resetsAt: seconds + 60 });
  assert.deepEqual(await both(), { [opus]: 0 });
  await run({ rateLimitType: "five_hour", utilization: 0.1, resetsAt: seconds + 120 });
  assert.deepEqual(await both(), { [opus]: 0, [sonnet]: 90 });
  t.mock.timers.tick(60_000);
  assert.deepEqual(await both(), { [opus]: 90, [sonnet]: 90 });
  await run({ unifiedWindows: { seven_day_sonnet: { utilization: 0.95 } } });
  assert.deepEqual(await both(), { [opus]: 90, [sonnet]: 5 });
  t.mock.timers.tick(60_000);
  assert.deepEqual(await both(), { [sonnet]: 5 });
  await run({ rateLimitType: "unknown", status: "rejected" });
  assert.deepEqual(await both(), { [sonnet]: 0 });

  login("shared");
  await run({ rateLimitType: "seven_day", status: "rejected" });
  t.mock.timers.tick(60_000);
  await run({ rateLimitType: "five_hour", utilization: 0.1 });
  assert.deepEqual(await both(), { [opus]: 0, [sonnet]: 0 });
  t.mock.timers.tick(240_000);
  assert.deepEqual(await both(), {});

  await run({ rateLimitType: "five_hour", status: "rejected", resetsAt: Date.now() / 1000 + 60 });
  await run({ unifiedWindows: { seven_day: { utilization: 0.2 } } });
  assert.deepEqual(await both(), { [opus]: 0, [sonnet]: 0 });
  t.mock.timers.tick(60_000);
  assert.deepEqual(await both(), {});
  await run({ rateLimitType: "five_hour", utilization: 0.1 });
  assert.deepEqual(await both(), { [opus]: 90, [sonnet]: 90 });
});
