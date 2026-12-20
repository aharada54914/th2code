import { subscribe, unsubscribe } from "node:diagnostics_channel";
import type { ChildProcess } from "node:child_process";
import assert from "node:assert/strict";
import { chmodSync, lstatSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { agy } from "../adapters/agy.ts";
import type { Context, Job } from "../contract.ts";

type Scenario = {
  sessionId?: string;
  configOptions?: unknown[];
  setConfigOverride?: unknown[];
  setConfigError?: { code: number; message: string };
  promptChunks?: Array<{
    sessionUpdate?: string;
    sessionId?: string;
    text?: string;
    crlf?: boolean;
  }>;
  stopReason?: string;
  permissionRequest?: {
    id?: number | string;
    sessionId?: string;
    toolCall?: Record<string, unknown>;
    options?: Array<{ optionId: string; name: string; kind?: string }>;
  };
  unsupportedRequest?: { id: number; method: string; params?: unknown };
  hangOn?: "initialize" | "prompt";
  ignoreEof?: boolean;
  malformedStdoutOn?: "initialize" | "prompt";
  crashOn?: "prompt";
  stderrMessage?: string;
  promptDelayMs?: number;
};

type FakeLog = {
  ppid: number;
  pid: number;
  argv: string[];
  profile?: string;
  tmp?: string;
  disableUpdate?: string;
  received: unknown[];
  permissionOutcome?: unknown;
  unsupportedResponse?: unknown;
  cancelledSessionId?: string;
};

const FAKE_ACP_SERVER = `
const fs = require("node:fs");
const scenario = JSON.parse(process.env.FAKE_AGY_SCENARIO || "{}");
const logPath = process.env.FAKE_AGY_LOG;
const log = {
  pid: process.pid,
  ppid: process.ppid,
  // node.exe receives acp as its script path. Preserve it and any extra arguments.
  argv: process.platform==="win32"
    ? [require("node:path").relative(process.cwd(),process.argv[1]),...process.argv.slice(2)]
    : process.argv.slice(2),
  ...(process.platform==="darwin" ? {
    profile:process.env.GEMINI_HOME,
    tmp:process.env.TMPDIR,
    disableUpdate:process.env.AGY_CLI_DISABLE_AUTO_UPDATE,
  } : {}),
  received: [],
};

function flushLog() {
  if (logPath) {
    fs.writeFileSync(logPath, JSON.stringify(log), "utf8");
  }
}

function send(msg, useCrlf = false) {
  process.stdout.write(JSON.stringify(msg) + (useCrlf ? "\\r\\n" : "\\n"));
}

flushLog();

let buffer = "";
let pendingPromptId = null;
const sessionId = scenario.sessionId || "sess-agy-1";

function finishPrompt() {
  if (pendingPromptId === null) return;
  const id = pendingPromptId;
  pendingPromptId = null;

  if (scenario.crashOn === "prompt") {
    if (scenario.stderrMessage) process.stderr.write(scenario.stderrMessage);
    flushLog();
    process.exit(17);
  }

  if (scenario.malformedStdoutOn === "prompt") {
    process.stdout.write("not-valid-json{{{broken\\n");
    flushLog();
    return;
  }

  const chunks = scenario.promptChunks || [
    { sessionUpdate: "agent_message_chunk", text: "ok" },
  ];
  for (const ch of chunks) {
    send(
      {
        jsonrpc: "2.0",
        method: "session/update",
        params: {
          sessionId: ch.sessionId ?? sessionId,
          update: {
            sessionUpdate: ch.sessionUpdate ?? "agent_message_chunk",
            content: { type: "text", text: ch.text ?? "" },
          },
        },
      },
      Boolean(ch.crlf),
    );
  }

  send({
    jsonrpc: "2.0",
    id,
    result: { stopReason: scenario.stopReason ?? "end_turn" },
  });
  flushLog();
}

function handleMessage(msg) {
  log.received.push(msg);
  flushLog();

  if (typeof msg.method === "string") {
    if (msg.method === "initialize") {
      if (scenario.malformedStdoutOn === "initialize") {
        process.stdout.write("corrupt-banner\\n");
        return;
      }
      if (scenario.hangOn === "initialize") {
        return;
      }
      send({
        jsonrpc: "2.0",
        id: msg.id,
        result: {
          protocolVersion: 1,
          agentInfo: { name: "fake-agy", version: "0.0.1" },
          agentCapabilities: {},
        },
      });
      return;
    }

    if (msg.method === "session/new") {
      send({
        jsonrpc: "2.0",
        id: msg.id,
        result: {
          sessionId,
          configOptions: scenario.configOptions ?? [
            {
              id: "model",
              name: "Model",
              category: "model",
              type: "select",
              currentValue: "gemini-2.5-pro",
              options: [
                { value: "gemini-2.5-pro", name: "Gemini 2.5 Pro" },
                { value: "gemini-2.5-flash", name: "Gemini 2.5 Flash" },
              ],
            },
          ],
        },
      });
      return;
    }

    if (msg.method === "session/set_config_option") {
      if (scenario.setConfigError) {
        send({
          jsonrpc: "2.0",
          id: msg.id,
          error: scenario.setConfigError,
        });
        return;
      }
      const nextValue = msg.params && msg.params.value;
      const updated = scenario.setConfigOverride ?? [
        {
          id: (msg.params && msg.params.configId) || "model",
          name: "Model",
          category: "model",
          type: "select",
          currentValue: nextValue,
          options: [
            { value: "gemini-2.5-pro", name: "Gemini 2.5 Pro" },
            { value: "gemini-2.5-flash", name: "Gemini 2.5 Flash" },
          ],
        },
      ];
      send({
        jsonrpc: "2.0",
        id: msg.id,
        result: { configOptions: updated },
      });
      return;
    }

    if (msg.method === "session/prompt") {
      pendingPromptId = msg.id;

      if (scenario.unsupportedRequest) {
        send({
          jsonrpc: "2.0",
          id: scenario.unsupportedRequest.id,
          method: scenario.unsupportedRequest.method,
          params: scenario.unsupportedRequest.params ?? {},
        });
      }

      if (scenario.permissionRequest) {
        const perm = scenario.permissionRequest;
        send({
          jsonrpc: "2.0",
          id: perm.id ?? 900,
          method: "session/request_permission",
          params: {
            sessionId: perm.sessionId ?? sessionId,
            toolCall: perm.toolCall ?? {
              toolCallId: "tc-1",
              title: "Inspect workspace",
              kind: "read",
            },
            options: perm.options ?? [
              { optionId: "allow_once", name: "Allow once", kind: "allow_once" },
              { optionId: "reject_once", name: "Reject", kind: "reject_once" },
            ],
          },
        });
        return;
      }

      if (scenario.hangOn === "prompt") {
        if (scenario.promptChunks) {
          for (const ch of scenario.promptChunks) {
            send(
              {
                jsonrpc: "2.0",
                method: "session/update",
                params: {
                  sessionId: ch.sessionId ?? sessionId,
                  update: {
                    sessionUpdate: ch.sessionUpdate ?? "agent_message_chunk",
                    content: { type: "text", text: ch.text ?? "" },
                  },
                },
              },
              Boolean(ch.crlf),
            );
          }
        }
        return;
      }

      const delay = scenario.promptDelayMs ?? 0;
      if (delay > 0) {
        setTimeout(() => finishPrompt(), delay);
      } else {
        finishPrompt();
      }
      return;
    }

    if (msg.method === "session/cancel") {
      log.cancelledSessionId = msg.params && msg.params.sessionId;
      flushLog();
      if (!scenario.ignoreEof && pendingPromptId !== null) {
        const id = pendingPromptId;
        pendingPromptId = null;
        send({
          jsonrpc: "2.0",
          id,
          result: { stopReason: "cancelled" },
        });
      }
      return;
    }
  }

  if (msg.id !== undefined && msg.method === undefined) {
    if (scenario.unsupportedRequest && msg.id === scenario.unsupportedRequest.id) {
      log.unsupportedResponse = msg;
      flushLog();
      return;
    }
    const permId = (scenario.permissionRequest && scenario.permissionRequest.id) ?? 900;
    if (msg.id === permId) {
      log.permissionOutcome = msg.result && msg.result.outcome;
      flushLog();
      if (!scenario.hangOn) {
        finishPrompt();
      }
    }
  }
}

process.stdin.setEncoding("utf8");
process.stdin.on("data", (chunk) => {
  buffer += chunk;
  let idx = buffer.indexOf("\\n");
  while (idx !== -1) {
    const line = buffer.slice(0, idx).replace(/\\r$/, "").trim();
    buffer = buffer.slice(idx + 1);
    if (line.length > 0) {
      handleMessage(JSON.parse(line));
    }
    idx = buffer.indexOf("\\n");
  }
});

process.stdin.on("end", () => {
  flushLog();
  if (!scenario.ignoreEof) {
    process.exit(0);
  }
});

if (scenario.ignoreEof) {
  setInterval(() => {}, 1000);
}
`;

function createHarness(scenario: Scenario) {
  const dir = mkdtempSync(path.join(tmpdir(), "th2code-agy-test-"));
  const logPath = path.join(dir, "fake-agy-log.json");
  const binPath = process.platform === "win32" ? process.execPath : path.join(dir, "agy");

  if (process.platform === "win32") {
    writeFileSync(path.join(dir, "acp"), FAKE_ACP_SERVER, "utf8");
  } else {
    writeFileSync(binPath, `#!${process.execPath}\n${FAKE_ACP_SERVER}`, "utf8");
    chmodSync(binPath, 0o755);
  }

  const readLog = (): FakeLog => JSON.parse(readFileSync(logPath, "utf8")) as FakeLog;
  const cleanup = () => rmSync(dir, { recursive: true, force: true });

  const env: NodeJS.ProcessEnv = {
    ...process.env,
    PATH: `${dir}${path.delimiter}${process.env.PATH ?? ""}`,
    FAKE_AGY_SCENARIO: JSON.stringify(scenario),
    FAKE_AGY_LOG: logPath,
  };
  delete env.AGY_BIN;
  delete env.TH2CODE_AGY_BIN;
  if (process.platform === "win32") env.TH2CODE_AGY_BIN = binPath;

  return { dir, binPath, logPath, env, readLog, cleanup };
}

function makeJob(overrides: Partial<Job> = {}): Job {
  return {
    sessionId: "s-1",
    agentId: "a-1",
    parentAgentId: null,
    runId: "r-1",
    attempt: 1,
    target: {
      provider: "antigravity",
      connectionId: "conn-agy",
      modelId: "gemini-2.5-flash",
    },
    role: "implement",
    task: "Return JSON summary",
    baseRevision: "ff992c605221f5977d22088f6be57f5ccbfb8492",
    workspaceId: "ws-1",
    scopeId: "scope-1",
    contextManifestId: "ctx-1",
    budgetId: "budget-1",
    ...overrides,
  };
}

function makeContext(
  env: NodeJS.ProcessEnv,
  overrides: Partial<Context> = {},
): { ctx: Context; emitted: string[]; controller: AbortController } {
  const controller = new AbortController();
  const emitted: string[] = [];
  const ctx: Context = {
    cwd: env.FAKE_AGY_LOG ? path.dirname(env.FAKE_AGY_LOG) : process.cwd(),
    env,
    signal: controller.signal,
    emit: (text) => {
      emitted.push(text);
    },
    ask: async () => {
      throw new Error("unexpected ask");
    },
    tool: async () => {
      throw new Error("unexpected tool");
    },
    ...overrides,
  };
  return { ctx, emitted, controller };
}

function assertAgyInvocation(log: FakeLog, cwd: string) {
  if (process.platform !== "darwin") {
    assert.deepEqual(log.argv, ["acp", "--sandbox", "--include-default-customizations=false"]);
    return;
  }
  const profile = log.profile;
  assert.ok(profile);
  assert.equal(path.dirname(profile), cwd);
  assert.match(path.basename(profile), /^\.agy-[a-zA-Z0-9]{6}$/);
  for (const dir of [profile, path.join(profile, "antigravity-acp")]) {
    const stat = lstatSync(dir);
    assert.ok(stat.isDirectory());
    assert.equal(stat.mode & 0o777, 0o700);
  }
  assert.equal(log.tmp, cwd);
  assert.equal(log.disableUpdate, "true");
  assert.deepEqual(log.argv, [
    "acp",
    "--gemini-dir",
    profile,
    "--app-data-dir",
    "antigravity-acp",
    "--sandbox",
    "--disable-telemetry",
    "--include-default-customizations=false",
    "--log-file",
    "/dev/null",
  ]);
}

function isPidAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

test("models discovers flat and grouped configOptions models and invokes only agy acp", async () => {
  const harness = createHarness({
    configOptions: [
      {
        id: "mode",
        category: "mode",
        type: "select",
        currentValue: "ask",
        options: [{ value: "ask", name: "Ask" }],
      },
      {
        id: "llm_model",
        category: "model",
        type: "select",
        currentValue: "gemini-2.5-pro",
        options: [
          {
            group: "featured",
            name: "Featured",
            options: [
              { value: "gemini-2.5-pro", name: "Gemini 2.5 Pro" },
              { value: "gemini-2.5-flash", name: "Gemini 2.5 Flash" },
            ],
          },
          { value: "gemini-2.5-pro", name: "Duplicate" },
          { value: "gemini-3-neon", name: "Gemini 3 Neon" },
        ],
      },
    ],
  });

  try {
    const { ctx } = makeContext(harness.env);
    const models = await agy.models(ctx);
    assert.deepEqual(models, ["gemini-2.5-pro", "gemini-2.5-flash", "gemini-3-neon"]);

    const log = harness.readLog();
    assertAgyInvocation(log, harness.dir);
    assert.equal(isPidAlive(log.pid), false);

    const initMsg = log.received[0] as {
      method: string;
      params: Record<string, unknown>;
    };
    assert.equal(initMsg.method, "initialize");
    assert.deepEqual(
      log.received.map((m) => (m as { method: string }).method),
      ["initialize", "session/new"],
    );
    assert.deepEqual(initMsg.params.clientCapabilities, {
      fs: { readTextFile: false, writeTextFile: false },
      terminal: false,
    });
  } finally {
    harness.cleanup();
  }
});

test("run selects configOptions model, streams agent_message_chunk, and ignores thought/other-session chunks", async () => {
  const harness = createHarness({
    configOptions: [
      {
        id: "model_selector",
        category: "model",
        type: "select",
        currentValue: "gemini-2.5-pro",
        options: [
          { value: "gemini-2.5-pro", name: "Gemini 2.5 Pro" },
          { value: "gemini-2.5-flash", name: "Gemini 2.5 Flash" },
        ],
      },
    ],
    promptChunks: [
      { sessionUpdate: "agent_thought_chunk", text: "internal reasoning" },
      {
        sessionUpdate: "agent_message_chunk",
        sessionId: "other-session",
        text: "WRONG",
      },
      {
        sessionUpdate: "agent_message_chunk",
        text: '{"summary":"日本語',
        crlf: true,
      },
      { sessionUpdate: "agent_message_chunk", text: 'テスト"}' },
    ],
  });

  try {
    const { ctx, emitted } = makeContext(harness.env);
    ctx.reportTokens = () => assert.fail("ACP v1 has no standard prompt usage total");
    const result = await agy.run(makeJob(), ctx);
    assert.equal(result, '{"summary":"日本語テスト"}');
    assert.deepEqual(emitted, ['{"summary":"日本語', 'テスト"}']);

    const log = harness.readLog();
    assertAgyInvocation(log, harness.dir);
    const methods = log.received.map((m) => (m as { method?: string }).method);
    assert.deepEqual(methods, [
      "initialize",
      "session/new",
      "session/set_config_option",
      "session/prompt",
    ]);
    const setConfig = log.received[2] as {
      params: { sessionId: string; configId: string; value: string };
    };
    assert.deepEqual(setConfig.params, {
      sessionId: "sess-agy-1",
      configId: "model_selector",
      value: "gemini-2.5-flash",
    });
  } finally {
    harness.cleanup();
  }
});

test("run rejects wrong provider, unavailable model, and silent model fallback without sending prompt", async () => {
  const { ctx: dummyCtx } = makeContext(process.env);
  await assert.rejects(
    () =>
      agy.run(
        makeJob({
          target: { provider: "codex", connectionId: "c1", modelId: "gpt-5" },
        }),
        dummyCtx,
      ),
    /Invalid provider/,
  );

  const unavailableHarness = createHarness({});
  try {
    const { ctx } = makeContext(unavailableHarness.env);
    await assert.rejects(
      () =>
        agy.run(
          makeJob({
            target: {
              provider: "antigravity",
              connectionId: "conn-agy",
              modelId: "nonexistent-model",
            },
          }),
          ctx,
        ),
      /not available/,
    );
    const methods = unavailableHarness
      .readLog()
      .received.map((m) => (m as { method?: string }).method);
    assert.equal(methods.includes("session/prompt"), false);
  } finally {
    unavailableHarness.cleanup();
  }

  const fallbackHarness = createHarness({
    setConfigOverride: [
      {
        id: "model",
        category: "model",
        type: "select",
        currentValue: "gemini-2.5-pro",
        options: [
          { value: "gemini-2.5-pro", name: "Gemini 2.5 Pro" },
          { value: "gemini-2.5-flash", name: "Gemini 2.5 Flash" },
        ],
      },
    ],
  });
  try {
    const { ctx } = makeContext(fallbackHarness.env);
    await assert.rejects(() => agy.run(makeJob(), ctx), /model mismatch/);
    const methods = fallbackHarness
      .readLog()
      .received.map((m) => (m as { method?: string }).method);
    assert.equal(methods.includes("session/prompt"), false);
  } finally {
    fallbackHarness.cleanup();
  }
  const setConfigErrHarness = createHarness({
    setConfigError: { code: -32602, message: "unsupported model selection" },
  });
  try {
    const { ctx } = makeContext(setConfigErrHarness.env);
    await assert.rejects(() => agy.run(makeJob(), ctx), /unsupported model selection/);
    const methods = setConfigErrHarness
      .readLog()
      .received.map((m) => (m as { method?: string }).method);
    assert.equal(methods.includes("session/prompt"), false);
  } finally {
    setConfigErrHarness.cleanup();
  }
});

test("permission relay forwards options to ctx.ask and returns exact selected optionId", async () => {
  const harness = createHarness({
    permissionRequest: {
      id: 42,
      toolCall: {
        toolCallId: "call-perm-1",
        title: "Read config file",
        kind: "read",
        locations: [{ path: "src/app.ts", line: 12 }],
        rawInput: { path: "src/app.ts" },
      },
      options: [
        { optionId: "opt_allow", name: "Allow", kind: "allow_once" },
        { optionId: "opt_allow_all", name: "Allow", kind: "allow_always" },
        { optionId: "opt_reject", name: "Reject", kind: "reject_once" },
      ],
    },
    unsupportedRequest: {
      id: 77,
      method: "terminal/create",
      params: { command: "rm -rf /" },
    },
    promptChunks: [{ text: "done" }],
  });

  try {
    const asks: Array<{ nativeId: string; text: string; options: string[] }> = [];
    const { ctx } = makeContext(harness.env, {
      ask: async (nativeId, text, options) => {
        asks.push({ nativeId, text, options });
        return "Allow (opt_allow)";
      },
    });

    const out = await agy.run(makeJob(), ctx);
    assert.equal(out, "done");
    assert.equal(asks.length, 1);
    const firstAsk = asks[0];
    assert.ok(firstAsk);
    assert.equal(firstAsk.nativeId, "call-perm-1");
    assert.match(firstAsk.text, /\[read\] Read config file/);
    assert.match(firstAsk.text, /src\/app\.ts:12/);
    assert.deepEqual(firstAsk.options, ["Allow (opt_allow)", "Allow (opt_allow_all)", "Reject"]);

    const log = harness.readLog();
    assert.deepEqual(log.permissionOutcome, {
      outcome: "selected",
      optionId: "opt_allow",
    });
    assert.deepEqual((log.unsupportedResponse as { error?: { code: number } }).error?.code, -32601);
  } finally {
    harness.cleanup();
  }
});

test("permission relay never auto-approves on ask failure, unknown choice, or cross-session request", async () => {
  const rejectChoiceHarness = createHarness({
    permissionRequest: {
      id: 49,
      toolCall: {
        toolCallId: "call-reject",
        title: "Modify file",
        kind: "edit",
      },
      options: [
        { optionId: "allow_once", name: "Allow once", kind: "allow_once" },
        { optionId: "reject_once", name: "Reject", kind: "reject_once" },
      ],
    },
    promptChunks: [{ text: "rejected-cleanly" }],
  });
  try {
    const { ctx } = makeContext(rejectChoiceHarness.env, {
      ask: async () => "Reject",
    });
    let invalidated = false;
    ctx.invalidatePermission = () => {
      invalidated = true;
    };
    const out = await agy.run(makeJob(), ctx);
    assert.equal(invalidated, true);
    assert.equal(out, "rejected-cleanly");
    assert.deepEqual(rejectChoiceHarness.readLog().permissionOutcome, {
      outcome: "selected",
      optionId: "reject_once",
    });
  } finally {
    rejectChoiceHarness.cleanup();
  }

  const rejectHarness = createHarness({
    permissionRequest: { id: 50 },
    promptChunks: [{ text: "after-cancel" }],
  });
  try {
    const { ctx } = makeContext(rejectHarness.env, {
      ask: async () => {
        throw new Error("user dismissed dialog");
      },
    });
    await agy.run(makeJob(), ctx);
    assert.deepEqual(rejectHarness.readLog().permissionOutcome, {
      outcome: "cancelled",
    });
  } finally {
    rejectHarness.cleanup();
  }

  const unknownChoiceHarness = createHarness({
    permissionRequest: { id: 51 },
    promptChunks: [{ text: "after-unknown" }],
  });
  try {
    const { ctx } = makeContext(unknownChoiceHarness.env, {
      ask: async () => "invented-option",
    });
    await agy.run(makeJob(), ctx);
    assert.deepEqual(unknownChoiceHarness.readLog().permissionOutcome, {
      outcome: "cancelled",
    });
  } finally {
    unknownChoiceHarness.cleanup();
  }

  const wrongSessionHarness = createHarness({
    permissionRequest: { id: 52, sessionId: "foreign-session" },
    promptChunks: [{ text: "after-foreign" }],
  });
  try {
    let askCalled = false;
    const { ctx } = makeContext(wrongSessionHarness.env, {
      ask: async () => {
        askCalled = true;
        return "Allow once";
      },
    });
    await agy.run(makeJob(), ctx);
    assert.equal(askCalled, false);
    assert.deepEqual(wrongSessionHarness.readLog().permissionOutcome, {
      outcome: "cancelled",
    });
  } finally {
    wrongSessionHarness.cleanup();
  }
});

test("cancellation aborts before spawn, cancels mid-prompt, cancels pending permission, and leaves no orphan process", async () => {
  const preAborted = new AbortController();
  preAborted.abort();
  const preHarness = createHarness({});
  try {
    const { ctx } = makeContext(preHarness.env, { signal: preAborted.signal });
    await assert.rejects(() => agy.run(makeJob(), ctx), { name: "AbortError" });
    assert.throws(() => preHarness.readLog());
  } finally {
    preHarness.cleanup();
  }

  const midPromptHarness = createHarness({
    hangOn: "prompt",
    ignoreEof: true,
    promptChunks: [{ text: "started" }],
  });
  try {
    let abortFn: (() => void) | undefined;
    const { ctx, controller } = makeContext(midPromptHarness.env, {
      emit: (text) => {
        if (text === "started") abortFn?.();
      },
    });
    abortFn = () => controller.abort();

    await assert.rejects(() => agy.run(makeJob(), ctx), { name: "AbortError" });
    const log = midPromptHarness.readLog();
    assert.equal(log.cancelledSessionId, "sess-agy-1");
    assert.equal(isPidAlive(log.pid), false);
  } finally {
    midPromptHarness.cleanup();
  }

  const pendingPermHarness = createHarness({
    permissionRequest: { id: 60 },
    hangOn: "prompt",
    ignoreEof: true,
  });
  try {
    let resolveAsk: ((value: string) => void) | undefined;
    const { ctx, controller } = makeContext(pendingPermHarness.env, {
      ask: () =>
        new Promise<string>((resolve) => {
          resolveAsk = resolve;
          setTimeout(() => controller.abort(), 20);
        }),
    });

    await assert.rejects(() => agy.run(makeJob(), ctx), { name: "AbortError" });
    resolveAsk?.("Allow once");

    const log = pendingPermHarness.readLog();
    assert.deepEqual(log.permissionOutcome, { outcome: "cancelled" });
    assert.equal(log.cancelledSessionId, "sess-agy-1");
    assert.equal(isPidAlive(log.pid), false);
  } finally {
    pendingPermHarness.cleanup();
  }
});

test("handles missing binary, malformed stdout, crash, timeout, and refusal stopReason cleanly", async () => {
  const { ctx: missingCtx } = makeContext({
    ...process.env,
    TH2CODE_AGY_BIN: "/nonexistent/path/to/agy-missing-binary",
  });
  await assert.rejects(
    () => agy.models(missingCtx),
    process.platform === "win32"
      ? /Windows の CLI にはローカルの \.exe/
      : process.platform === "darwin" || process.platform === "linux"
        ? /agy acp exited \(code 127\)/
        : /Failed to spawn agy acp/,
  );

  const malformedHarness = createHarness({ malformedStdoutOn: "prompt" });
  try {
    const { ctx } = makeContext(malformedHarness.env);
    await assert.rejects(() => agy.run(makeJob(), ctx), /Malformed JSON-RPC/);
    assert.equal(isPidAlive(malformedHarness.readLog().pid), false);
  } finally {
    malformedHarness.cleanup();
  }

  const crashHarness = createHarness({
    crashOn: "prompt",
    stderrMessage: "authentication token expired",
  });
  try {
    const { ctx } = makeContext(crashHarness.env);
    await assert.rejects(() => agy.run(makeJob(), ctx), /authentication token expired/);
  } finally {
    crashHarness.cleanup();
  }

  for (const ms of [120, 1500]) {
    const timeoutHarness = createHarness({
      hangOn: "initialize",
      ignoreEof: true,
    });
    const spawned: ChildProcess[] = [];
    const record = (message: unknown) =>
      spawned.push((message as { process: ChildProcess }).process);
    subscribe("child_process", record);
    try {
      const { ctx } = makeContext({
        ...timeoutHarness.env,
        AGY_CONTROL_TIMEOUT_MS: String(ms),
      });
      await assert.rejects(() => agy.models(ctx), /timed out/);
      assert.equal(spawned.length, 1);
      const pid = spawned[0].pid;
      assert.ok(pid);
      assert.equal(isPidAlive(pid), false);
      if (ms === 1500) {
        const logged = timeoutHarness.readLog();
        if (["win32", "darwin", "linux"].includes(process.platform)) {
          assert.equal(logged.ppid, pid);
          assert.notEqual(logged.pid, pid);
        } else assert.equal(logged.pid, pid);
        assert.equal(isPidAlive(logged.pid), false);
      }
    } finally {
      unsubscribe("child_process", record);
      timeoutHarness.cleanup();
    }
  }
  const refusalHarness = createHarness({ stopReason: "refusal" });
  try {
    const { ctx } = makeContext(refusalHarness.env);
    await assert.rejects(() => agy.run(makeJob(), ctx), /stopped with reason: refusal/);
  } finally {
    refusalHarness.cleanup();
  }
});

for (const [name, setConfigOverride] of [
  ["absent", []],
  ["missing value", [{ id: "model", category: "model", type: "select" }]],
  [
    "wrong option",
    [
      {
        id: "other",
        category: "model",
        type: "select",
        currentValue: "gemini-2.5-flash",
      },
    ],
  ],
] as const) {
  test("A03 reject incomplete model confirmation: " + name, async () => {
    const harness = createHarness({
      setConfigOverride: [...setConfigOverride],
    });
    try {
      const { ctx } = makeContext(harness.env);
      await assert.rejects(() => agy.run(makeJob(), ctx), /model mismatch/);
      assert.equal(
        harness
          .readLog()
          .received.some((m) => (m as { method?: string }).method === "session/prompt"),
        false,
      );
    } finally {
      harness.cleanup();
    }
  });
}

const allow = { optionId: "yes", name: "Allow", kind: "allow_once" };
for (const [name, permissionRequest] of Object.entries({
  "duplicate options": {
    options: [allow, { ...allow, name: "Reject", kind: "reject_once" }],
  },
  "invalid kind": { options: [{ ...allow, kind: "unknown" }] },
  "missing tool id": { toolCall: { title: "Read" } },
  "changed request": { toolCall: { toolCallId: "tc-1", title: "Write" } },
}))
  test("A04 ACP cancels " + name, async () => {
    const harness = createHarness({
      permissionRequest,
      ...(name === "changed request"
        ? {
            unsupportedRequest: {
              id: 77,
              method: "session/request_permission",
              params: {
                sessionId: "sess-agy-1",
                toolCall: { toolCallId: "tc-1", title: "Read" },
                options: [allow],
              },
            },
          }
        : {}),
      promptChunks: [{ text: "done" }],
    });
    try {
      let calls = 0;
      const { ctx } = makeContext(harness.env, {
        ask: async (_id, _msg, opts) => {
          calls++;
          return opts[0];
        },
      });
      await agy.run(makeJob(), ctx);
      assert.equal(calls, name === "changed request" ? 1 : 0);
      assert.deepEqual(harness.readLog().permissionOutcome, {
        outcome: "cancelled",
      });
    } finally {
      harness.cleanup();
    }
  });
