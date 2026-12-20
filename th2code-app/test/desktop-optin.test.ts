import assert from "node:assert/strict";
import test from "node:test";
import { Desktop } from "../host/desktop.ts";
import { command } from "../host/engine.ts";

const sources = ["freefall", "localdive"] as const;
const off = { freefall: false, localdive: false };

test("desktop opt-in accepts only explicit, source-specific boolean commands", () => {
  const type = "setDesktopOptIn";
  for (const source of sources) {
    for (const enabled of [true, false]) {
      const input = { type, source, enabled };
      assert.deepEqual(command.parse(input), input);
    }
    for (const enabled of ["true", "false", 0, 1, undefined, null, {}, []]) {
      assert.equal(command.safeParse({ type, source, enabled }).success, false);
    }
  }
  for (const source of [
    "Freefall",
    "LocalDive",
    "all",
    "",
    undefined,
    null,
    true,
    sources,
    "__proto__",
  ]) {
    assert.equal(command.safeParse({ type, source, enabled: true }).success, false);
    assert.equal(command.safeParse({ type: "observeDesktop", source }).success, false);
  }
  for (const invalid of [
    { type, source: "localdive", enabled: true, freefall: true },
    { type: "observeDesktop", source: "freefall", enabled: true },
    { type: "desktop", task: "synthetic", dryRun: true, source: "freefall" },
    { type: "desktop", task: "synthetic", dryRun: false, enabled: true },
    { type: "stopDesktop", source: "localdive" },
  ])
    assert.equal(command.safeParse(invalid).success, false);
});

test("disabled sources cannot select, observe, confirm, preview or execute", async (t) => {
  const d = new Desktop();
  const pick = t.mock.fn(async () => "synthetic");
  const confirm = t.mock.fn(async () => true);
  const observe = t.mock.method(d, "observe", () => {});
  const run = t.mock.method(d, "run", () => {});
  assert.deepEqual(d.optIn, off);
  const copy = d.optIn;
  copy.freefall = true;
  assert.deepEqual(d.optIn, off);
  for (const source of sources) {
    const other = source === "freefall" ? "localdive" : "freefall";
    for (const enabled of [false, true]) {
      d.setOptIn(other, enabled);
      await assert.rejects(d.selectEnabled(source, pick), /無効/);
      for (const dryRun of [true, false]) {
        await assert.rejects(
          d.selectEnabled(source, pick, { task: "synthetic", dryRun }, confirm),
          /無効/,
        );
      }
    }
    d.setOptIn(other, false);
  }
  for (const mock of [pick, confirm, observe, run]) assert.equal(mock.mock.callCount(), 0);
  assert.equal(d.status, "未起動");
  for (const source of sources) {
    d.setOptIn(source, true);
    await d.selectEnabled(source, pick);
    assert.deepEqual(observe.mock.calls.at(-1)?.arguments, ["synthetic", source]);
    d.setOptIn(source, false);
  }
  assert.equal(observe.mock.callCount(), 2);
  d.setOptIn("localdive", true);
  for (const dryRun of [true, false]) {
    await d.selectEnabled("localdive", pick, { task: "synthetic", dryRun }, confirm);
    assert.deepEqual(run.mock.calls.at(-1)?.arguments, ["synthetic", "synthetic", dryRun]);
  }
  assert.equal(run.mock.callCount(), 2);
  assert.equal(confirm.mock.callCount(), 1);
  assert.deepEqual(new Desktop().optIn, off);
});

function deferred() {
  let resolve!: () => void;
  const promise = new Promise<void>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

test("revocation during selection or confirmation survives a quick re-enable", async (t) => {
  const d = new Desktop();
  const run = t.mock.method(d, "run", () => {});
  const observe = t.mock.method(d, "observe", () => {});
  for (const phase of ["pick", "confirm"]) {
    d.setOptIn("localdive", true);
    d.setOptIn("freefall", true);
    const wait = deferred();
    const started = deferred();
    async function pending() {
      started.resolve();
      await wait.promise;
    }
    const active = d.selectEnabled(
      "localdive",
      async () => {
        if (phase === "pick") await pending();
        return "synthetic";
      },
      phase === "confirm" ? { task: "synthetic", dryRun: false } : undefined,
      async () => {
        await pending();
        return true;
      },
    );
    await started.promise;
    d.setOptIn("freefall", false);
    assert.equal(d.status, phase === "pick" ? "選択中" : "操作確認中");
    d.setOptIn("localdive", false);
    assert.equal(d.status, "停止済み");
    d.setOptIn("localdive", true);
    await assert.rejects(
      d.selectEnabled("localdive", async () => undefined),
      /実行中/,
    );
    wait.resolve();
    await active;
    assert.equal(d.status, "停止済み");
  }
  assert.equal(run.mock.callCount(), 0);
  assert.equal(observe.mock.callCount(), 0);
});
