import { test } from "node:test";
import assert from "node:assert/strict";
import { Engine, command } from "../host/engine.ts";
import { RequestBudget } from "../host/budget.ts";
import { Store } from "../host/store.ts";
import { registry } from "./replay.ts";
import type { Adapter, Member } from "../contract.ts";
import { fixture } from "../scripts/fixture.mjs";
import { readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
const team: Member[] = Array.from({ length: 3 }, (_, i) => ({
  role: i ? "custom" : "lead",
  target: { provider: "codex", modelId: "codex-local", connectionId: "codex" },
  paths: [],
  seconds: 10,
}));
const limits = { maxRuns: 4, maxTurns: 4, maxSeconds: 40 };
function setup(run: Adapter["run"], ms = 0) {
  const store = new Store(":memory:");
  const engine = new Engine(store, { ...registry, codex: { ...registry.codex, run } }, ms);
  return { engine, store };
}
test("A09 preflight includes parent summary, rejects unsupported guarantees before work", async () => {
  let calls = 0;
  const { engine, store } = setup(async () => {
    calls++;
    return "ok";
  });
  for (const patch of [
    { maxRuns: 3 },
    { maxSeconds: 39 },
    { maxTurns: 3 },
    { maxTokens: 100, strict: true },
  ]) {
    await assert.rejects(
      engine.execute("", "task", team, { ...limits, ...patch }),
      /合算予算超過|厳格なトークン上限/,
    );
  }
  for (const patch of [
    { maxRuns: 9 },
    { maxSeconds: 0 },
    { maxTokens: 0.3 },
    { maxTurns: 257 },
    { extra: true },
  ])
    assert.equal(
      command.safeParse({
        type: "start",
        task: "task",
        members: team,
        budget: { ...limits, ...patch },
      }).success,
      false,
    );
  assert.equal(calls, 0);
  assert.equal(store.sessions().length, 0);
  assert.equal(engine.active.size, 0);
});
test("A09 cumulative usage deduplicated per attempt and fresh follow-up allowance", async () => {
  const ids: string[] = [];
  const { engine, store } = setup(async (j, c) => {
    ids.push(j.budgetId);
    for (const n of [2, 2, 5]) c.reportTokens!(n);
    return j.task.startsWith("Plan") ? '{"jobs":[1,2]}' : "ok";
  });
  await engine.execute("", "task", team, { ...limits, maxTokens: 21 });
  const s = store.sessions()[0];
  assert.equal(s.status, "succeeded");
  assert.equal(ids.length, 4);
  assert.equal(new Set(ids).size, 1);
  assert.equal(
    store
      .events()
      .filter((e) => e.kind === "usage")
      .at(-1)?.text,
    "トークン 5・累計 20",
  );
  await engine.follow("", s.id, 1, "more", {
    maxRuns: 1,
    maxTurns: 1,
    maxSeconds: 10,
    maxTokens: 6,
  });
  assert.equal(ids.length, 5);
  assert.notEqual(ids[4], ids[0]);
  assert.equal(store.events().at(-1)?.kind, "succeeded");
});
test("A09 unknown, decreasing and unsafe counts fail closed when monitored", async () => {
  for (const values of [[], [2, 1], [NaN], [-1], [2 ** 53]]) {
    const { engine, store } = setup(async (_, c) => {
      for (const n of values) c.reportTokens!(n);
      return "ok";
    });
    await engine.execute("", "task", team.slice(0, 1), {
      ...limits,
      maxTokens: 100,
    });
    assert.equal(store.sessions()[0].status, "failed");
    assert.match(store.events().at(-1)!.text, /不明/);
  }
});
test("A09 parallel child threshold cancels sibling approval and prevents retries", async () => {
  const { engine, store } = setup(async (j, c) => {
    if (j.role === "lead") {
      c.reportTokens!(1);
      return '{"jobs":[1,2]}';
    }
    if (j.agentId.endsWith("/1")) {
      c.reportTokens!(2);
      return await c.ask("q", "permission", ["allow", "deny"]);
    }
    assert.equal(engine.pending.size, 1);
    c.reportTokens!(3);
    return "ok";
  }, 1000);
  await engine.execute("", "task", team, { ...limits, maxTokens: 6 });
  assert.equal(store.sessions()[0].status, "failed");
  assert.match(store.events().at(-1)!.text, /6\/6/);
  assert.equal(engine.pending.size + engine.retries.size, 0);
  assert.equal(store.events().filter((e) => e.kind === "running").length, 3);
});
test("A09 two retries compete for one remaining reservation", async () => {
  let attempts = 0;
  const { engine, store } = setup(async (j) => {
    if (j.role === "lead") return '{"jobs":[1,2]}';
    if (j.attempt === 1) throw Error("429");
    attempts++;
    return "ok";
  }, 2000);
  const running = engine.execute("", "task", team, {
    maxRuns: 5,
    maxSeconds: 50,
    maxTurns: 5,
  });
  await new Promise((r) => setImmediate(r));
  assert.equal(engine.retries.size, 2);
  for (const id of engine.retries.keys()) engine.decideRetry(id, true);
  await running;
  assert.equal(attempts, 1);
  assert.equal(store.sessions()[0].status, "failed");
  assert.ok(store.events().some((e) => e.kind === "budget" && e.text.includes("合算予算超過")));
});
test("A09 extra turns cannot consume reserved child or summary slots", () => {
  const b = new RequestBudget({ ...limits, maxTurns: 5 });
  b.reserve([...team, team[0]]);
  b.reserveTurn();
  assert.throws(() => b.reserveTurn(), /合計ターン/);
  assert.ok(b.controller.signal.aborted);
});
test("A09 monitored summary reaching threshold leaves workspace unchanged", async (t) => {
  const dir = fixture();
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const path = "src/label.js",
    file = join(dir, path),
    before = readFileSync(file, "utf8");
  const { engine, store } = setup(async (j, c) => {
    c.reportTokens!(1);
    if (j.role === "lead") return j.task.startsWith("Plan") ? '{"jobs":[1]}' : "summary";
    return JSON.stringify({
      summary: "change",
      files: {
        [path]: before.replace("return value;", "return value.trim();"),
      },
    });
  });
  await engine.execute(
    dir,
    "task",
    [
      { ...team[0], paths: [path, "test/label.test.js"] },
      { ...team[1], role: "implement", paths: [path] },
    ],
    { ...limits, maxTokens: 3 },
  );
  assert.match(store.events().at(-1)!.text, /3\/3/);
  assert.equal(readFileSync(file, "utf8"), before);
  assert.ok(!store.events().some((e) => e.kind === "applied"));
});

for (const plan of [
  { jobs: [1, 2], dependencies: { "1": [2], "2": [1] } },
  { jobs: [0, 1, 2] },
  { jobs: [1, 2, 1] },
  { jobs: [2, 1] },
  { jobs: [{ id: 1, dependsOn: [1] }, 2] },
]) {
  test(
    "A09 reject cyclic, duplicate or reordered delegation " + JSON.stringify(plan),
    { timeout: 2000 },
    async () => {
      let calls = 0;
      const { engine, store } = setup(async () => {
        calls++;
        return JSON.stringify(plan);
      }, 60000);
      await engine.execute("", "task", team, limits);
      assert.equal(calls, 1);
      assert.equal(store.sessions()[0].status, "failed");
      assert.equal(engine.active.size + engine.pending.size + engine.retries.size, 0);
      assert.equal(store.db.prepare("select count(*) n from outbox").get()?.n, 0);
      assert.equal(store.events().filter((e) => e.kind === "running").length, 1);
    },
  );
}
