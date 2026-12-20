import assert from "node:assert/strict";
import test from "node:test";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { claudeAccount, claudeQuotas, observeClaudeQuota } from "../adapters/claude-quota.ts";
import { agyPercent, codexPercent, parseAgyUsage, readQuotas } from "../host/quota.ts";

type TargetArg = Parameters<typeof readQuotas>[0][number];
const target = (connectionId: string, provider: string, modelId: string) =>
  ({ connectionId, provider, modelId }) as unknown as TargetArg;

const bucket = (window: string, remaining_fraction: unknown) => ({ window, remaining_fraction });
const group = (name: string, buckets: unknown[], listed?: string) => ({
  name,
  ...(listed === undefined ? {} : { description: `Quota\nModels within this group: ${listed}` }),
  buckets,
});
const agyJson = (groups: unknown) =>
  JSON.stringify({ status: "SUCCESS", command: { name: "usage", data: { groups } } });
const used = (usedPercent: unknown) => ({ usedPercent });

test("windows: picks tightest window and rejects invalid or unsupported windows", () => {
  const groups = parseAgyUsage(
    agyJson([
      group(
        "Claude Models",
        [bucket("5h", 0.75), bucket("weekly", 0.4), bucket("daily", 0.05)],
        "Claude Sonnet 4.5",
      ),
      group("Gemini Models", [bucket("5h", 0.25), bucket("weekly", 0.9)], "Gemini 2.5 Pro"),
      group("Broken", [bucket("5h", 0.5), bucket("weekly", 1.2)], "broken-1"),
      group("Daily Only", [bucket("daily", 0.8)], "daily-1"),
    ]),
  );
  assert.equal(agyPercent(groups, "claude-sonnet-4-5"), 40);
  assert.equal(agyPercent(groups, "gemini-2.5-pro"), 25);
  assert.equal(agyPercent(groups, "broken-1"), undefined);
  assert.equal(agyPercent(groups, "daily-1"), undefined);

  assert.equal(
    codexPercent({ rateLimits: { primary: used(20), secondary: used(65) } }, "gpt-5"),
    35,
  );
  assert.equal(codexPercent({ rateLimits: { primary: used(85), secondary: null } }, "gpt-5"), 15);
  assert.equal(codexPercent({ rateLimits: { primary: null, secondary: used(-10) } }, "gpt-5"), 100);
  assert.equal(
    codexPercent({ rateLimits: { primary: used(20), secondary: used("bad") } }, "gpt-5"),
    undefined,
  );
});

test("ambiguous: duplicate members, shared families, or duplicate slugs return undefined", () => {
  const groups = parseAgyUsage(
    agyJson([
      group("Gemini Pro Models", [bucket("5h", 0.7)], "Shared Model, Gemini 2.5 Pro"),
      group("Gemini Flash Models", [bucket("5h", 0.9)], "Shared Model, Gemini 2.5 Flash"),
    ]),
  );
  assert.equal(agyPercent(groups, "shared-model"), undefined);
  assert.equal(agyPercent(groups, "gemini-3-exp"), undefined);
  assert.equal(agyPercent(groups, "gemini-2.5-pro"), 70);

  const codex = {
    rateLimits: { primary: used(10) },
    rateLimitsByLimitId: {
      a: { normalModelSlug: "gpt-5", primary: used(20) },
      b: { normalModelSlug: "gpt-5", primary: used(50) },
    },
  };
  assert.equal(codexPercent(codex, "gpt-5"), undefined);
});

test("zero: preserves 0% remaining quota", () => {
  const groups = parseAgyUsage(
    agyJson([group("Claude Models", [bucket("5h", 0), bucket("weekly", 0.6)], "Claude Opus 4.5")]),
  );
  assert.equal(agyPercent(groups, "claude-opus-4-5"), 0);

  assert.equal(
    codexPercent({ rateLimits: { primary: used(40), secondary: used(100) } }, "gpt-5"),
    0,
  );
  assert.equal(codexPercent({ rateLimits: { primary: used(120) } }, "gpt-5"), 0);
});

