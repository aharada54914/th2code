import { describe, test } from "node:test";
import assert from "node:assert/strict";
import { autoRoute, failureRates, tierOf } from "../host/triage.ts";
import { command } from "../host/engine.ts";
import { modelTiers, type Member, type Role, type Target } from "../contract.ts";

type Evaluate = NonNullable<Parameters<typeof autoRoute>[0]["evaluate"]>;
type Input = Parameters<Evaluate>[1];

const KEY = "test-key";
const TASK = "ログイン画面の不具合を直してテストを追加する";
const t = (
  provider: Target["provider"],
  modelId: string,
  connectionId: string = provider,
): Target => ({ provider, connectionId, modelId });
const luna = t("codex", "gpt-6-luna");
const astra = t("codex", "gpt-6.3-astra");
const sonnet = t("claude-code", "sonnet");
const opus = t("claude-code", "opus");
const carbon = t("gemini-api", "gemini-4-carbon");
const hydrogen = t("gemini-api", "gemini-4-hydrogen");
const outside = t("codex", "gpt-outside");

const member = (role: Role, paths = ["src/secret-name.js"]): Member => ({
  role,
  target: { ...outside },
  paths,
  seconds: 120,
});
const team = () => [
  member("lead", ["src/secret-name.js", "test/secret-name.test.js"]),
  member("implement"),
  member("test", ["test/secret-name.test.js"]),
];
const ALL = (_t: Target) => ["low", "medium", "high"];

function scripted(values: number[]) {
  const calls: Input[] = [];
  const evaluate: Evaluate = async (key, input, signal) => {
    assert.equal(key, KEY);
    signal.throwIfAborted();
    calls.push(input);
    const v = values.shift();
    if (v === undefined) throw Error("想定外の判定呼び出し");
    return v;
  };
  return { calls, evaluate };
}
const quotas =
  (record: Record<string, number> = {}) =>
  async () =>
    record;

function route(
  values: number[],
  {
    pool = [luna, sonnet, opus],
    members = team(),
    record = {} as Record<string, number>,
    media = false,
    supported = ALL as (t: Target) => readonly string[],
    failures = new Map(),
    signal = new AbortController().signal,
  } = {},
) {
  const s = scripted(values);
  return {
    calls: s.calls,
    result: autoRoute({
      key: KEY,
      task: TASK,
      team: members,
      pool,
      media,
      signal,
      quotas: quotas(record),
      failures,
      evaluate: s.evaluate,
      supported,
    }),
  };
}

describe("tier", () => {
  test("閾値は 0.3 と 0.7", () => {
    assert.equal(tierOf(0), "low");
    assert.equal(tierOf(0.2999), "low");
    assert.equal(tierOf(0.3), "medium");
    assert.equal(tierOf(0.6999), "medium");
    assert.equal(tierOf(0.7), "high");
    assert.equal(tierOf(1), "high");
  });
  test("モデル系統の適合階層", () => {
    assert.deepEqual(modelTiers("gpt-6-luna"), ["low"]);
    assert.deepEqual(modelTiers("gemini-4-hydrogen"), ["low"]);
    assert.deepEqual(modelTiers("sonnet"), ["medium"]);
    assert.deepEqual(modelTiers("gpt-6.3-astra"), ["medium", "high"]);
    assert.deepEqual(modelTiers("claude-opus-5-5"), ["high"]);
    assert.deepEqual(modelTiers("gemini-4-carbon"), ["high"]);
    assert.deepEqual(modelTiers("lunatic"), []);
    assert.deepEqual(modelTiers("constructor"), []);
  });
});

