import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import type { Member, Provider } from "../contract.ts";
import { Engine, isolateKey } from "../host/engine.ts";
import { Store } from "../host/store.ts";
import { fixture } from "../scripts/fixture.mjs";
import { registry } from "./replay.ts";

const keys = ["K" + randomUUID(), "K" + randomUUID()];
process.env.GEMINI_API_KEY = keys[0];
process.env.TH2_GEMINI_SECONDARY_KEY = keys[1];
isolateKey();
const member = (provider: Provider, role: Member["role"], paths: string[]): Member => ({
  role,
  paths,
  seconds: 10,
  target: { provider, connectionId: provider, modelId: provider + "-local" },
});
for (const field of ["files", "append", "summary", "path", "appendPath", "args"] as const) {
  test("A10 reject decoded credential in " + field + " before staging or delivery", async (t) => {
    const cwd = fixture();
    const store = new Store(":memory:");
    t.after(() => {
      store.db.close();
      rmSync(cwd, { recursive: true, force: true });
    });
    const paths = ["src/label.js", "test/label.test.js"];
    const append = field === "append" || field === "appendPath";
    const badPath = field === "path" || field === "appendPath";
    const path = paths[Number(append)];
    const source = () => readFileSync(join(cwd, path), "utf8");
    const original = source();
    const key = keys[Number(field !== "files")];
    const proposal = JSON.stringify({
      summary: field === "summary" ? key : "safe",
      [append ? "append" : "files"]: {
        [badPath ? key : path]:
          (append ? "" : original.replace("return value;", "return value.trim();")) +
          "\n// " +
          (field === "summary" || badPath ? "safe" : key) +
          "\n",
      },
    }).replace(key, "\\u004b" + key.slice(1));
    assert.ok(!proposal.includes(key) && JSON.stringify(JSON.parse(proposal)).includes(key));
    const calls: string[] = [];
    let review = false,
      parent = false;
    const engine = new Engine(store, {
      ...registry,
      codex: {
        ...registry.codex,
        async run(job) {
          if (job.task.startsWith("Plan")) return '{"jobs":[1,2]}';
          calls.push("parent");
          parent = job.task.includes(key);
          return "done";
        },
      },
      "claude-code": {
        ...registry["claude-code"],
        async run(_job, context) {
          calls.push("child");
          if (field === "args") {
            await context.tool("propose", {
              path,
              content: JSON.parse(proposal).files[path],
            });
            return "done";
          }
          return proposal;
        },
      },
      antigravity: {
        ...registry.antigravity,
        async run(job) {
          calls.push("review");
          review = job.task.includes(key);
          return '{"ok":true,"summary":"ok"}';
        },
      },
    });
    await engine.execute(cwd, "synthetic", [
      member("codex", "lead", paths),
      member("claude-code", append ? "test" : "implement", [path]),
      member("antigravity", "review", paths),
    ]);
    const leaks = (table: string) =>
      JSON.stringify(store.db.prepare("SELECT * FROM " + table).all()).includes(key);
    const events = store.events();
    assert.deepEqual(
      {
        review,
        parent,
        events: leaks("events"),
        runs: leaks("runs"),
        outbox: leaks("outbox"),
        hostReport: events.some(
          (e) => e.agent === 0 && e.kind === "succeeded" && e.text.includes(key),
        ),
        file: source().includes(key),
      },
      {
        review: false,
        parent: false,
        events: false,
        runs: false,
        outbox: false,
        hostReport: false,
        file: false,
      },
    );
    assert.deepEqual(calls, ["child"]);
    assert.equal(store.sessions()[0].status, "failed");
    assert.ok(
      events.some(
        (e) => e.agent === 1 && e.kind === "failed" && e.text.includes("秘密値が含まれています"),
      ),
    );
    assert.ok(!events.some((e) => ["diff", "command", "review", "applied"].includes(e.kind)));
    assert.ok(source() === original);
  });
}