test("fallback: prefers exact model match before family word or default rateLimits", () => {
  const groups = parseAgyUsage(
    agyJson([
      group("Gemini and Imagen Models", [bucket("weekly", 0.8)], "Gemini 2.5 Pro"),
      group("Flash Tier", [bucket("5h", 0.3)], "Gemini 2.5 Flash"),
    ]),
  );
  assert.equal(agyPercent(groups, "gemini-2.5-flash"), 30);
  assert.equal(agyPercent(groups, "gemini-3.0-ultra"), 80);
  assert.equal(agyPercent(groups, "imagen-4"), 80);

  const codex = {
    rateLimits: { primary: used(40), secondary: used(10) },
    rateLimitsByLimitId: {
      spark: { normalModelSlug: "gpt-5.3-codex-spark", primary: used(75) },
    },
  };
  assert.equal(codexPercent(codex, "gpt-5.3-codex-spark"), 25);
  assert.equal(codexPercent(codex, "gpt-5.4"), 60);
});

test("unknown: unmatched models, malformed payloads, and unsupported providers stay absent", async () => {
  const groups = parseAgyUsage(
    agyJson([
      group("Claude and Gemini Model", [bucket("5h", 0.5)]),
      group("Neg", [bucket("5h", -0.1)], "neg-1"),
    ]),
  );
  assert.equal(agyPercent(groups, "gpt-5"), undefined);
  assert.equal(agyPercent(groups, "model-x"), undefined);
  assert.equal(agyPercent(groups, "and-x"), undefined);
  assert.equal(agyPercent(groups, "---"), undefined);
  assert.equal(agyPercent(groups, "neg-1"), undefined);

  assert.throws(() => parseAgyUsage("{bad"));
  assert.throws(() =>
    parseAgyUsage(
      JSON.stringify({ status: "ERROR", command: { name: "usage", data: { groups: [] } } }),
    ),
  );
  assert.throws(() =>
    parseAgyUsage(
      JSON.stringify({ status: "SUCCESS", command: { name: "other", data: { groups: [] } } }),
    ),
  );

  assert.equal(codexPercent({}, "gpt-5"), undefined);
  assert.equal(
    codexPercent({ rateLimits: { primary: null, secondary: null } }, "gpt-5"),
    undefined,
  );
  assert.equal(
    codexPercent(
      {
        rateLimits: { primary: used(10) },
        rateLimitsByLimitId: {
          empty: { normalModelSlug: "gpt-5", primary: null, secondary: null },
        },
      },
      "gpt-5",
    ),
    undefined,
  );

  const out = await readQuotas(
    [
      target("c1", "claude", "claude-sonnet-4-5"),
      target("c2", "claude-code", "claude-opus-4-5"),
      target("c3", "gemini", "gemini-2.5-pro"),
      target("c4", "gemini-api", "gemini-2.5-flash"),
    ],
    new AbortController().signal,
  );
  assert.deepEqual(out, {});
});

test("abort: readQuotas rejects with abort reason before or during execution", async () => {
  const reason = new Error("quota aborted");
  const pre = new AbortController();
  pre.abort(reason);
  await assert.rejects(
    () =>
      readQuotas(
        [target("a1", "antigravity", "gemini-2.5-pro"), target("x1", "codex", "gpt-5")],
        pre.signal,
      ),
    (err: unknown) => err === reason,
  );
  await assert.rejects(() => readQuotas([target("x1", "codex", "gpt-5")], AbortSignal.abort()), {
    name: "AbortError",
  });

  const mid = new AbortController();
  const pending = readQuotas([target("c1", "claude", "claude-sonnet-4-5")], mid.signal);
  mid.abort(reason);
  await assert.rejects(pending, (err: unknown) => err === reason);
});

