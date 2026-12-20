import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { setImmediate } from "node:timers/promises";
import type { Adapter, Member } from "../contract.ts";
import { Engine } from "../host/engine.ts";
import { Store } from "../host/store.ts";
import { fixture } from "../scripts/fixture.mjs";
import { registry } from "./replay.ts";

const src = "src/label.js";
const member = (role: Member["role"]): Member => ({
  role,
  paths: role === "custom" ? [] : [src],
  seconds: 10,
  target: { provider: "codex", connectionId: "codex", modelId: "offline" },
});

// The adapter promise is resolved in both cases. Stop either before its
// continuation or after Workspace.stage and Store.finish have completed.
for (const staged of [false, true]) {
  test(
    `A07 parent stop with pending approval and sibling ${staged ? "already staged" : "returning proposal"}`,
    {
      timeout: 15000,
    },
    async (t) => {
      const dir = mkdtempSync(join(tmpdir(), "th2-stop-"));
      const file = join(dir, "sessions.db");
      const project = fixture();
      const path = join(project, src);
      const original = readFileSync(path, "utf8");
      const replacement = original.replace("return value;", "return value.trim();");
      assert.notEqual(original, replacement);
      let store = new Store(file);
      t.after(() => {
        store.db.close();
        for (const cwd of [project, dir]) rmSync(cwd, { recursive: true, force: true });
      });
      let complete!: (answer: string) => void;
      const proposal = new Promise<string>((resolve) => {
        complete = resolve;
      });
      const calls: string[] = [];
      const adapter: Adapter = {
        async models() {
          return ["offline"];
        },
        run(job, c) {
          calls.push(job.role);
          if (job.role === "lead") return Promise.resolve('{"jobs":[1,2]}');
          if (job.role === "custom") return c.ask("fixture-ask", "Continue?", ["Allow", "Deny"]);
          assert.equal(job.role, "implement");
          return proposal;
        },
      };
      const engine = new Engine(store, { ...registry, codex: adapter }, 60000);
      const run = engine.execute(project, "Offline cancellation fixture", [
        member("lead"),
        member("custom"),
        member("implement"),
      ]);
      const rows = (sql: string) => store.db.prepare(sql).all();
      const approvals = () =>
        rows("SELECT agent,native,state FROM approvals JOIN runs ON approvals.run=runs.id").map(
          (r) => [r.agent, r.native, r.state],
        );
      const runs = () =>
        rows("SELECT agent,attempt,status FROM runs ORDER BY agent").map((r) => [
          r.agent,
          r.attempt,
          r.status,
        ]);
      const outbox = () =>
        rows("SELECT agent,delivered FROM outbox JOIN runs ON outbox.run=runs.id").map((r) => [
          r.agent,
          r.delivered,
        ]);
      await setImmediate();
      const [{ id }] = store.sessions();
      try {
        assert.equal(store.sessions()[0].status, "waiting_children");
        assert.equal(engine.pending.size, 1);
        const [{ card }] = engine.pending.values();
        assert.equal(card.agent, 1);
        assert.equal(card.sessionId, id);
        assert.ok(card.options.includes("Allow"));
        assert.deepEqual(approvals(), [[1, "fixture-ask", "pending"]]);
        assert.deepEqual(runs(), [
          [0, 1, "succeeded"],
          [1, 1, "running"],
          [2, 1, "running"],
        ]);
        complete(JSON.stringify({ summary: "edit", files: { [src]: replacement } }));
        if (staged) await setImmediate();
        const sibling = staged ? "succeeded" : "running";
        assert.deepEqual(runs(), [
          [0, 1, "succeeded"],
          [1, 1, "running"],
          [2, 1, sibling],
        ]);
        assert.deepEqual(outbox(), staged ? [[2, 0]] : []);
        assert.deepEqual(approvals(), [[1, "fixture-ask", "pending"]]);
        engine.stop(id);
        assert.equal(store.sessions()[0].status, "cancelling");
        assert.deepEqual(approvals(), [[1, "fixture-ask", "expired"]]);
        assert.throws(() => engine.reply(card.id, "Allow"), /確認は無効/);
        await run;
        assert.throws(() => engine.reply(card.id, "Allow"), /確認は無効/);
        assert.equal(engine.pending.size + engine.active.size + engine.retries.size, 0);
        assert.deepEqual(calls, ["lead", "custom", "implement"]);
        const check = () => {
          assert.equal(store.sessions().length, 1);
          assert.equal(store.sessions()[0].status, "cancelled");
          assert.deepEqual(runs(), [
            [0, 1, "succeeded"],
            [1, 1, "cancelled"],
            [2, 1, staged ? "succeeded" : "cancelled"],
          ]);
          assert.deepEqual(approvals(), [[1, "fixture-ask", "expired"]]);
          assert.deepEqual(store.deliver(id), []);
          assert.deepEqual(outbox(), staged ? [[2, 0]] : []);
          const events = store.events();
          assert.equal(events.filter((e) => e.agent === 0 && e.kind === "running").length, 1);
          assert.equal(events.filter((e) => e.kind === "waiting_approval").length, 1);
          assert.ok(
            !events.some((e) => ["diff", "applied", "command", "retry_pending"].includes(e.kind)),
          );
          assert.equal(readFileSync(path, "utf8"), original);
          assert.equal(rows("PRAGMA integrity_check")[0].integrity_check, "ok");
        };
        check();
        store.db.close();
        store = new Store(file);
        check();
        t.diagnostic(
          JSON.stringify({
            runs: runs(),
            approvals: approvals(),
            outbox: outbox(),
            calls,
            events: store.events().map((e) => [e.seq, e.agent, e.kind]),
          }),
        );
      } finally {
        engine.stop(id);
        complete("");
        await run;
      }
    },
  );
}
