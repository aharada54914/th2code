import * as NodeOS from "node:os";
import type { Member, Target } from "../contract.ts";
import { hostPlatform } from "../adapters/process-group.ts";
import { score } from "../adapters/decision.ts";
import { autoPool, cleanup, context } from "../host/engine.ts";
import { readQuotas } from "../host/quota.ts";
import { autoRoute } from "../host/triage.ts";

const providers = ["codex", "claude-code", "antigravity"] as const;
const key = process.env.GEMINI_API_KEY?.trim();
delete process.env.GEMINI_API_KEY;
delete process.env.TH2_GEMINI_SECONDARY_KEY;
const options = {
  task: "Rename a local variable in one TypeScript function.",
  media: false,
  signal: AbortSignal.timeout(180_000),
};
const keyOf = (t: { connectionId: string; modelId: string }) => t.connectionId + "/" + t.modelId;
const member = (role: Member["role"], target: Target): Member => ({
  role,
  target,
  paths: [],
  seconds: 60,
});

let failed = false;
function check(label: string, ok: boolean) {
  if (!ok) failed = true;
  console.log(ok ? "ok" : "FAIL", label);
}

async function boundary(quota: number) {
  const luna: Target = { provider: "codex", connectionId: "codex", modelId: "gpt-6-luna" };
  const label =
    "low task, Luna only at " + quota + "%" + (quota === 10 ? " accepted" : " rejected");
  try {
    const { report, team } = await autoRoute({
      ...options,
      key: "local-fixed",
      team: [member("lead", luna)],
      pool: [luna],
      quotas: async () => ({ [keyOf(luna)]: quota }),
      evaluate: async () => 0.1,
    });
    const [a] = report.assignments;
    check(
      label,
      quota === 10 &&
        report.assignments.length === 1 &&
        a.quota === quota &&
        a.tier === "low" &&
        keyOf(a) === keyOf(luna) &&
        keyOf(team[0].target) === keyOf(luna),
    );
  } catch (error) {
    check(
      label,
      quota === 9.9 &&
        error instanceof Error &&
        error.message.includes(
          "すべての候補で利用枠の残りが10%未満のため、担当を自動選択できません",
        ),
    );
  }
}

async function live() {
  const { registry } = await import("../host/providers.ts");
  const efforts = new Map<string, readonly string[]>();
  const groups = await Promise.all(
    providers.map(async (provider) => {
      try {
        const c = context(provider, AbortSignal.any([options.signal, AbortSignal.timeout(30_000)]));
        try {
          c.reportEfforts = (id, levels) => efforts.set(provider + "/" + id, levels);
          const ids = await registry[provider].models(c);
          return ids.map((modelId) => ({ provider, connectionId: provider, modelId }));
        } finally {
          cleanup(c);
        }
      } catch {
        return [];
      }
    }),
  );
  const all = groups.flat();
  if (process.argv.includes("--warm-claude")) {
    const target = all.find((t) => t.provider === "claude-code" && /sonnet/i.test(t.modelId));
    if (!target) {
      check("Claude Sonnet available", false);
    } else {
      try {
        const c = context(
          "claude-code",
          AbortSignal.any([options.signal, AbortSignal.timeout(60_000)]),
        );
        try {
          const id = "quota-warm";
          await registry["claude-code"].run(
            {
              sessionId: id,
              agentId: id,
              parentAgentId: null,
              runId: id,
              attempt: 1,
              target,
              role: "lead",
              task: "Reply only with OK.",
              baseRevision: id,
              workspaceId: id,
              scopeId: id,
              contextManifestId: id,
              budgetId: id,
            },
            c,
          );
        } finally {
          cleanup(c);
        }
        check("Claude warm-up", true);
      } catch {
        check("Claude warm-up", false);
      }
    }
  }
  const quotas = await readQuotas(all, options.signal);
  const requested = new Set(all.map(keyOf));
  check(
    "requested quotas only",
    Object.keys(quotas).every((k) => requested.has(k)),
  );
  const known = (t: Target) => {
    const q = quotas[keyOf(t)];
    return Number.isFinite(q) && q >= 0 && q <= 100;
  };
  for (const [i, targets] of groups.entries()) {
    const values = targets.filter(known).map((t) => quotas[keyOf(t)]);
    const range = values.length
      ? Math.min(...values) + ".." + Math.max(...values) + "%"
      : "unknown";
    check(
      providers[i] + " quota " + range + " (" + values.length + "/" + targets.length + ")",
      targets.length > 0 && values.length === targets.length,
    );
    if (providers[i] === "claude-code" && !values.length)
      console.log("Claude quota may be unavailable at cold start");
  }
  const pool = groups.flatMap((targets) => targets.slice(0, 5));
  const validPool = autoPool.safeParse(pool).success;
  check("host pool", validPool);
  if (!validPool) return;

  async function route(
    label: string,
    routeKey: string,
    roles: Member["role"][],
    evaluate: typeof score,
  ) {
    const { report, team } = await autoRoute({
      ...options,
      key: routeKey,
      team: roles.map((role) => member(role, pool[0])),
      pool,
      quotas: async () => quotas,
      supported: (t) => efforts.get(keyOf(t)) ?? [],
      evaluate,
    });
    check(
      label + " pool",
      report.pool.length === pool.length &&
        pool.every((t) =>
          report.pool.some((p) => keyOf(p) === keyOf(t) && p.quota === quotas[keyOf(t)]),
        ),
    );
    check(
      label + " team",
      report.assignments.length === roles.length && team.length === roles.length,
    );
    for (const [i, a] of report.assignments.entries()) {
      const target = team[i]?.target;
      check(
        label + " " + roles[i],
        a.agent === i &&
          a.role === roles[i] &&
          pool.some((t) => keyOf(t) === keyOf(a)) &&
          a.quota !== undefined &&
          a.quota >= 10 &&
          a.quota === quotas[keyOf(a)] &&
          Number.isFinite(a.score) &&
          a.score >= 0 &&
          a.score <= 1 &&
          !!target &&
          keyOf(target) === keyOf(a) &&
          target.effort === a.effort,
      );
    }
  }
  let i = 0;
  await route(
    "fixed",
    "local-fixed",
    ["lead", "implement", "test"],
    async () => [0.9, 0.5, 0.1][i++],
  );
  if (key && !failed) await route("Decision 2", key, ["lead", "implement"], score);
}

const offline = process.argv.includes("--offline");
const windows11 = hostPlatform === "win32" && Number(NodeOS.release().split(".")[2]) >= 22000;
if (!offline && !windows11 && !process.argv.includes("--any-os")) {
  console.log("BLOCKED Windows 11 required unless --any-os is set");
  process.exit(2);
}
console.log(
  offline ? "offline boundary only" : windows11 ? "Windows 11" : "non-Windows 11 evidence",
);
const blocked = !offline && !key;
if (blocked) console.log("BLOCKED Decision 2 requires GEMINI_API_KEY");
if (!offline) await live().catch(() => check("live verification", false));
await boundary(9.9);
await boundary(10);
const pass = offline ? "RESULT OFFLINE PASS (boundary only)" : "RESULT PASS";
console.log(failed ? "RESULT FAIL" : blocked ? "RESULT BLOCKED" : pass);
process.exit(failed ? 1 : blocked ? 2 : 0);
