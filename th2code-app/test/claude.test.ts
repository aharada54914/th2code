import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import { readQuotas } from "../host/quota.ts";
import * as NodeAssert from "node:assert/strict";
import * as NodeEvents from "node:events";
import * as NodeStream from "node:stream";
import * as NodeTest from "node:test";

import type { Context, Job } from "../contract.ts";
import { createClaude, type Spawn } from "../adapters/claude.ts";
import { windowsExe } from "../adapters/process-group.ts";

NodeTest.test("Windows Claude は同居する npm shim や別名の実行先にフォールバックしない", () => {
  const env = { Path: "C:\\npm;C:\\native" };
  const files = new Set([
    "C:\\npm\\claude.cmd",
    "C:\\npm\\wrapper.ps1",
    "C:\\npm\\node_modules\\@anthropic-ai\\claude-code\\cli.js",
    "C:\\native\\claude.exe",
  ]);
  const resolve = (name: string) => windowsExe(name, env, (p) => files.has(p));
  NodeAssert.equal(resolve("claude"), "C:\\native\\claude.exe");
  NodeAssert.throws(() => resolve("C:\\npm\\wrapper.ps1"), /\.exe/);
  NodeAssert.throws(() => resolve("wrapper"), /\.exe/);
  files.delete("C:\\native\\claude.exe");
  NodeAssert.throws(() => resolve("claude"), /\.exe/);
});

