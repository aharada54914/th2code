import * as NodeAssert from "node:assert/strict";
import * as NodeTest from "node:test";
import * as NodeChildProcess from "node:child_process";
import * as NodeFSP from "node:fs/promises";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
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

NodeTest.test("windows: picks tightest window and requires a recognized AGY period", () => {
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
  NodeAssert.equal(agyPercent(groups, "claude-sonnet-4-5"), 5);
  NodeAssert.equal(agyPercent(groups, "gemini-2.5-pro"), 25);
  NodeAssert.equal(agyPercent(groups, "broken-1"), undefined);
  NodeAssert.equal(agyPercent(groups, "daily-1"), undefined);

  NodeAssert.equal(
    codexPercent({ rateLimits: { primary: used(20), secondary: used(65) } }, "gpt-5"),
    35,
  );
  NodeAssert.equal(
    codexPercent({ rateLimits: { primary: used(85), secondary: null } }, "gpt-5"),
    15,
  );
  NodeAssert.equal(
    codexPercent({ rateLimits: { primary: null, secondary: used(-10) } }, "gpt-5"),
    100,
  );
  NodeAssert.equal(
    codexPercent({ rateLimits: { primary: used(20), secondary: used("bad") } }, "gpt-5"),
    undefined,
  );
});

NodeTest.test("AGY: extra periods can only lower a known allowance, in any order", () => {
  const percent = (...buckets: unknown[]) =>
    agyPercent(parseAgyUsage(agyJson([group("Gemini Models", buckets)])), "gemini-pro");
  for (const period of ["weekly", "5h"]) {
    NodeAssert.equal(percent(bucket("daily", 0.95), bucket(period, 0.4)), 40);
    NodeAssert.equal(percent(bucket("daily", 0.1), bucket(period, 0.4)), 10);
    NodeAssert.equal(percent(bucket(period, 0.4), bucket("daily", 0.099)), 9.9);
    NodeAssert.equal(percent(bucket(period, 0.4), bucket("daily", 0.1), bucket("1h", 0)), 0);
    NodeAssert.equal(percent(bucket(period, 0), bucket("1h", 1)), 0);
  }
  NodeAssert.equal(percent(bucket("daily", 0), bucket("monthly", 0.9)), undefined);
});

NodeTest.test("AGY: malformed periods cannot make a below-reserve model eligible again", () => {
  const percent = (...buckets: unknown[]) =>
    agyPercent(parseAgyUsage(agyJson([group("Gemini Models", buckets)])), "gemini-pro");
  for (const bad of [null, bucket("", 0), bucket("weekly", -1), bucket("daily", "bad")]) {
    NodeAssert.equal(percent(bucket("5h", 0), bad), 0);
    NodeAssert.equal(percent(bad, bucket("weekly", 0.099)), 9.9);
    NodeAssert.equal(percent(bucket("5h", 0.8), bad, bucket("daily", 0.05)), 5);
    NodeAssert.equal(percent(bucket("5h", 0.1), bad), undefined);
    NodeAssert.equal(percent(bad, bucket("daily", 0)), undefined);
  }
});

NodeTest.test(
  "AGY: invalid or unsupported groups cannot inherit a different group's allowance",
  () => {
    for (const buckets of [
      [bucket("daily", 0.1)],
      [bucket("5h", 0.4), null],
      [bucket("weekly", 0.4), bucket("", 0.1)],
      [bucket("weekly", 0.4), { remaining_fraction: 0.1 }],
      ...[-0.1, 1.01, null, "0.1", undefined].map((v) => [bucket("5h", 0.4), bucket("daily", v)]),
    ]) {
      const groups = parseAgyUsage(
        agyJson([
          group("Special Models", buckets, "Gemini Pro"),
          group("Gemini Models", [bucket("5h", 1)], "Gemini Flash"),
        ]),
      );
      NodeAssert.equal(agyPercent(groups, "gemini-pro"), undefined);
      NodeAssert.equal(agyPercent(groups, "gemini-flash"), 100);
    }
  },
);

NodeTest.test("win-quota: offline boundary checks never report an E2E pass", () => {
  const run = NodeChildProcess.spawnSync(
    process.execPath,
    ["--import", "tsx", "scripts/win-quota.ts", "--offline"],
    {
      encoding: "utf8",
      timeout: 10000,
      env: { PATH: process.env.PATH },
    },
  );
  NodeAssert.equal(run.status, 0, run.stderr + run.stdout);
  NodeAssert.match(run.stdout, /ok low task, Luna only at 9\.9% rejected/);
  NodeAssert.match(run.stdout, /ok low task, Luna only at 10% accepted/);
  NodeAssert.doesNotMatch(run.stdout, /RESULT PASS/);
  NodeAssert.equal(run.stdout.trim().split("\n").at(-1), "RESULT OFFLINE PASS (boundary only)");
});

