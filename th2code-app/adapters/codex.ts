import { detached, ownGroup, ownedCommand } from "./process-group.ts";
import { tokenSum } from "./usage.ts";
import { type ChildProcess, spawn } from "node:child_process";
import { createInterface } from "node:readline";
import type { Adapter, Context, Job } from "../contract.ts";

const off = [
  "apps",
  "hooks",
  "plugins",
  "shell_tool",
  "unified_exec",
  "shell_snapshot",
  "multi_agent_v2",
  "skill_mcp_dependency_install",
];
const config = [
  "agents.enabled=false",
  'web_search="disabled"',
  "notify=[]",
  "project_doc_max_bytes=0",
  "features.skip_host_skill_discovery=true",
];
async function invoke(c: Context, job?: Job, disabled: string[] = []): Promise<string[]> {
  c.signal.throwIfAborted();
  const settings = [...config, ...disabled.map((name) => "mcp_servers." + name + ".enabled=false")];
  const args = [
    "app-server",
    "--strict-config",
    ...settings.flatMap((v) => ["-c", v]),
    ...off.flatMap((v) => ["--disable", v]),
  ];
  const proc = ownGroup(
    spawn(...ownedCommand("codex", args, c.env), {
      cwd: c.cwd,
      env: c.env,
      stdio: ["pipe", "pipe", "ignore"],
      windowsHide: true,
      detached,
    }),
    c.signal,
  );
  const stopped = new Promise<void>((resolve) => {
    // A failed spawn has no exit event. A helper holding stdout can delay close.
    proc.once("exit", () => resolve());
    proc.once("close", () => resolve());
  });
  const reader = createInterface({ input: proc.stdout });
  const lines = reader[Symbol.asyncIterator]();
  let seq = 0,
    threadId = "",
    turnId = "",
    final = "",
    delta = "",
    failure = "";
  function send(msg: object) {
    proc.stdin.write(JSON.stringify(msg) + "\n");
  }
  function abort() {
    if (turnId)
      send({
        id: ++seq,
        method: "turn/interrupt",
        params: { threadId, turnId },
      });
    reader.close();
  }
  function fail() {
    failure = "Codex CLI を起動・接続できません";
    reader.close();
  }
  proc.on("error", fail);
  proc.stdin.on("error", fail);
  proc.stdout.on("error", fail);
  c.signal.addEventListener("abort", abort, { once: true });
  const timer = setTimeout(() => {
    failure = "Codex 初期化タイムアウト";
    abort();
  }, 30000);
  async function next() {
    for (;;) {
      c.signal.throwIfAborted();
      if (failure) throw Error(failure);
      const { value, done } = await lines.next();
      c.signal.throwIfAborted();
      if (done) throw Error(failure || "Codex 切断");
      if (value.length > 8388608) throw Error("Codex 応答過大");
      const msg = JSON.parse(value);
      if (!msg.method || msg.id === undefined) return msg;
      const { id, method } = msg;
      // A refusal also invalidates any proposal returned by this turn.
      c.invalidatePermission?.();
      if (method === "item/permissions/requestApproval")
        send({ id, result: { permissions: {}, scope: "turn" } });
      else if (
        method === "item/commandExecution/requestApproval" ||
        method === "item/fileChange/requestApproval"
      )
        send({ id, result: { decision: "decline" } });
      else send({ id, error: { code: -32601, message: "Unsupported request" } });
    }
  }
  async function rpc(method: string, params: object) {
    const id = ++seq;
    send({ method, id, params });
    for (;;) {
      const m = await next();
      if (m.method) continue;
      if (m.id !== id || m.error || !m.result) throw Error("Codex " + method + " 応答エラー");
      return m.result;
    }
  }
  try {
    await rpc("initialize", {
      clientInfo: { name: "th2code", version: "0.1.0" },
    });
    send({ method: "initialized", params: {} });
    const cfg = (await rpc("config/read", {})).config;
    if (
      off.some((k) => cfg.features?.[k] !== false) ||
      cfg.agents?.enabled !== false ||
      cfg.web_search !== "disabled" ||
      cfg.notify?.length ||
      (cfg.model_provider && cfg.model_provider !== "openai") ||
      cfg.openai_base_url
    )
      throw Error("Codex 実効設定を確認できません");
    const servers = Object.keys(cfg.mcp_servers ?? {}).filter(
      (k) => cfg.mcp_servers[k].enabled !== false,
    );
    if (servers.length) {
      if (disabled.length || servers.some((k) => !/^[-a-zA-Z0-9_]+$/.test(k)))
        throw Error("Codex MCP 分離不能");
      return invoke(c, job, servers);
    }
    const account = (await rpc("account/read", { refreshToken: false })).account;
    if (account?.type !== "chatgpt") throw Error("Codex ChatGPT ログインが必要です");
    const models = new Set<string>();
    const efforts = new Set<string>();
    let cursor = null;
    for (let i = 0; i < 50; i++) {
      const page = await rpc("model/list", {
        cursor,
        limit: 100,
        includeHidden: false,
      });
      for (const row of page.data)
        if (!row.hidden && typeof row.model === "string") {
          models.add(row.model);
          const supported = (
            Array.isArray(row.supportedReasoningEfforts) ? row.supportedReasoningEfforts : []
          )
            .map((e: { reasoningEffort?: unknown }) => e?.reasoningEffort)
            .filter((e: unknown): e is string => typeof e === "string");
          if (job && row.model === job.target.modelId) for (const e of supported) efforts.add(e);
          if (!job) c.reportEfforts?.(row.model, supported);
        }
      cursor = page.nextCursor;
      if (cursor === null) break;
      if (typeof cursor !== "string" || i === 49) throw Error("Codex モデル一覧不完全");
    }
    if (!job) return [...models];
    const model = job.target.modelId;
    if (
      !models.has(model) ||
      job.target.provider !== "codex" ||
      job.target.connectionId !== "codex"
    )
      throw Error("Codex 接続・モデルを再選択してください");
    if (job.target.effort && !efforts.has(job.target.effort))
      throw Error("Codex では指定した推論レベルを利用できません");
    const started = await rpc("thread/start", {
      cwd: c.cwd,
      model,
      ephemeral: true,
      sandbox: "read-only",
    });
    threadId = started.thread.id;
    if (
      !threadId ||
      started.model !== model ||
      started.modelProvider !== "openai" ||
      started.sandbox.type !== "readOnly" ||
      started.sandbox.networkAccess !== false
    )
      throw Error("Codex モデルまたは隔離設定の不一致");
    const turn = await rpc("turn/start", {
      threadId,
      ...(job.target.effort ? { effort: job.target.effort } : {}),
      input: [{ type: "text", text: job.task, text_elements: [] }],
    });
    turnId = turn.turn.id;
    if (!turnId) throw Error("Codex ターン ID 不明");
    clearTimeout(timer);
    let total: number | undefined;
    for (;;) {
      const { method, params: p } = await next();
      if (p?.threadId !== threadId) continue;
      if (method === "turn/completed" && p.turn?.id === turnId) {
        if (total !== undefined) c.reportTokens?.(total);
        c.signal.throwIfAborted();
        if (p.turn.status !== "completed" || !(final || delta)) throw Error("Codex 応答未完了");
        return [final || delta];
      }
      if (p.turnId !== turnId) continue;
      if (method === "thread/tokenUsage/updated") {
        const latest = tokenSum(p.tokenUsage?.total?.totalTokens);
        total = total === undefined || latest >= total ? latest : NaN;
      }
      if (method === "item/agentMessage/delta" && typeof p.delta === "string") {
        delta += p.delta;
        if (delta.length > 2097152) throw Error("Codex 出力過大");
        c.emit(p.delta);
      }
      if (
        method === "item/completed" &&
        p.item?.type === "agentMessage" &&
        typeof p.item.text === "string"
      )
        final = p.item.text;
    }
  } finally {
    clearTimeout(timer);
    c.signal.removeEventListener("abort", abort);
    reader.close();
    proc.stdin.end();
    await joinCodex(proc, stopped, detached ? undefined : c.signal);
  }
}
// POSIX supervisors already observe abort until exit. On Windows the Job
// supervisor owns the descendants and stdin can no longer carry an interrupt.
export async function joinCodex(
  proc: Pick<ChildProcess, "kill">,
  stopped: Promise<void>,
  windowsStop?: AbortSignal,
) {
  const terminate = () => proc.kill("SIGKILL");
  const fallback = setTimeout(terminate, 1500);
  fallback.unref();
  try {
    windowsStop?.addEventListener("abort", terminate, { once: true });
    if (windowsStop?.aborted) terminate();
    await stopped;
  } finally {
    clearTimeout(fallback);
    windowsStop?.removeEventListener("abort", terminate);
  }
}

export const codex: Adapter = {
  models: (c) => invoke(c),
  run: async (job, c) => (await invoke(c, job))[0],
};
