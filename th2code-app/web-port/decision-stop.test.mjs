import * as NodeAssert from "node:assert/strict";
import * as NodeTest from "node:test";
import { decisionRun, publishDecision, stopDecision } from "./commands.ts";

const assert = NodeAssert.default;
const test = NodeTest.default;

const running = { decision: "判定中" };
const stopped = { decision: "判定中止・本実行なし" };

function setup(t, send) {
  globalThis.window = new EventTarget();
  window.th2 = { send: t.mock.fn(send) };
  window.addEventListener("th2:state", (event) => publishDecision(event.detail));
  t.after(() => {
    publishDecision(null);
    delete globalThis.window;
  });
  publishDecision(running);
  return window.th2.send;
}

test("Decision stop stays pending across polls until the host finishes", async (t) => {
  const send = setup(t, async () => running);
  const run = decisionRun.get();
  await Promise.all([stopDecision(run), stopDecision(run)]);
  publishDecision(running);
  assert.equal(decisionRun.get().stopping, true);
  await stopDecision(decisionRun.get());
  assert.deepEqual(
    send.mock.calls.map((call) => call.arguments),
    [[{ type: "stopDecision" }]],
  );
  publishDecision(stopped);
  assert.equal(decisionRun.get(), null);
});

test("stop failure can be retried and terminal IPC response clears the control", async (t) => {
  const send = setup(t, async () => stopped);
  send.mock.mockImplementationOnce(async () => {
    throw Error("offline");
  });
  await stopDecision(decisionRun.get());
  assert.deepEqual(decisionRun.get(), { stopping: false, error: "offline" });
  await stopDecision(decisionRun.get());
  assert.equal(decisionRun.get(), null);
});

test("a stale button or response cannot cancel or hide a later Decision", async (t) => {
  const deferred = Promise.withResolvers();
  const send = setup(t, () => deferred.promise);
  const old = decisionRun.get();
  const request = stopDecision(old);
  publishDecision(null);
  assert.equal(decisionRun.get(), null);
  publishDecision(running);
  await stopDecision(old);
  deferred.resolve(stopped);
  await request;
  assert.equal(send.mock.callCount(), 1);
  assert.deepEqual(decisionRun.get(), { stopping: false });
});
