import * as NodeAssert from "node:assert/strict";
import * as NodeTest from "node:test";

const assert = NodeAssert.default;
const test = NodeTest.default;

const valid = {
  maxRuns: "2",
  maxTurns: "12",
  maxSeconds: "900",
  maxTokens: "1000000000",
  strict: true,
};
let instance = 0;
const restart = () => import(`./commands.ts?budget=${++instance}`);

function storage(t, api) {
  const original = Object.getOwnPropertyDescriptor(globalThis, "localStorage");
  Object.defineProperty(globalThis, "localStorage", { configurable: true, value: api });
  t.after(() => {
    if (original) Object.defineProperty(globalThis, "localStorage", original);
    else delete globalThis.localStorage;
  });
}

test("only the budget survives restart, including clearing tokens and resetting", async (t) => {
  const data = new Map();
  storage(t, {
    getItem: (key) => data.get(key) ?? null,
    setItem: (key, raw) => data.set(key, raw),
  });
  const { budgetDraft, defaultBudget, teamDraft, recipient } = await restart();
  teamDraft.set({ project: "private" });
  recipient.set({ sessionId: "private" });
  budgetDraft.set(valid);
  assert.deepEqual(
    [...data.values()].map((raw) => JSON.parse(raw)),
    [valid],
  );
  const next = await restart();
  assert.deepEqual(next.budgetDraft.get(), valid);
  assert.equal(next.teamDraft.get(), null);
  assert.equal(next.recipient.get(), null);
  const unlimited = { ...valid, strict: false, maxTokens: "" };
  next.budgetDraft.set(unlimited);
  const last = await restart();
  assert.deepEqual(last.budgetDraft.get(), unlimited);
  last.budgetDraft.set(defaultBudget);
  assert.deepEqual((await restart()).budgetDraft.get(), defaultBudget);
});

test("reject invalid saves and restores without discarding edits or the last valid save", async (t) => {
  let raw = "{";
  const setItem = t.mock.fn();
  storage(t, { getItem: () => raw, setItem });
  const { budgetDraft, defaultBudget } = await restart();
  assert.deepEqual(budgetDraft.get(), defaultBudget);
  budgetDraft.set(valid);
  const invalid = [null, [], "bad", { ...valid, project: "private" }, { ...valid, strict: 1 }];
  for (const key of Object.keys(valid)) invalid.push({ ...valid, [key]: undefined });
  for (const [key, max] of Object.entries({ ...defaultBudget, maxTokens: "1000000000" })) {
    if (key === "strict") continue;
    for (const value of [1, null, false, ["1"], "", "0", "1.5", " 1", "1e1", String(+max + 1)])
      invalid.push({ ...valid, [key]: value });
  }
  invalid.push({ ...valid, strict: false, maxTokens: null });
  for (const draft of invalid) {
    budgetDraft.set(draft);
    assert.equal(budgetDraft.get(), draft);
    assert.equal(setItem.mock.callCount(), 1);
    raw = JSON.stringify(draft);
    assert.deepEqual((await restart()).budgetDraft.get(), defaultBudget, raw);
  }
});

test("blocked reads and quota failures leave the live draft and notifications usable", async (t) => {
  const fail = () => {
    throw Error("storage unavailable");
  };
  storage(t, { getItem: fail, setItem: fail });
  const { budgetDraft, defaultBudget } = await restart();
  assert.deepEqual(budgetDraft.get(), defaultBudget);
  const notify = t.mock.fn();
  budgetDraft.subscribe(notify);
  budgetDraft.set(valid);
  assert.deepEqual(budgetDraft.get(), valid);
  assert.equal(notify.mock.callCount(), 1);
});
