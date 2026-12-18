import { cliEnvironment } from "./engine.ts";
import * as NodeChildProcess from "node:child_process";
import * as NodeOS from "node:os";
import { resolveAgyBinary } from "../adapters/agy-binary.ts";
import { claudeQuotas } from "../adapters/claude-quota.ts";
import { joinCodex } from "../adapters/codex.ts";
import { detached, ownGroup, ownedCommand } from "../adapters/process-group.ts";
import type { Target } from "../contract.ts";

// Quotas come only from the official CLIs' own reports. Providers without one
// (Gemini API) and anything unparseable stay unknown (absent).
const TIMEOUT_MS = 15_000;
const MAX_OUTPUT = 1_048_576;

type Json = Record<string, unknown>;
type Send = (msg: object) => void;
type Script<T> =
  | { start: (send: Send) => void; line: (msg: Json, send: Send) => T | undefined }
  | { end: (stdout: string) => T };

const isRecord = (v: unknown): v is Json =>
  typeof v === "object" && v !== null && !Array.isArray(v);
const clamp = (n: number) => Math.min(100, Math.max(0, n));

async function exchange<T>(
  command: string,
  args: string[],
  env: NodeJS.ProcessEnv,
  signal: AbortSignal,
  script: Script<T>,
): Promise<T> {
  signal.throwIfAborted();
  const stop = new AbortController();
  const abort = () => stop.abort();
  signal.addEventListener("abort", abort, { once: true });
  const timer = setTimeout(abort, TIMEOUT_MS);
  let proc;
  try {
    proc = ownGroup(
      NodeChildProcess.spawn(...ownedCommand(command, args, env), {
        cwd: NodeOS.tmpdir(),
        env,
        stdio: ["pipe", "pipe", "ignore"],
        shell: false,
        windowsHide: true,
        detached,
      }),
      stop.signal,
    );
  } catch (err) {
    clearTimeout(timer);
    signal.removeEventListener("abort", abort);
    throw err;
  }
  const child = proc;
  const stopped = new Promise<void>((resolve) => {
    // A failed spawn has no exit event. A helper holding stdout can delay close.
    child.once("exit", () => resolve());
    child.once("close", () => resolve());
  });
  let ok = false;
  try {
    const value = await new Promise<T>((resolve, reject) => {
      const fail = (message: string) => reject(Error(message));
      const broken = () => fail("クォータ CLI を起動・接続できません");
      child.on("error", broken);
      child.stdin.on("error", broken);
      child.stdout.on("error", broken);
      stop.signal.addEventListener(
        "abort",
        () => reject(signal.aborted ? signal.reason : Error("クォータ CLI タイムアウト")),
        { once: true },
      );
      const send: Send = (msg) => {
        child.stdin.write(JSON.stringify(msg) + "\n");
      };
      let size = 0,
        buffer = "";
      child.stdout.setEncoding("utf8");
      child.stdout.on("data", (chunk: string) => {
        size += Buffer.byteLength(chunk);
        if (size > MAX_OUTPUT) return fail("クォータ CLI 出力過大");
        buffer += chunk;
        if (!("line" in script)) return;
        for (let i = buffer.indexOf("\n"); i >= 0; i = buffer.indexOf("\n")) {
          const text = buffer.slice(0, i).trim();
          buffer = buffer.slice(i + 1);
          if (!text) continue;
          try {
            const msg = JSON.parse(text);
            if (!isRecord(msg)) throw Error("クォータ CLI 応答不正");
            const v = script.line(msg, send);
            if (v !== undefined) return resolve(v);
          } catch (err) {
            return reject(err);
          }
        }
      });
      child.stdout.once("end", () => {
        if (!("end" in script)) return fail("クォータ CLI 切断");
        try {
          resolve(script.end(buffer));
        } catch (err) {
          reject(err);
        }
      });
      if ("start" in script) script.start(send);
    });
    ok = true;
    return value;
  } finally {
    clearTimeout(timer);
    signal.removeEventListener("abort", abort);
    child.stdout.destroy();
    child.stdin.end();
    if (!ok) stop.abort();
    await joinCodex(child, stopped, detached ? undefined : stop.signal);
  }
}

type AgyGroup = { members: string[]; families: string[]; percent: number | undefined };
const norm = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, "");