test("Codex enterprise uses reported percentages or explicit denial only", () => {
  const percent = (fields: object) =>
    codexPercent({ rateLimits: { planType: "enterprise", ...fields } }, "gpt-5");
  assert.equal(percent({ credits: null }), undefined);
  assert.equal(percent({ credits: { hasCredits: false, balance: null } }), undefined);
  assert.equal(percent({ primary: used(23) }), 77);
  assert.equal(
    percent({ individualLimit: { limit: "unlimited", remainingPercent: 100 } }),
    undefined,
  );
  assert.equal(
    percent({ individualLimit: { limit: "10.00", remainingPercent: 42 }, primary: used(30) }),
    42,
  );
  assert.equal(percent({ spendControlReached: true }), 0);
  assert.equal(percent({ rateLimitReachedType: "workspace_member_credits_depleted" }), 0);
  assert.equal(
    codexPercent({ ordinaryUsageAllowed: false, rateLimits: { primary: used(10) } }, "gpt-5"),
    0,
  );
});

test("Codex account controls constrain model buckets without inheriting default usage", () => {
  const percent = (fields: object) =>
    codexPercent(
      {
        rateLimits: { primary: used(99), ...fields },
        rateLimitsByLimitId: { spark: { normalModelSlug: "spark", primary: used(5) } },
      },
      "spark",
    );
  assert.equal(percent({ spendControlReached: true }), 0);
  assert.equal(percent({ rateLimitReachedType: "workspace_owner_usage_limit_reached" }), 0);
  assert.equal(
    percent({ normalModelSlug: null, individualLimit: { limit: "20", remainingPercent: 8 } }),
    8,
  );
  assert.equal(percent({ normalModelSlug: "other", spendControlReached: true }), 95);
  assert.equal(percent({ individualLimit: { limit: "20", remainingPercent: 98 } }), 95);
  assert.equal(
    codexPercent({ rateLimits: { normalModelSlug: "other", spendControlReached: true } }, "spark"),
    undefined,
  );
});

test("Codex reserves the tightest allowance and honors denial even with duplicate slugs", () => {
  const percent = (usedPercent: number, remainingPercent: number) =>
    codexPercent(
      {
        rateLimits: {
          primary: used(usedPercent),
          individualLimit: { limit: "20", remainingPercent },
        },
      },
      "spark",
    );
  assert.equal(percent(91, 100), 9);
  assert.equal(percent(90, 100), 10);
  assert.equal(percent(100, 100), 0);
  assert.equal(
    codexPercent(
      {
        rateLimitsByLimitId: {
          a: { normalModelSlug: "spark", primary: used(10) },
          b: { normalModelSlug: "spark", spendControlReached: true },
        },
      },
      "spark",
    ),
    0,
  );
});

test("Claude monthly spend only constrains usage without a plan or on explicit rejection", async (t) => {
  const home = await mkdtemp(join(tmpdir(), "quota-"));
  t.after(() => rm(home, { recursive: true, force: true }));
  const env = { HOME: home, USERPROFILE: home };
  await writeFile(
    join(home, ".claude.json"),
    JSON.stringify({ oauthAccount: { accountUuid: "test" } }),
  );
  const account = await claudeAccount(env);
  assert.ok(account);
  const observe = (info: object) => observeClaudeQuota(account, info, Date.now(), "sonnet");
  const remaining = async () => (await claudeQuotas(env))?.("sonnet");
  observe({ rateLimitType: "monthly_spend", utilization: 1 });
  assert.equal(await remaining(), 0);
  observe({ rateLimitType: "five_hour", utilization: 0.18 });
  assert.equal(await remaining(), 82);
  observe({
    unifiedWindows: { monthly_spend: { utilization: 1 }, seven_day: { utilization: 0.9 } },
  });
  assert.equal(await remaining(), 10);
  observe({ rateLimitType: "seven_day", utilization: 0.91 });
  assert.equal(await remaining(), 9);
  observe({ rateLimitType: "monthly_spend", status: "rejected" });
  assert.equal(await remaining(), 0);
  observe({ rateLimitType: "monthly_spend", utilization: 0 });
  assert.equal(await remaining(), 9);
  observe({ rateLimitType: "five_hour", utilization: 1 });
  assert.equal(await remaining(), 0);
});