NodeTest.test(
  "ambiguous: duplicate members, shared families, or duplicate slugs return undefined",
  () => {
    const groups = parseAgyUsage(
      agyJson([
        group("Gemini Pro Models", [bucket("5h", 0.7)], "Shared Model, Gemini 2.5 Pro"),
        group("Gemini Flash Models", [bucket("5h", 0.9)], "Shared Model, Gemini 2.5 Flash"),
      ]),
    );
    NodeAssert.equal(agyPercent(groups, "shared-model"), undefined);
    NodeAssert.equal(agyPercent(groups, "gemini-3-exp"), undefined);
    NodeAssert.equal(agyPercent(groups, "gemini-2.5-pro"), 70);

    const codex = {
      rateLimits: { primary: used(10) },
      rateLimitsByLimitId: {
        a: { normalModelSlug: "gpt-5", primary: used(20) },
        b: { normalModelSlug: "gpt-5", primary: used(50) },
      },
    };
    NodeAssert.equal(codexPercent(codex, "gpt-5"), undefined);
  },
);

NodeTest.test("zero: preserves 0% remaining quota", () => {
  const groups = parseAgyUsage(
    agyJson([group("Claude Models", [bucket("5h", 0), bucket("weekly", 0.6)], "Claude Opus 4.5")]),
  );
  NodeAssert.equal(agyPercent(groups, "claude-opus-4-5"), 0);

  NodeAssert.equal(
    codexPercent({ rateLimits: { primary: used(40), secondary: used(100) } }, "gpt-5"),
    0,
  );
  NodeAssert.equal(codexPercent({ rateLimits: { primary: used(120) } }, "gpt-5"), 0);
});

NodeTest.test(
  "fallback: prefers exact model match before family word or default rateLimits",
  () => {
    const groups = parseAgyUsage(
      agyJson([
        group("Gemini and Imagen Models", [bucket("weekly", 0.8)], "Gemini 2.5 Pro"),
        group("Flash Tier", [bucket("5h", 0.3)], "Gemini 2.5 Flash"),
      ]),
    );
    NodeAssert.equal(agyPercent(groups, "gemini-2.5-flash"), 30);
    NodeAssert.equal(agyPercent(groups, "gemini-3.0-ultra"), 80);
    NodeAssert.equal(agyPercent(groups, "imagen-4"), 80);

    const codex = {
      rateLimits: { primary: used(40), secondary: used(10) },
      rateLimitsByLimitId: {
        spark: { normalModelSlug: "gpt-5.3-codex-spark", primary: used(75) },
      },
    };
    NodeAssert.equal(codexPercent(codex, "gpt-5.3-codex-spark"), 25);
    NodeAssert.equal(codexPercent(codex, "gpt-5.4"), 60);
  },
);

