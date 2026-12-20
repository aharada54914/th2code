import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { fixture } from "../scripts/fixture.mjs";
import { Engine } from "../host/engine.ts";
import { Store } from "../host/store.ts";
import type { Member, Adapter } from "../contract.ts";
import { registry } from "./replay.ts";
const src = "src/label.js";
const member = (role: Member["role"]): Member => ({
  role,
  paths: [src, "test/label.test.js"],
  seconds: 10,
  target: { provider: "codex", connectionId: "codex", modelId: "local" },
});
for (const phase of ["pending", "resolved", "stop", "expired", "denied", "delivered"]) {
  test("A14 boundary " + phase, async (t) => {
    const cwd = fixture();
    const store = new Store(":memory:");
    t.after(() => {
      store.db.close();
      rmSync(cwd, { force: true, recursive: true });
    });
    const path = join(cwd, src);
    const original = readFileSync(path, "utf8");
    const changed = original.replace("return value;", "return value.trim();");
    const adapter: Adapter = {
      async models() {
        return [];
      },
      async run(job, c) {
        if (job.role === "lead") return '{"jobs":[1]}';
        const ask = c.ask("native", "continue?", ["continue"]);
        void ask.catch(() => {});
        if (phase !== "pending") {
          const card = [...engine.pending.keys()][0];
          if (phase === "expired") {
            const now = Date.now();
            t.mock.method(Date, "now", () => now + 61000);
            engine.reply(card, "continue");
            t.mock.restoreAll();
            await assert.rejects(ask);
          } else {
            engine.reply(card, "continue");
            await ask;
            if (phase === "denied") c.invalidatePermission?.();
            if (phase === "stop") engine.stop(job.sessionId);
          }
        }
        return JSON.stringify({
          files: { [src]: changed },
          summary: "proposal",
        });
      },
    };
    const engine = new Engine(store, { ...registry, codex: adapter });
    if (phase === "delivered") {
      const deliver = store.deliver.bind(store);
      store.deliver = (id) => {
        const batch = deliver(id);
        engine.stop(id);
        return batch;
      };
    }
    await engine.execute(cwd, "trim", [member("lead"), member("implement")]);
    const property =
      phase === "delivered"
        ? "NoLateWrite"
        : phase === "pending"
          ? "GrantedBeforeWrite"
          : phase === "expired"
            ? "NoStaleWrite"
            : phase === "stop"
              ? "NoWriteAfterStop"
              : "valid";
    assert.equal(readFileSync(path, "utf8"), phase === "resolved" ? changed : original, property);
    assert.equal(
      store.sessions()[0].status,
      phase === "resolved"
        ? "succeeded"
        : phase === "stop" || phase === "delivered"
          ? "cancelled"
          : "failed",
      property,
    );
    if (phase === "stop")
      assert.equal(
        store.events().some((e) => e.agent === 1 && e.kind === "succeeded"),
        false,
        property,
      );
    if (phase === "delivered")
      assert.equal(store.db.prepare("select delivered from outbox").get()?.delivered, 1);
    assert.equal(engine.pending.size, 0);
  });
}

test("A14 boundary capacity", async (t) => {
  const store = new Store(":memory:");
  t.after(() => store.db.close());
  let active = 0,
    peak = 0,
    completed = 0;
  const adapter: Adapter = {
    async models() {
      return [];
    },
    async run(job) {
      if (job.role === "lead") return '{"jobs":[1,2,3]}';
      peak = Math.max(peak, ++active);
      await new Promise<void>((resolve) => setImmediate(resolve));
      active--;
      completed++;
      return "done";
    },
  };
  const engine = new Engine(store, { ...registry, codex: adapter });
  await engine.execute(
    "",
    "task",
    ["lead", "custom", "custom", "custom"].map((role) => ({
      ...member(role as Member["role"]),
      paths: [],
    })),
  );
  assert.equal(peak, 2, "Capacity");
  assert.equal(completed, 3);
  assert.equal(store.sessions()[0].status, "succeeded");
});
