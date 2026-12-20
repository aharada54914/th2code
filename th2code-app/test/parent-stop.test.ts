import assert from "node:assert/strict";
import test from "node:test";
import type { Adapter, Member } from "../contract.ts";
import { Engine } from "../host/engine.ts";
import { Store } from "../host/store.ts";
import { registry } from "./replay.ts";

const member = (role: Member["role"]): Member => ({
  role,
  paths: [],
  seconds: 10,
  target: { provider: "codex", connectionId: "codex", modelId: "offline" },
});

for (const action of ["parent-stop", "child-stop", "child-failure", "plan-stop"]) {
  test(`A07 terminal events for ${action}`, async (t) => {
    const store = new Store(":memory:");
    t.after(() => store.db.close());
    const adapter: Adapter = {
      async models() {
        return ["offline"];
      },
      async run(job) {
        if (job.role === "lead") {
          if (action === "plan-stop") engine.stop(job.sessionId);
          return '{"jobs":[1]}';
        }
        if (action === "child-failure") throw Error("fixture failure");
        // Return a completed reply in the same turn as the stop.
        engine.stop(job.sessionId, action === "parent-stop" ? 0 : 1);
        return "completed";
      },
    };
    const engine = new Engine(store, { ...registry, codex: adapter });
    await engine.execute("", "fixture", [member("lead"), member("custom")]);

    const parentStopped = action === "parent-stop" || action === "plan-stop";
    assert.equal(store.sessions()[0].status, parentStopped ? "cancelled" : "failed");
    const events = store.events();
    const parent = events.filter((e) => e.agent === 0 && ["cancelled", "error"].includes(e.kind));
    assert.deepEqual(
      parent.map((e) => e.kind),
      [parentStopped ? "cancelled" : "error"],
    );
    if (parentStopped) assert.match(parent[0].text, /停止/);
    else assert.equal(parent[0].text, "Error: 子の実行に失敗しました");
    const child = events.filter((e) => e.agent === 1);
    if (action === "plan-stop") assert.equal(child.length, 0);
    else {
      const failed = action === "child-failure";
      assert.equal(child.at(-1)?.kind, failed ? "failed" : "cancelled");
      assert.equal(child.at(-1)?.text, failed ? "Error: fixture failure" : "Error: 停止");
    }
    assert.deepEqual(store.deliver(store.sessions()[0].id), []);
  });
}