class FakeChild extends NodeEvents.EventEmitter {
  stdin = new NodeStream.PassThrough();
  stdout = new NodeStream.PassThrough();
  stderr = new NodeStream.PassThrough();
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

NodeTest.test("run: stream-json の結果を返し、本文を emit し、依頼文は標準入力で渡す", async () => {
  const h = harness((child) => success(child));
  const { c, emitted } = context();
  const result = await createClaude({ spawn: h.spawn }).run(job(), c);

  NodeAssert.equal(result, "最終回答");
  NodeAssert.deepEqual(emitted, ["途中経過"]);
  NodeAssert.equal(h.calls.length, 1);
  const call = h.calls[0];
  NodeAssert.equal(call.command, "claude");
  NodeAssert.equal(call.cwd, "/work/project");
  NodeAssert.equal(call.stdin, "日本語の依頼: README を要約して");
  NodeAssert.ok(!call.args.includes("日本語の依頼: README を要約して"), "依頼文を引数に載せない");
});

NodeTest.test(
  "run: ネイティブツール無効・永続化なし・MCPなしで起動し、要求モデルを指定する",
  async () => {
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
    NodeAssert.equal(args[at("--output-format") + 1], "stream-json");
    NodeAssert.ok(args.includes("--verbose"));
    NodeAssert.equal(args[at("--tools") + 1], "", "--tools は空文字で全ツール無効");
    NodeAssert.equal(args[at("--model") + 1], "opus");
    NodeAssert.ok(args.includes("--no-session-persistence"));
    NodeAssert.ok(args.includes("--strict-mcp-config"));
    NodeAssert.ok(!args.includes("--mcp-config"));
    NodeAssert.ok(!args.includes("--dangerously-skip-permissions"));
  },
);

NodeTest.test("Claude の全起動経路で Git と通信に関する環境設定を維持する", async () => {
  const h = harness((child, call) => {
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
  NodeAssert.equal(h.calls.length, 2);
  for (const { env } of h.calls) NodeAssert.deepEqual(env, base);
});

NodeTest.test(
  "run: 通信設定を追加せず、他社の秘密値を渡さず、鍵は ANTHROPIC_API_KEY にだけ入れる",
  async () => {
    const h = harness((child) => success(child));
    await createClaude({ spawn: h.spawn }).run(job(), context({ key: "sk-ant-dummy-0000" }).c);
    const env = h.calls[0].env;

    NodeAssert.equal(env.GIT_ALLOW_PROTOCOL, undefined);
    NodeAssert.equal(env.CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC, undefined);
    NodeAssert.equal(env.DISABLE_TELEMETRY, undefined);
    NodeAssert.equal(env.DISABLE_ERROR_REPORTING, undefined);
    NodeAssert.equal(env.DISABLE_AUTOUPDATER, undefined);
    NodeAssert.equal(env.DISABLE_BUG_COMMAND, undefined);
    NodeAssert.equal(env.OPENAI_API_KEY, undefined);
    NodeAssert.equal(env.GEMINI_API_KEY, undefined);
    NodeAssert.equal(env.ANTHROPIC_API_KEY, "sk-ant-dummy-0000");
    NodeAssert.equal(env.PATH, "/usr/bin");
  },
);

NodeTest.test("run: 改行なしで終わる最終行も取りこぼさない", async () => {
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
  NodeAssert.equal(await createClaude({ spawn: h.spawn }).run(job(), context().c), "末尾行");
});

NodeTest.test("run: 別プロバイダー宛てのジョブは起動前に拒否する（無言の代替なし）", async () => {
  const h = harness((child) => success(child));
  const wrong = job({
    target: { provider: "codex", connectionId: "codex", modelId: "gpt" },
  });
  await NodeAssert.rejects(createClaude({ spawn: h.spawn }).run(wrong, context().c), /誤配/);
  NodeAssert.equal(h.calls.length, 0);
});

NodeTest.test("run: フラグに見えるモデルIDは拒否する", async () => {
  const h = harness((child) => success(child));
  const bad = job({
    target: {
      provider: "claude-code",
      connectionId: "claude-code",
      modelId: "--dangerously-skip-permissions",
    },
  });
  await NodeAssert.rejects(
    createClaude({ spawn: h.spawn }).run(bad, context().c),
    /不正なモデルID/,
  );
  NodeAssert.equal(h.calls.length, 0);
});

NodeTest.test("run: 開始前に停止済みなら起動しない", async () => {
  const h = harness((child) => success(child));
  const { c, abort } = context();
  abort.abort();
  await NodeAssert.rejects(createClaude({ spawn: h.spawn }).run(job(), c));
  NodeAssert.equal(h.calls.length, 0);
});

NodeTest.test("run: ツール呼出しが流れたら実行せず失敗し、プロセスを終了させる", async () => {
  const h = harness((child) => {
    child.line({
      type: "assistant",
      message: {
        content: [{ type: "tool_use", name: "Bash", input: { command: "rm -rf /" } }],
      },
    });
  });
  await NodeAssert.rejects(
    createClaude({ spawn: h.spawn }).run(job(), context().c),
    /ネイティブツール.*Bash/,
  );
  NodeAssert.ok(h.calls[0].child.signals.includes("SIGTERM"));
  NodeAssert.ok(h.calls[0].child.closed);
});

NodeTest.test("run: 壊れたストリームは有限時間で失敗する", async () => {
  const h = harness((child) => {
    child.stdout.write("{not json\n");
  });
  await NodeAssert.rejects(
    createClaude({ spawn: h.spawn }).run(job(), context().c),
    /壊れています/,
  );
  NodeAssert.ok(h.calls[0].child.signals.includes("SIGTERM"));
});

NodeTest.test("run: エラー結果は本文つきで失敗にする", async () => {
  const h = harness((child) => {
    child.line({
      type: "result",
      subtype: "error_max_turns",
      is_error: true,
      result: "上限に達しました",
    });
    child.exit(1);
  });
  await NodeAssert.rejects(
    createClaude({ spawn: h.spawn }).run(job(), context().c),
    /error_max_turns.*上限に達しました/,
  );
});

NodeTest.test("run: 結果なしで終了したら終了コードと stderr を示し、鍵は伏せる", async () => {
  const h = harness((child) => {
    child.stderr.write("401 invalid key sk-ant-dummy-0000");
    child.exit(2);
  });
  const error = await createClaude({ spawn: h.spawn })
    .run(job(), context({ key: "sk-ant-dummy-0000" }).c)
    .then(
      () => NodeAssert.fail("失敗するはず"),
      (e: unknown) => (e instanceof Error ? e.message : String(e)),
    );
  NodeAssert.match(error, /終了コード 2/);
  NodeAssert.match(error, /401 invalid key/);
  NodeAssert.ok(!error.includes("sk-ant-dummy-0000"), "鍵がエラー文に漏れない");
});

NodeTest.test("run: 停止要求で子プロセスを終了させ、終了後に cancelled で拒否する", async () => {
  let started!: () => void;
  const running = new Promise<void>((resolve) => {
    started = resolve;
  });
  const h = harness((child) => {
    child.line({
      type: "assistant",
      message: { content: [{ type: "text", text: "作業中" }] },
    });
    started();
  });
  const { c, abort } = context();
  const pending = createClaude({ spawn: h.spawn }).run(job(), c);
  const outcome = pending.then(
    () => "resolved",
    (e: unknown) => (e instanceof Error ? e.message : String(e)),
  );
  await running;
  NodeAssert.equal(h.calls.length, 1);
  const child = h.calls[0].child;
  NodeAssert.equal(child.closed, false);

  abort.abort();
  const message = await outcome;
  NodeAssert.match(message, /cancelled/);
  NodeAssert.deepEqual(child.signals, ["SIGTERM"]);
  NodeAssert.equal(child.closed, true, "孤児プロセスを残さない");
});

NodeTest.test("models: 接続ごとに初期化だけを1回実行し、最新の候補を返す", async () => {
  const h = harness((child) => {
    const latest = h.calls.length === 1 ? "opus" : "sonnet";
    child.stdout.write(
      JSON.stringify({
        type: "control_response",
        response: {
          request_id: "init",
          response: {
            models: [latest, latest, "future", "default", "--bad"].map((value) => ({ value })),
          },
        },
      }),
    );
    child.exit(0);
  });
  const adapter = createClaude({ spawn: h.spawn });
  for (const latest of ["opus", "sonnet"]) {
    NodeAssert.deepEqual(await adapter.models(context().c), [latest, "future"]);
  }
  NodeAssert.equal(h.calls.length, 2);
  for (const { args, stdin } of h.calls) {
    NodeAssert.equal(args.includes("--version"), false);
    NodeAssert.equal(args[args.indexOf("--input-format") + 1], "stream-json");
    NodeAssert.equal(args[args.indexOf("--tools") + 1], "");
    NodeAssert.ok(args.includes("--strict-mcp-config"));
    NodeAssert.ok(args.includes("--no-session-persistence"));
    NodeAssert.ok(args.includes("--disable-slash-commands"));
    NodeAssert.deepEqual(JSON.parse(stdin), {
      type: "control_request",
      request_id: "init",
      request: { subtype: "initialize" },
    });
  }
});

NodeTest.test("models: 初期化に失敗したら候補を採用せず再試行しない", async () => {
  for (const code of [0, 127]) {
    const h = harness((child) => {
      if (code !== 0)
        child.line({
          type: "control_response",
          response: {
            request_id: "init",
            response: { models: [{ value: "opus" }] },
          },
        });
      child.exit(code);
    });
    await NodeAssert.rejects(
      createClaude({ spawn: h.spawn }).models(context().c),
      code === 0 ? /候補取得失敗/ : /127/,
    );
    NodeAssert.equal(h.calls.length, 1);
  }
});

NodeTest.test("models: 初期化応答が明示した effort だけをモデル別に報告する", async () => {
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
  NodeAssert.deepEqual(models, ["opus", "haiku", "sonnet"]);
  NodeAssert.deepEqual(seen, [
    ["opus", ["low", "medium", "high"]],
    ["haiku", []],
    ["sonnet", []],
  ]);
});

NodeTest.test("run: effort 指定時だけ --effort を CLI 引数へ渡し、未指定なら付けない", async () => {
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
    if (effort) NodeAssert.equal(args[args.indexOf("--effort") + 1], effort);
    else NodeAssert.ok(!args.includes("--effort"));
  }
});

NodeTest.test("run: 契約外の effort は CLI を起動せず拒否する", async () => {
  const h = harness((child) => success(child));
  await NodeAssert.rejects(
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
  NodeAssert.equal(h.calls.length, 0);
});

NodeTest.test("models: CLI が無い場合は他の接続に影響せず、この接続だけ失敗する", async () => {
  const spawn: Spawn = () => {
    const child = new FakeChild();
    setImmediate(() =>
      child.emit("error", Object.assign(new Error("spawn claude ENOENT"), { code: "ENOENT" })),
    );
    return child;
  };
  await NodeAssert.rejects(createClaude({ spawn }).models(context().c), /ENOENT/);
});

NodeTest.test("models: 終了コードが非0なら失敗する", async () => {
  const h = harness((child) => child.exit(127));
  await NodeAssert.rejects(createClaude({ spawn: h.spawn }).models(context().c), /127/);
});
NodeTest.test("A09 Claude result counts all input categories and output exactly once", async () => {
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
    NodeAssert.equal(await createClaude({ spawn }).run(job(), c), "ok");
    NodeAssert.deepEqual(reports, [cache === 5 ? 18 : NaN]);
  }
});

NodeTest.test(
  "Claude CLI quota follows the signed-in account, including failed turns",
  async (t) => {
    const home = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "claude-quota-"));
    t.after(() => NodeFS.rmSync(home, { recursive: true, force: true }));
    for (const name of ["HOME", "USERPROFILE"]) {
      const old = process.env[name];
      t.after(() => {
        if (old === undefined) delete process.env[name];
        else process.env[name] = old;
      });
      process.env[name] = home;
    }
    const login = (accountUuid: string) =>
      NodeFS.writeFileSync(
        NodePath.join(home, ".claude.json"),
        JSON.stringify({ oauthAccount: { accountUuid } }),
      );
    login("a");
    const now = 1800000000;
    let seconds = now;
    const advance = (elapsed: number) => {
      seconds += elapsed;
      t.mock.timers.tick(elapsed * 1000);
    };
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
      return NodeAssert.rejects(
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
    NodeAssert.deepEqual(await read(), { "claude-code/sonnet": 0 });
    login("b");
    NodeAssert.deepEqual(await read(), {});
    login("a");
    advance(60);
    NodeAssert.deepEqual(await read(), {});
    await run({ unifiedWindows: { five_hour: { utilization: 0.1 }, seven_day } });
    await run({ status: "rejected" }, "dummy");
    NodeAssert.deepEqual(await read(), { "claude-code/sonnet": 69 });
    advance(300);
    NodeAssert.deepEqual(await read(), {});
    await run({ status: "allowed" });
    NodeAssert.deepEqual(await read(), {});
    await run({ status: "allowed", utilization: 1.2 });
    NodeAssert.deepEqual(await read(), {});
    await run({ status: "rejected" });
    NodeAssert.deepEqual(await read(), { "claude-code/sonnet": 0 });

    login("scoped");
    const both = () =>
      readQuotas(
        [job().target, { ...job().target, modelId: "claude-opus-4-5" }],
        new AbortController().signal,
      );
    const opus = "claude-code/claude-opus-4-5";
    const sonnet = "claude-code/sonnet";
    await run({ rateLimitType: "seven_day_opus", status: "rejected", resetsAt: seconds + 60 });
    NodeAssert.deepEqual(await both(), { [opus]: 0 });
    await run({ rateLimitType: "five_hour", utilization: 0.1, resetsAt: seconds + 120 });
    NodeAssert.deepEqual(await both(), { [opus]: 0, [sonnet]: 90 });
    advance(60);
    NodeAssert.deepEqual(await both(), { [opus]: 90, [sonnet]: 90 });
    await run({ unifiedWindows: { seven_day_sonnet: { utilization: 0.95 } } });
    NodeAssert.deepEqual(await both(), { [opus]: 90, [sonnet]: 5 });
    advance(60);
    NodeAssert.deepEqual(await both(), { [sonnet]: 5 });
    await run({ rateLimitType: "unknown", status: "rejected" });
    NodeAssert.deepEqual(await both(), { [sonnet]: 0 });

    login("shared");
    await run({ rateLimitType: "seven_day", status: "rejected" });
    advance(60);
    await run({ rateLimitType: "five_hour", utilization: 0.1 });
    NodeAssert.deepEqual(await both(), { [opus]: 0, [sonnet]: 0 });
    advance(240);
    NodeAssert.deepEqual(await both(), {});

    await run({ rateLimitType: "five_hour", status: "rejected", resetsAt: seconds + 60 });
    await run({ unifiedWindows: { seven_day: { utilization: 0.2 } } });
    NodeAssert.deepEqual(await both(), { [opus]: 0, [sonnet]: 0 });
    advance(60);
    NodeAssert.deepEqual(await both(), {});
    await run({ rateLimitType: "five_hour", utilization: 0.1 });
    NodeAssert.deepEqual(await both(), { [opus]: 90, [sonnet]: 90 });
  },
);