NodeTest.test(
  "unknown: unmatched models, malformed payloads, and unsupported providers stay absent",
  async () => {
    const groups = parseAgyUsage(
      agyJson([
        group("Claude and Gemini Model", [bucket("5h", 0.5)]),
        group("Neg", [bucket("5h", -0.1)], "neg-1"),
      ]),
    );
    NodeAssert.equal(agyPercent(groups, "gpt-5"), undefined);
    NodeAssert.equal(agyPercent(groups, "model-x"), undefined);
    NodeAssert.equal(agyPercent(groups, "and-x"), undefined);
    NodeAssert.equal(agyPercent(groups, "---"), undefined);
    NodeAssert.equal(agyPercent(groups, "neg-1"), undefined);

    NodeAssert.throws(() => parseAgyUsage("{bad"));
    NodeAssert.throws(() =>
      parseAgyUsage(
        JSON.stringify({ status: "ERROR", command: { name: "usage", data: { groups: [] } } }),
      ),
    );
    NodeAssert.throws(() =>
      parseAgyUsage(
        JSON.stringify({ status: "SUCCESS", command: { name: "other", data: { groups: [] } } }),
      ),
    );

    NodeAssert.equal(codexPercent({}, "gpt-5"), undefined);
    NodeAssert.equal(
      codexPercent({ rateLimits: { primary: null, secondary: null } }, "gpt-5"),
      undefined,
    );
    NodeAssert.equal(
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
    NodeAssert.deepEqual(out, {});
  },
);

NodeTest.test(
  "abort: readQuotas rejects with abort reason before or during execution",
  async () => {
    const reason = new Error("quota aborted");
    const pre = new AbortController();
    pre.abort(reason);
    await NodeAssert.rejects(
      () =>
        readQuotas(
          [target("a1", "antigravity", "gemini-2.5-pro"), target("x1", "codex", "gpt-5")],
          pre.signal,
        ),
      (err: unknown) => err === reason,
    );
    await NodeAssert.rejects(
      () => readQuotas([target("x1", "codex", "gpt-5")], AbortSignal.abort()),
      {
        name: "AbortError",
      },
    );

    const mid = new AbortController();
    const pending = readQuotas([target("c1", "claude", "claude-sonnet-4-5")], mid.signal);
    mid.abort(reason);
    await NodeAssert.rejects(pending, (err: unknown) => err === reason);
  },
);

NodeTest.test("Codex enterprise uses reported percentages or explicit denial only", () => {
  const percent = (fields: object) =>
    codexPercent({ rateLimits: { planType: "enterprise", ...fields } }, "gpt-5");
  NodeAssert.equal(percent({ credits: null }), undefined);
  NodeAssert.equal(percent({ credits: { hasCredits: false, balance: null } }), undefined);
  NodeAssert.equal(percent({ primary: used(23) }), 77);
  NodeAssert.equal(
    percent({ individualLimit: { limit: "unlimited", remainingPercent: 100 } }),
    undefined,
  );
  NodeAssert.equal(
    percent({ individualLimit: { limit: "10.00", remainingPercent: 42 }, primary: used(30) }),
    42,
  );
  NodeAssert.equal(percent({ spendControlReached: true }), 0);
  NodeAssert.equal(percent({ rateLimitReachedType: "workspace_member_credits_depleted" }), 0);
  NodeAssert.equal(
    codexPercent({ ordinaryUsageAllowed: false, rateLimits: { primary: used(10) } }, "gpt-5"),
    0,
  );
});

NodeTest.test(
  "Codex account controls constrain model buckets without inheriting default usage",
  () => {
    const percent = (fields: object) =>
      codexPercent(
        {
          rateLimits: { primary: used(99), ...fields },
          rateLimitsByLimitId: { spark: { normalModelSlug: "spark", primary: used(5) } },
        },
        "spark",
      );
    NodeAssert.equal(percent({ spendControlReached: true }), 0);
    NodeAssert.equal(percent({ rateLimitReachedType: "workspace_owner_usage_limit_reached" }), 0);
    NodeAssert.equal(
      percent({ normalModelSlug: null, individualLimit: { limit: "20", remainingPercent: 8 } }),
      8,
    );
    NodeAssert.equal(percent({ normalModelSlug: "other", spendControlReached: true }), 95);
    NodeAssert.equal(percent({ individualLimit: { limit: "20", remainingPercent: 98 } }), 95);
    NodeAssert.equal(
      codexPercent(
        { rateLimits: { normalModelSlug: "other", spendControlReached: true } },
        "spark",
      ),
      undefined,
    );
  },
);

NodeTest.test(
  "Codex reserves the tightest allowance and honors denial even with duplicate slugs",
  () => {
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
    NodeAssert.equal(percent(91, 100), 9);
    NodeAssert.equal(percent(90, 100), 10);
    NodeAssert.equal(percent(100, 100), 0);
    NodeAssert.equal(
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
  },
);

NodeTest.test(
  "Claude monthly spend only constrains usage without a plan or on explicit rejection",
  async (t) => {
    const home = await NodeFSP.mkdtemp(NodePath.join(NodeOS.tmpdir(), "quota-"));
    t.after(() => NodeFSP.rm(home, { recursive: true, force: true }));
    const env = { HOME: home, USERPROFILE: home };
    await NodeFSP.writeFile(
      NodePath.join(home, ".claude.json"),
      JSON.stringify({ oauthAccount: { accountUuid: "test" } }),
    );
    const account = await claudeAccount(env);
    NodeAssert.ok(account);
    const now = 1_800_000_000_000;
    t.mock.timers.enable({ apis: ["Date"], now });
    const observe = (info: object) => observeClaudeQuota(account, info, now, "sonnet");
    const remaining = async () => (await claudeQuotas(env))?.("sonnet");
    observe({ rateLimitType: "monthly_spend", utilization: 1 });
    NodeAssert.equal(await remaining(), 0);
    observe({ rateLimitType: "five_hour", utilization: 0.18 });
    NodeAssert.equal(await remaining(), 82);
    observe({
      unifiedWindows: { monthly_spend: { utilization: 1 }, seven_day: { utilization: 0.9 } },
    });
    NodeAssert.equal(await remaining(), 10);
    observe({ rateLimitType: "seven_day", utilization: 0.91 });
    NodeAssert.equal(await remaining(), 9);
    observe({ rateLimitType: "monthly_spend", status: "rejected" });
    NodeAssert.equal(await remaining(), 0);
    observe({ rateLimitType: "monthly_spend", utilization: 0 });
    NodeAssert.equal(await remaining(), 9);
    observe({ rateLimitType: "five_hour", utilization: 1 });
    NodeAssert.equal(await remaining(), 0);
  },
);