function agyGroupPercent(buckets: unknown[]): number | undefined {
  let recognized = false;
  let malformed = false;
  let remaining = 1;
  for (const b of buckets) {
    if (
      !isRecord(b) ||
      typeof b.window !== "string" ||
      !b.window.trim() ||
      typeof b.remaining_fraction !== "number" ||
      !Number.isFinite(b.remaining_fraction) ||
      b.remaining_fraction < 0 ||
      b.remaining_fraction > 1
    ) {
      malformed = true;
      continue;
    }
    if (b.window === "5h" || b.window === "weekly") recognized = true;
    // Other periods can tighten an allowance but cannot establish one.
    remaining = Math.min(remaining, b.remaining_fraction);
  }
  if (!recognized) return undefined;
  // Unknown quotas remain eligible in autoRoute. Preserve a proven exclusion.
  const percent = clamp(remaining * 100);
  return malformed && percent >= 10 ? undefined : percent;
}

export function parseAgyUsage(stdout: string): AgyGroup[] {
  const raw: unknown = JSON.parse(stdout);
  if (!isRecord(raw) || raw.status !== "SUCCESS") throw Error("agy usage 失敗");
  const command = raw.command;
  if (!isRecord(command) || command.name !== "usage" || !isRecord(command.data))
    throw Error("agy usage 応答不正");
  const groups = command.data.groups;
  if (!Array.isArray(groups)) throw Error("agy usage 応答不正");
  const result: AgyGroup[] = [];
  for (const g of groups) {
    if (!isRecord(g) || typeof g.name !== "string" || !Array.isArray(g.buckets)) continue;
    // Keep unknown groups in matching so exact members cannot inherit a
    // different group's family allowance.
    const listed =
      typeof g.description === "string"
        ? /Models within this group:(.*)$/s.exec(g.description)?.[1]
        : undefined;
    result.push({
      members: (listed ?? "").split(",").map(norm).filter(Boolean),
      families: g.name
        .toLowerCase()
        .split(/[^a-z0-9]+/)
        .filter((w) => w && w !== "and" && w !== "models" && w !== "model"),
      percent: agyGroupPercent(g.buckets),
    });
  }
  return result;
}

// A model belongs to a group named in the CLI's own report: an exact listed
// member, or the group's family word as the ID's first token. Ambiguity → unknown.
export function agyPercent(groups: AgyGroup[], modelId: string) {
  const id = norm(modelId);
  const first =
    modelId
      .toLowerCase()
      .split(/[^a-z0-9]+/)
      .find(Boolean) ?? "";
  let hits = groups.filter((g) => g.members.includes(id));
  if (hits.length === 0) hits = groups.filter((g) => g.families.includes(first));
  return hits.length === 1 ? hits[0].percent : undefined;
}

function readAgy(env: NodeJS.ProcessEnv, signal: AbortSignal) {
  const command = resolveAgyBinary(env);
  return exchange(
    command,
    ["usage", "--json"],
    { ...env, AGY_CLI_DISABLE_AUTO_UPDATE: "true" },
    signal,
    { end: parseAgyUsage },
  );
}

const codexConfig = [
  "agents.enabled=false",
  'web_search="disabled"',
  "notify=[]",
  "project_doc_max_bytes=0",
  "features.skip_host_skill_discovery=true",
];
const codexOff = [
  "apps",
  "hooks",
  "plugins",
  "shell_tool",
  "unified_exec",
  "shell_snapshot",
  "multi_agent_v2",
  "skill_mcp_dependency_install",
];

function explicitlyStopped(limit: Json) {
  const reached = limit.rateLimitReachedType;
  return (
    limit.spendControlReached === true ||
    (typeof reached === "string" &&
      [
        "rate_limit_reached",
        "workspace_owner_credits_depleted",
        "workspace_member_credits_depleted",
        "workspace_owner_usage_limit_reached",
        "workspace_member_usage_limit_reached",
      ].includes(reached))
  );
}

function controlPercent(limit: Json): number | undefined {
  if (explicitlyStopped(limit)) return 0;
  const cap = limit.individualLimit;
  if (
    isRecord(cap) &&
    typeof cap.limit === "string" &&
    /^\d+(?:\.\d+)?$/.test(cap.limit) &&
    typeof cap.remainingPercent === "number" &&
    cap.remainingPercent >= 0 &&
    cap.remainingPercent <= 100
  )
    return cap.remainingPercent;
}