describe("autoRoute", () => {
  test("親と各子を役割ごとに判定し、階層に合う候補へ割り当てる", async () => {
    const { calls, result } = route([0.85, 0.5, 0.1]);
    const out = await result;
    assert.deepEqual(
      out.team.map((m) => m.target),
      [
        { ...opus, effort: "high" },
        { ...sonnet, effort: "medium" },
        { ...luna, effort: "low" },
      ],
    );
    assert.equal(calls.length, 3);
    for (const c of calls) {
      assert.equal(c.mode, "route");
      assert.equal(c.data, undefined);
      assert.equal(c.mime, undefined);
      assert.ok(c.task.includes(TASK));
      assert.ok(!c.task.includes("secret-name"), "ファイル名を送らない");
    }
    assert.match(calls[0].task, /lead coordinator/);
    assert.match(calls[1].task, /implementer/);
    assert.match(calls[2].task, /test author/);
    assert.deepEqual(
      out.report.assignments.map((a) => [a.agent, a.role, a.tier]),
      [
        [0, "lead", "high"],
        [1, "implement", "medium"],
        [2, "test", "low"],
      ],
    );
    assert.match(out.summary, /#0親 0\.85→高 claude-code \/ opus \/ high/);
  });

  test("役割・パス・制限時間を保持し、入力の配役を書き換えない", async () => {
    const members = team();
    const before = structuredClone(members);
    const out = await route([0.9, 0.9, 0.9], { members }).result;
    assert.deepEqual(members, before);
    out.team.forEach((m, i) => {
      assert.equal(m.role, before[i].role);
      assert.deepEqual(m.paths, before[i].paths);
      assert.equal(m.seconds, before[i].seconds);
    });
  });

  test("許可した候補の外へは振り分けない", async () => {
    for (const scores of [
      [0, 0, 0],
      [0.5, 0.5, 0.5],
      [1, 1, 1],
    ]) {
      const pool = [hydrogen];
      const out = await route(scores, { pool }).result;
      for (const m of out.team)
        assert.deepEqual({ ...m.target, effort: undefined }, { ...hydrogen, effort: undefined });
      assert.match(out.report.assignments[0].reason, /近い階層|階層適合/);
    }
    const unknown = await route([1], {
      pool: [t("codex", "gpt-mystery")],
      members: [member("lead")],
    }).result;
    assert.equal(unknown.team[0].target.modelId, "gpt-mystery");
    assert.match(unknown.report.assignments[0].reason, /階層不明/);
  });

  test("単独の親は直接回答として判定する", async () => {
    const { calls, result } = route([0.2], { members: [member("lead")] });
    await result;
    assert.match(calls[0].task, /answers the user directly/);
  });

  test("残量 0% は除外し、全滅なら判定前に中止する", async () => {
    const out = await route([0.9, 0.9, 0.9], {
      pool: [opus, astra],
      record: { "claude-code/opus": 0 },
    }).result;
    assert.ok(out.team.every((m) => m.target.modelId === astra.modelId));
    assert.deepEqual(out.report.pool[0], {
      connectionId: "claude-code",
      modelId: "opus",
      quota: 0,
    });
    const { calls, result } = route([0.9], {
      pool: [opus],
      record: { "claude-code/opus": 0 },
    });
    await assert.rejects(
      result,
      /すべての候補で利用枠の残りが10%未満のため、担当を自動選択できません/,
    );
    assert.equal(calls.length, 0);
  });

  test("親子とも残量 10% 未満を除外し、不明候補は残す", async () => {
    for (const quota of [5, 9.9]) {
      const record = { "claude-code/opus": quota };
      const out = await route([1, 1, 1], { pool: [opus, luna], record }).result;
      assert.ok(out.team.every((m) => m.target.modelId === luna.modelId));
      assert.equal(out.report.pool[0].quota, quota);
      const { calls, result } = route([], { pool: [opus], record });
      await assert.rejects(
        result,
        /すべての候補で利用枠の残りが10%未満のため、担当を自動選択できません/,
      );
      assert.equal(calls.length, 0);
    }
  });

  test("親子とも残量に応じてモデルと effort を選び、元の判定を保持する", async () => {
    for (const [quota, expected, effort] of [
      [10, luna, "low"],
      [19.9, luna, "low"],
      [20, sonnet, "medium"],
      [49.9, sonnet, "medium"],
      [50, opus, "high"],
    ] as const) {
      const out = await route([0.9, 0.9, 0.1], {
        record: {
          "codex/gpt-6-luna": quota,
          "claude-code/sonnet": quota,
          "claude-code/opus": quota,
        },
      }).result;
      for (const i of [0, 1]) {
        assert.deepEqual(out.team[i].target, { ...expected, effort });
        const a = out.report.assignments[i];
        assert.deepEqual([a.score, a.tier, a.effort], [0.9, "high", effort]);
        if (quota < 50) assert.doesNotMatch(a.reason, /階層適合/);
        else assert.match(a.reason, /階層適合/);
      }
      assert.deepEqual(out.team[2].target, { ...luna, effort: "low" });
    }
  });

  test("残量上限内の代替を優先し、既知候補が上限を超えても effort は制限する", async () => {
    const out = await route([0.9, 0.9, 0.9], {
      pool: [opus, sonnet],
      record: { "claude-code/opus": 19.5, "claude-code/sonnet": 80 },
    }).result;
    assert.ok(out.team.every((m) => m.target.modelId === "sonnet"));
    const lower = await route([1, 1, 1], {
      pool: [opus, luna],
      record: { "claude-code/opus": 49, "codex/gpt-6-luna": 20 },
    }).result;
    assert.ok(lower.team.every((m) => m.target.modelId === luna.modelId));
    for (const [quota, effort] of [
      [10, "low"],
      [20, "medium"],
    ] as const) {
      const known = await route([1, 1, 1], {
        pool: [sonnet, opus],
        record: { "claude-code/opus": quota },
      }).result;
      for (const m of known.team) assert.deepEqual(m.target, { ...opus, effort });
      for (const a of known.report.assignments) {
        assert.ok(a.reason.includes("利用枠の残り " + quota + "%"));
        assert.doesNotMatch(a.reason, /階層適合/);
      }
    }
  });

  test("全候補が残量不明なら同じ残量のときと同じ配役になる", async () => {
    const known = await route([0.9, 0.1, 0.5], {
      record: { "codex/gpt-6-luna": 60, "claude-code/sonnet": 60, "claude-code/opus": 60 },
    }).result;
    const unknown = await route([0.9, 0.1, 0.5]).result;
    assert.deepEqual(
      unknown.team.map((m) => m.target),
      known.team.map((m) => m.target),
    );
    assert.equal(unknown.report.assignments[0].quota, undefined);
    assert.match(unknown.report.assignments[0].reason, /利用枠の残りは不明/);
  });

  test("残量の取得には許可候補の複製だけを渡し、不正値と失敗は中止する", async () => {
    let seen: Target[] = [];
    const pool = [luna, opus];
    await autoRoute({
      key: KEY,
      task: TASK,
      team: [member("lead")],
      pool,
      media: false,
      signal: new AbortController().signal,
      quotas: async (targets) => {
        seen = targets;
        targets[0].modelId = "mutated";
        return {};
      },
      evaluate: async () => 0.1,
    });
    assert.equal(pool[0].modelId, "gpt-6-luna");
    assert.deepEqual(
      seen.map((x) => x.connectionId),
      ["codex", "claude-code"],
    );
    for (const bad of [-1, 101, Number.NaN, "50"]) {
      const { calls, result } = route([0.5], {
        record: { "codex/gpt-6-luna": bad as number },
      });
      await assert.rejects(result, /利用枠の残りを示す値が不正です/);
      assert.equal(calls.length, 0);
    }
    await assert.rejects(
      autoRoute({
        key: KEY,
        task: TASK,
        team: [member("lead")],
        pool,
        media: false,
        signal: new AbortController().signal,
        quotas: async () => {
          throw Error("quota down");
        },
        evaluate: async () => 0.5,
      }),
      /quota down/,
    );
  });

  test("effort は公式に提示された値のみ、medium は各対応プロバイダーの第1接続だけ", async () => {
    const none = await route([0.9, 0.5, 0.1], { supported: () => [] }).result;
    assert.ok(none.team.every((m) => m.target.effort === undefined));
    assert.match(none.report.assignments[0].reason, /high 非対応のため公式既定/);
    const medium = await route([0.5, 0.5], {
      pool: [astra, sonnet],
      members: [member("lead"), member("review")],
    }).result;
    assert.deepEqual(medium.team[0].target, { ...astra, effort: "medium" });
    for (const target of [sonnet, t("antigravity", "antigravity-sonnet")]) {
      const members = [member("lead")];
      const primary = await route([0.5], { pool: [target], members }).result;
      assert.deepEqual(primary.team[0].target, { ...target, effort: "medium" });
      const secondary = { ...target, connectionId: target.provider + "-secondary" };
      const other = await route([0.5], { pool: [secondary], members }).result;
      assert.deepEqual(other.team[0].target, secondary);
    }
    const gemini = await route([0.9], {
      pool: [carbon],
      members: [member("lead")],
    }).result;
    assert.equal(gemini.team[0].target.effort, undefined);
  });

  test("直近の失敗率が高い候補を後回しにする", async () => {
    const rows = [
      ...Array.from({ length: 4 }, () => ({
        members: JSON.stringify([{ target: opus }]),
        agent: 0,
        status: "failed",
      })),
      { members: JSON.stringify([{ target: opus }]), agent: 0, status: "succeeded" },
      { members: "{broken", agent: 0, status: "failed" },
      { members: JSON.stringify([{ target: astra }]), agent: 0, status: "cancelled" },
    ];
    const failures = failureRates(rows);
    assert.deepEqual(failures.get("claude-code/opus"), { failed: 4, total: 5 });
    assert.equal(failures.has("codex/gpt-6.3-astra"), false);
    const out = await route([0.9], {
      pool: [opus, astra],
      members: [member("lead")],
      failures,
    }).result;
    assert.equal(out.team[0].target.modelId, astra.modelId);
    const sparse = failureRates(rows.slice(0, 2));
    const kept = await route([0.9], {
      pool: [opus, sonnet],
      members: [member("lead")],
      failures: sparse,
    }).result;
    assert.equal(kept.team[0].target.modelId, "opus", "3件未満は考慮しない");
    assert.equal(failureRates(rows, 2).get("claude-code/opus")?.total, 2);
  });

  test("添付時の親は Gemini 第1接続の候補から選び、子は制限しない", async () => {
    const secondary = t("gemini-api", "gemini-4-carbon", "gemini-secondary");
    const out = await route([0.9, 0.9], {
      pool: [opus, secondary, hydrogen],
      members: [member("lead"), member("review")],
      media: true,
    }).result;
    assert.deepEqual(out.team[0].target, hydrogen);
    assert.equal(out.team[1].target.modelId, "opus");
    await assert.rejects(
      route([0.9], { pool: [opus, secondary], members: [member("lead")], media: true }).result,
      /Gemini 第1接続/,
    );
  });

  test("不正な判定値・キー未設定・重複候補は中止する", async () => {
    for (const bad of [Number.NaN, -0.1, 1.1])
      await assert.rejects(route([bad]).result, /判定値が不正です/);
    await assert.rejects(
      autoRoute({
        key: " ",
        task: TASK,
        team: [member("lead")],
        pool: [luna],
        media: false,
        signal: new AbortController().signal,
        quotas: quotas(),
      }),
      /GEMINI_API_KEY/,
    );
    await assert.rejects(route([0.1], { pool: [luna, { ...luna }] }).result, /候補を確認/);
    await assert.rejects(route([0.1], { pool: [] }).result, /候補を確認/);
  });

  test("停止すると判定途中でも残量取得中でも結果を返さない", async () => {
    const ac = new AbortController();
    let n = 0;
    const evaluate: Evaluate = async (_k, _i, signal) => {
      if (++n === 2) ac.abort(Error("停止"));
      signal.throwIfAborted();
      return 0.5;
    };
    await assert.rejects(
      autoRoute({
        key: KEY,
        task: TASK,
        team: team(),
        pool: [luna],
        media: false,
        signal: ac.signal,
        quotas: quotas(),
        evaluate,
      }),
      /停止/,
    );
    const hang = new AbortController();
    const pending = autoRoute({
      key: KEY,
      task: TASK,
      team: team(),
      pool: [luna],
      media: false,
      signal: hang.signal,
      quotas: () => new Promise(() => {}),
      evaluate: async () => assert.fail("判定してはならない"),
    });
    hang.abort(Error("停止"));
    await assert.rejects(pending, /停止/);
    const before = new AbortController();
    before.abort(Error("停止"));
    await assert.rejects(route([0.5], { signal: before.signal }).result, /停止/);
  });
});

describe("command.parse: decision.auto", () => {
  const base = {
    type: "start",
    members: [
      {
        role: "lead",
        target: { provider: "codex", connectionId: "codex", modelId: "m" },
        paths: [],
        seconds: 60,
      },
    ],
    task: "x",
  };
  const decision = { documents: [], media: false };
  const start = (auto: unknown) => ({ ...base, decision: { ...decision, auto } });
  test("start は auto を保持し、入力を書き換えない", () => {
    const raw = start([luna, carbon]);
    const before = structuredClone(raw);
    assert.deepEqual(command.parse(raw), before);
    assert.deepEqual(raw, before);
    assert.throws(() => command.parse({ ...raw, extra: true }));
    assert.throws(() => command.parse({ ...base, decision: { ...raw.decision, extra: 1 } }));
    assert.throws(() => command.parse({ ...base, decision: { ...raw.decision, light: luna } }));
  });
  test("auto なしの start と通常の follow は通し、follow の decision は拒否する", () => {
    const plain = { ...base, decision };
    assert.deepEqual(command.parse(plain), plain);
    const follow = { type: "follow", sessionId: "s", agent: 0, text: "x" };
    assert.deepEqual(command.parse(follow), follow);
    assert.throws(() => command.parse({ ...follow, decision: start([luna]).decision }));
    for (const v of [{ type: "follow", decision: { auto: [] } }, null, "x", [1]])
      assert.throws(() => command.parse(v));
  });
  test("候補16件、モデルID 180文字まで受け付ける", () => {
    const raw = start(
      Array.from({ length: 16 }, (_, i) => ({
        ...luna,
        modelId: String(i).padStart(180, "a"),
      })),
    );
    assert.deepEqual(command.parse(raw), raw);
  });
  test("候補の形式を厳格に検証する", () => {
    const bad: unknown[] = [
      [],
      "x",
      null,
      [{ ...luna, effort: "high" }],
      [{ ...luna, extra: 1 }],
      [{ ...luna, provider: "other" }],
      [{ ...luna, modelId: "" }],
      [{ ...luna, modelId: "a".repeat(181) }],
      [luna, { ...luna }],
      Array.from({ length: 17 }, (_, i) => ({ ...luna, modelId: "m" + i })),
    ];
    for (const auto of bad) assert.throws(() => command.parse(start(auto)));
  });
});
