import { test } from "node:test";
import assert from "node:assert/strict";
import { Engine, providers, context, cleanup } from "../host/engine.ts";
import { Store } from "../host/store.ts";
import { registry } from "./replay.ts";
import type { Member } from "../contract.ts";
const lead: Member = {
  role: "lead",
  paths: [],
  target: { provider: "codex", connectionId: "codex", modelId: "unit" },
  seconds: 5,
};
test("A10 reject out-of-scope child before dispatch", async () => {
  const store = new Store(":memory:");
  await assert.rejects(
    new Engine(store, registry).execute("", "task", [
      lead,
      { ...lead, role: "test", paths: ["private.js"] },
    ]),
    /参照範囲/,
  );
  assert.equal(store.sessions().length, 0);
});
test("A10 isolate credentials, reject secrets in context and suppress split leaks", async (t) => {
  const secret = "dummy-" + crypto.randomUUID();
  const prev = process.env.GEMINI_API_KEY;
  process.env.GEMINI_API_KEY = secret;
  t.after(() => {
    if (prev === undefined) delete process.env.GEMINI_API_KEY;
    else process.env.GEMINI_API_KEY = prev;
  });
  for (const p of providers) {
    const c = context(p, new AbortController().signal);
    try {
      assert.equal(c.key, p === "gemini-api" ? secret : undefined);
      assert.ok(!Object.values(c.env).includes(secret));
    } finally {
      cleanup(c);
    }
  }
  const store = new Store(":memory:");
  const engine = new Engine(store, {
    ...registry,
    codex: {
      async models() {
        return [];
      },
      async run(j, c) {
        assert.ok(!j.task.includes(secret));
        c.emit(secret.slice(0, 12));
        c.emit(secret.slice(12));
        return secret;
      },
    },
  });
  await assert.rejects(engine.execute("", secret, [lead]), /秘密/);
  await engine.execute("", "ok", [lead]);
  assert.equal(store.sessions()[0].status, "succeeded");
  assert.ok(
    !JSON.stringify([
      store.events(),
      store.sessions(),
      store.db.prepare("select * from runs").all(),
    ]).includes(secret.slice(0, 12)),
  );
});
