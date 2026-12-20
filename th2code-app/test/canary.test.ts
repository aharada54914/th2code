import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { test } from "node:test";
import { createGeminiAdapter } from "../adapters/gemini.ts";
import type { Member } from "../contract.ts";
import { Engine, isolateKey } from "../host/engine.ts";
import { Store } from "../host/store.ts";
import { registry } from "./replay.ts";

// A10: per-connection dummy canaries must reach only their own client boundary,
// never another connection's request payload, the store, or the audit trail.
test("A10 canary secrets stay on their own connection and out of store and audit", async () => {
  const P = "canaryA10P" + randomUUID().replaceAll("-", "");
  const S = "canaryA10S" + randomUUID().replaceAll("-", "");
  const leak = new RegExp(`${P}|${S}`);
  // Dummy values only; real values are overwritten, never read.
  process.env.GEMINI_API_KEY = P;
  process.env.TH2_GEMINI_SECONDARY_KEY = S;
  isolateKey();
  let network = 0;
  const realFetch = globalThis.fetch;
  globalThis.fetch = (async () => {
    network++;
    throw Error("network disabled in canary test");
  }) as typeof fetch;
  const calls: { key: string; body: string }[] = [];
  let childFails = false;
  const gemini = createGeminiAdapter({
    clientFactory: (key) => ({
      async listModels() {
        return [];
      },
      async generateContentStream(req) {
        const { abortSignal: _, ...payload } = req;
        calls.push({ key, body: JSON.stringify(payload) });
        const n = calls.length % 3;
        if (n === 2 && childFails)
          // Upstream error echoing both keys: adapter redacts only its own.
          throw Error(`401 own=${key} other=${key === S ? P : S}`);
        const text = n === 1 ? '{"jobs":[1]}' : n === 2 ? `echo ${S} ${P}` : "done";
        return (async function* () {
          yield { text };
        })();
      },
    }),
  });
  const db = new Store(":memory:");
  const engine = new Engine(db, { ...registry, "gemini-api": gemini });
  const team: Member[] = ["gemini-api", "gemini-secondary"].map((connectionId, i) => ({
    role: i ? "custom" : "lead",
    target: { provider: "gemini-api", connectionId, modelId: "m" },
    paths: [],
    seconds: 5,
  }));
  const dump = () =>
    JSON.stringify(
      ["sessions", "events", "runs", "outbox", "approvals"].map((t) =>
        db.db.prepare(`SELECT * FROM ${t}`).all(),
      ),
    );
  try {
    await engine.execute("", "canary", team);
    childFails = true;
    await engine.execute("", "canary", team);
  } finally {
    globalThis.fetch = realFetch;
  }
  // Routing: lead/summary on primary key, child on secondary key only.
  assert.deepEqual(
    calls.map((c) => (c.key === P ? "P" : c.key === S ? "S" : "?")),
    ["P", "S", "P", "P", "S"],
  );
  // No canary in any outbound request body (incl. lead summary fed child output).
  for (const c of calls) assert.doesNotMatch(c.body, leak);
  assert.match(calls[2].body, /\[secret\]/);
  assert.deepEqual(
    db.sessions().map((s) => s.status),
    ["failed", "succeeded"],
  );
  const stored = dump();
  assert.doesNotMatch(stored, leak);
  assert.match(stored, /\[secret\]/);
  assert.match(stored, /\[REDACTED\]/);
  assert.equal(network, 0);
});
