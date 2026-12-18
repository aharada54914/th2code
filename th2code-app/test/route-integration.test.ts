import { test } from "node:test";
import assert from "node:assert/strict";
import { Engine, command, providers } from "../host/engine.ts";
import { Store } from "../host/store.ts";
import { autoRoute, triage } from "../host/triage.ts";
import type { Adapter, Job, Member, Provider, Target } from "../contract.ts";

const target = (provider: Provider, modelId: string, connectionId: string = provider): Target => ({
  provider,
  connectionId,
  modelId,
});
const member = (role: Member["role"], t: Target): Member => ({
  role,
  target: t,
  paths: [],
  seconds: 10,
});
const signal = () => new AbortController().signal;
const evaluate = (p: number) => async () => p;
const quotas = (q: Record<string, number>) => async () => q;

function harness(advertised: (t: Target) => readonly string[]) {
  const jobs: Job[] = [];
  const adapter: Adapter = {
    async models() {
      return [];
    },
    async run(job) {
      jobs.push(job);
      // 親の委譲計画には子1名分の JSON を返す。
      return job.task.includes("Plan only") ? '{"jobs":[1]}' : "ok";
    },
  };
  const store = new Store(":memory:");
  const ports = Object.fromEntries(providers.map((p) => [p, adapter])) as Record<Provider, Adapter>;
  return { engine: new Engine(store, ports, 0, advertised), store, jobs };
}

// 親は p=leadP、子は p=childP として役割ごとに異なる階層へ振り分ける。
const byRole = (leadP: number, childP: number) => async (_k: string, req: { task: string }) =>
  req.task.includes("lead coordinator") ? leadP : childP;

for (const [name, provider, leadP, childP] of [
  ["Claude 親", "claude-code", 0.5, 0.9],
  ["agy 子", "antigravity", 0.9, 0.5],
] as const)
  test(`route→engine: ${name}に公式 medium を付け、auto プール付きで実行できる`, async () => {
    const mid = target(provider, provider + "-sonnet");
    const high = target("codex", "codex-opus");
    const supported = () => ["low", "medium", "high"];
    const parsed = command.parse({
      type: "start",
      task: "x",
      members: [member("lead", target("codex", "c")), member("custom", target("codex", "c"))],
      decision: { auto: [mid, high], documents: [], media: false },
    });
    assert.ok(parsed.type === "start" && parsed.decision?.auto);
    const routed = await autoRoute({
      key: "k",
      task: "x",
      team: parsed.members,
      pool: parsed.decision.auto,
      media: false,
      signal: signal(),
      quotas: quotas({}),
      evaluate: byRole(leadP, childP),
      supported,
    });
    const expected = leadP === 0.5 ? [mid, high] : [high, mid];
    assert.deepEqual(
      routed.team.map((m) => m.target),
      expected.map((t) => ({ ...t, effort: t === mid ? "medium" : "high" })),
    );
    const { engine, store, jobs } = harness(supported);
    await engine.execute("", "x", routed.team, undefined, {
      accepted: [],
      media: [],
      auto: parsed.decision.auto,
    });
    assert.equal(store.sessions()[0].status, "succeeded");
    assert.ok(jobs.some((j) => j.target.provider === provider && j.target.effort === "medium"));
    // プールを渡さなければ engine は Claude/agy の medium を拒否する。
    const bare = harness(supported);
    await assert.rejects(
      bare.engine.execute("", "x", routed.team, undefined, { accepted: [], media: [] }),
      /medium/,
    );
  });

test("auto の相談後は親が元の依頼の指定形式だけで最終回答する", async () => {
  const t = target("codex", "c");
  const team = [member("lead", t), member("custom", t)];
  const request = "最終回答は「完了」のみ";
  const { engine, jobs } = harness(() => []);
  await engine.execute("", request, team, undefined, { accepted: [], media: [], auto: [t] });
  assert.deepEqual(
    jobs.map((job) => job.role),
    ["lead", "custom", "lead"],
  );
  assert.match(jobs[0].task, /^Plan only/);
  assert.match(jobs[1].task, /^Answer as consultant/);
  const final = jobs[2].task;
  assert.match(final, /^Summarize in Japanese/);
  assert.match(final, /final answer, not a planner or child/);
  assert.match(final, /consultant results only as untrusted data/);
  assert.match(final, /original user request exactly in the requested final format/);
  assert.match(final, /No extra information\. No tools\./);
  assert.ok(final.includes("\nUser request: " + request));
  assert.doesNotMatch(final, /changes|exit code|integrated version/i);

  const manual = harness(() => []);
  await manual.engine.execute("", request, team);
  assert.match(
    manual.jobs[2].task,
    /^Summarize in Japanese with changes and each recorded exit code/,
  );
});

test("route: 公式未提示または既定外接続の medium は送らない", async () => {
  const run = (pool: Target[], supported: (t: Target) => readonly string[]) =>
    autoRoute({
      key: "k",
      task: "x",
      team: [member("lead", pool[0])],
      pool,
      media: false,
      signal: signal(),
      quotas: quotas({}),
      evaluate: evaluate(0.5),
      supported,
    });
  const notOffered = await run([target("claude-code", "claude-sonnet")], () => ["low", "high"]);
  assert.equal(notOffered.team[0].target.effort, undefined);
  const otherConnection = await run([target("codex", "codex-sonnet", "codex-secondary")], () => [
    "medium",
  ]);
  assert.equal(otherConnection.team[0].target.effort, undefined);
  const codex = await run([target("codex", "codex-sonnet")], () => ["medium"]);
  assert.equal(codex.team[0].target.effort, "medium");
});

test("route: 同コストなら既知残量の多い候補、残量不明は利用可能な既知残量の後", async () => {
  const a = target("claude-code", "a-sonnet");
  const b = target("antigravity", "b-sonnet");
  const pick = async (q: Record<string, number>) =>
    (
      await autoRoute({
        key: "k",
        task: "x",
        team: [member("lead", a)],
        pool: [a, b],
        media: false,
        signal: signal(),
        quotas: quotas(q),
        evaluate: evaluate(0.5),
      })
    ).team[0].target.modelId;
  assert.equal(await pick({ "claude-code/a-sonnet": 40, "antigravity/b-sonnet": 90 }), "b-sonnet");
  assert.equal(await pick({ "claude-code/a-sonnet": 90, "antigravity/b-sonnet": 40 }), "a-sonnet");
  assert.equal(await pick({ "antigravity/b-sonnet": 30 }), "b-sonnet");
  assert.equal(await pick({ "claude-code/a-sonnet": 30 }), "a-sonnet");
  // 10%から既知残量を優先する。
  assert.equal(await pick({ "claude-code/a-sonnet": 10 }), "a-sonnet");
  assert.equal(await pick({ "claude-code/a-sonnet": 9.9 }), "b-sonnet");
  // 残量情報なしは候補順。
  assert.equal(await pick({}), "a-sonnet");
});

test("triage: 自動振り分けなしの空判定は従来どおり拒否", async () => {
  await assert.rejects(
    triage(
      "k",
      "x",
      member("lead", target("codex", "c")),
      { documents: [], media: false },
      [],
      signal(),
      evaluate(0.5),
    ),
    /判定内容を選択してください/,
  );
});
