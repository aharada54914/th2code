import * as NodeAssert from "node:assert/strict";
import * as NodeTest from "node:test";
import { isActive, sendLocal } from "./commands.ts";

const assert = NodeAssert.default;
const test = NodeTest.default;

test("active session states exclude terminal and unknown statuses", () => {
  for (const status of ["running", "waiting_children", "cancelling", "waiting_approval", "queued"])
    assert.equal(isActive(status), true, status);
  for (const status of ["succeeded", "failed", "cancelled", "interrupted", "unknown"])
    assert.equal(isActive(status), false, status);
});

for (const status of ["waiting_approval", "queued"]) {
  test(`a session becoming ${status} during confirmation blocks start`, async (t) => {
    const request = {
      project: "/demo",
      instanceId: "codex",
      model: "main",
      sessionId: null,
      text: "task",
    };
    const state = {
      project: request.project,
      models: { codex: ["main"] },
      sessions: [],
      asks: [],
      retries: [],
    };
    globalThis.window = {
      th2: {
        async send(command) {
          assert.equal(command.type, "state");
          return state;
        },
      },
    };
    t.after(() => {
      delete globalThis.window;
    });
    await assert.rejects(
      sendLocal(
        request,
        async () => {
          state.sessions.push({ status });
          return true;
        },
        () => true,
      ),
      /実行中の処理や承認待ち/,
    );
  });
}