function routingPercent(limit: Json) {
  const control = controlPercent(limit);
  if (control === 0) return 0;
  let plan: number | undefined;
  for (const w of [limit.primary, limit.secondary]) {
    if (w === null || w === undefined) continue;
    if (!isRecord(w) || typeof w.usedPercent !== "number" || !Number.isFinite(w.usedPercent))
      return undefined;
    plan = Math.min(plan ?? 100, clamp(100 - w.usedPercent));
  }
  // The individual credit cap constrains routing but is not a subscription window.
  return plan === undefined ? control : Math.min(plan, control ?? 100);
}

export function codexPercent(result: Json, modelId: string) {
  if (result.ordinaryUsageAllowed === false) return 0;
  const fallback = isRecord(result.rateLimits) ? result.rateLimits : undefined;
  const applicable =
    fallback && (fallback.normalModelSlug == null || fallback.normalModelSlug === modelId)
      ? fallback
      : undefined;
  const control = applicable && controlPercent(applicable);
  if (control === 0) return 0;
  const byId = isRecord(result.rateLimitsByLimitId)
    ? Object.values(result.rateLimitsByLimitId).filter(
        (l): l is Json => isRecord(l) && l.normalModelSlug === modelId,
      )
    : [];
  if (byId.length > 1) return byId.some(explicitlyStopped) ? 0 : undefined;
  if (!byId.length) return applicable && routingPercent(applicable);
  const percent = routingPercent(byId[0]);
  return percent === undefined ? undefined : Math.min(percent, control ?? 100);
}

function readCodex(env: NodeJS.ProcessEnv, signal: AbortSignal) {
  const args = [
    "app-server",
    "--strict-config",
    ...codexConfig.flatMap((v) => ["-c", v]),
    ...codexOff.flatMap((v) => ["--disable", v]),
  ];
  return exchange<Json>("codex", args, env, signal, {
    start: (send) =>
      send({
        id: 1,
        method: "initialize",
        params: { clientInfo: { name: "th2code", version: "0.1.0" } },
      }),
    line: (msg, send) => {
      if (typeof msg.method === "string") {
        if (msg.id !== undefined)
          send({
            id: msg.id,
            error: { code: -32601, message: "Unsupported request" },
          });
        return undefined;
      }
      if (msg.error || !isRecord(msg.result)) throw Error("Codex クォータ応答エラー");
      if (msg.id === 1) {
        send({ method: "initialized", params: {} });
        send({ id: 2, method: "account/rateLimits/read", params: {} });
        return undefined;
      }
      if (msg.id === 2) return msg.result;
      throw Error("Codex クォータ応答エラー");
    },
  });
}

export async function readQuotas(
  targets: Target[],
  signal: AbortSignal,
): Promise<Record<string, number>> {
  signal.throwIfAborted();
  const env = cliEnvironment();
  const agyTargets = targets.filter((t) => t.provider === "antigravity");
  const codexTargets = targets.filter((t) => t.provider === "codex");
  const claudeTargets = targets.filter(
    (t) => t.provider === "claude-code" && t.connectionId === "claude-code",
  );
  const [agy, codex] = await Promise.allSettled([
    agyTargets.length ? readAgy(env, signal) : undefined,
    codexTargets.length ? readCodex(env, signal) : undefined,
  ]);
  signal.throwIfAborted();
  const claude = claudeTargets.length ? await claudeQuotas(env) : undefined;
  signal.throwIfAborted();
  const out: Record<string, number> = {};
  const put = (t: Target, p: number | undefined) => {
    if (p !== undefined) out[t.connectionId + "/" + t.modelId] = p;
  };
  for (const t of claudeTargets) put(t, claude?.(t.modelId));
  if (agy.status === "fulfilled" && agy.value)
    for (const t of agyTargets) put(t, agyPercent(agy.value, t.modelId));
  if (codex.status === "fulfilled" && codex.value)
    for (const t of codexTargets) put(t, codexPercent(codex.value, t.modelId));
  return out;
}
