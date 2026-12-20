import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { join } from "node:path";

const record = (v: unknown): v is Record<string, unknown> =>
  typeof v === "object" && v !== null && !Array.isArray(v);

type Reading = { percent: number; expires: number; rejected: boolean };
let latest: { account: string; scopes: Map<string, Reading> } | undefined;

export async function claudeAccount(env: NodeJS.ProcessEnv) {
  const home = process.platform === "win32" ? env.USERPROFILE : env.HOME;
  if (
    !home ||
    Object.keys(env).some((name) =>
      /^(ANTHROPIC_|CLAUDE_CONFIG_DIR$|CLAUDE_CODE_OAUTH_TOKEN)/i.test(name),
    )
  )
    return;
  try {
    const config: unknown = JSON.parse(await readFile(join(home, ".claude.json"), "utf8"));
    if (!record(config) || !record(config.oauthAccount)) return;
    const { accountUuid, organizationUuid } = config.oauthAccount;
    if (typeof accountUuid !== "string" || !accountUuid.trim()) return;
    return createHash("sha256")
      .update(JSON.stringify([home, accountUuid, organizationUuid]))
      .digest("hex");
  } catch {
    return;
  }
}

function quotaScope(type: unknown, model: string) {
  switch (type) {
    case "five_hour":
    case "seven_day":
      return type;
    case "monthly_spend":
      return "monthly_spend:" + model;
    case "seven_day_opus":
    case "seven_day_sonnet":
    case "seven_day_haiku":
      return type.slice("seven_day_".length);
    default:
      return "model:" + model;
  }
}

function expireQuotas(scopes: Map<string, Reading>, now: number) {
  for (const [scope, reading] of scopes) {
    if (reading.expires > now) continue;
    if (scope === "five_hour" || scope === "seven_day") {
      scopes.delete("five_hour");
      scopes.delete("seven_day");
    } else scopes.delete(scope);
  }
}

export function observeClaudeQuota(account: string, info: unknown, now: number, model: string) {
  if (!record(info)) return;
  const windows = record(info.unifiedWindows) ? info.unifiedWindows : {};
  const updates = new Map<string, Reading>();
  const observe = (type: unknown, window: unknown) => {
    if (!record(window)) return;
    const { utilization, resetsAt, status } = window;
    let percent: number;
    if (status === "rejected") percent = 0;
    else if (typeof utilization === "number" && utilization >= 0 && utilization <= 1)
      percent = 100 - utilization * 100;
    else return;
    let expires = now + 5 * 60_000;
    if (resetsAt != null) {
      if (typeof resetsAt !== "number" || !Number.isSafeInteger(resetsAt)) return;
      expires = Math.min(expires, resetsAt * 1000);
    }
    const scope = quotaScope(type, model);
    const previous = updates.get(scope);
    updates.set(scope, {
      rejected: status === "rejected" || previous?.rejected === true,
      percent: Math.min(previous?.percent ?? 100, percent),
      expires: Math.min(previous?.expires ?? expires, expires),
    });
  };
  observe(info.rateLimitType, info);
  for (const [type, window] of Object.entries(windows)) observe(type, window);
  if (!updates.size) return;
  if (latest?.account !== account) latest = { account, scopes: new Map() };
  expireQuotas(latest.scopes, now);
  for (const [scope, reading] of updates) latest.scopes.set(scope, reading);
}

export async function claudeQuotas(env: NodeJS.ProcessEnv) {
  if (!latest) return;
  const account = await claudeAccount(env);
  if (latest.account !== account) return;
  const { scopes } = latest;
  expireQuotas(scopes, Date.now());
  return (model: string) => {
    const family = /^(?:claude-)?(opus|sonnet|haiku)(?:-|\[|$)/i.exec(model)?.[1]?.toLowerCase();
    const spend = scopes.get("monthly_spend:" + model);
    const hasPlan = scopes.has("five_hour") || scopes.has("seven_day");
    let percent = hasPlan && !spend?.rejected ? undefined : spend?.percent;
    for (const scope of ["five_hour", "seven_day", family, "model:" + model]) {
      const reading = scope && scopes.get(scope);
      if (reading) percent = Math.min(percent ?? 100, reading.percent);
    }
    return percent;
  };
}
