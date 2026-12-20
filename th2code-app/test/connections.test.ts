import { test } from "node:test";
import assert from "node:assert/strict";
import { Engine, isolateKey, context, cleanup, assertRoute } from "../host/engine.ts";
import { Store } from "../host/store.ts";
import { createGeminiAdapter } from "../adapters/gemini.ts";
import { registry } from "./replay.ts";
import type { Member } from "../contract.ts";
test("A03 same Gemini model, independent keys at client boundary, no fallback", async () => {
  const primary = "dummy-primary-123",
    secondary = "dummy-secondary-456";
  assert.throws(() => assertRoute("gemini-api", "gemini-secondary"));
  process.env.GEMINI_API_KEY = primary;
  process.env.TH2_GEMINI_SECONDARY_KEY = secondary;
  isolateKey();
  assert.equal(process.env.TH2_GEMINI_SECONDARY_KEY, undefined);
  assert.equal(process.env.GEMINI_API_KEY, undefined);
  const c = context("codex", new AbortController().signal);
  try {
    assert.equal(c.key, undefined);
    assert.doesNotMatch(JSON.stringify(c.env), /dummy-(primary|secondary)/);
  } finally {
    cleanup(c);
  }
  const seen: string[][] = [];
  const gemini = createGeminiAdapter({
    clientFactory: (key) => ({
      async listModels() {
        return [];
      },
      async generateContentStream(req) {
        seen.push([key, req.model]);
        return (async function* () {
          yield {
            text: seen.length === 1 ? '{"jobs":[1]}' : primary + " " + secondary,
          };
        })();
      },
    }),
  });
  const db = new Store(":memory:");
  const engine = new Engine(db, { ...registry, "gemini-api": gemini });
  const team: Member[] = ["gemini-api", "gemini-secondary"].map((connectionId, i) => ({
    role: i ? "custom" : "lead",
    target: { provider: "gemini-api", connectionId, modelId: "same-model" },
    paths: [],
    seconds: 5,
  }));
  await engine.execute("", "route", team);
  assert.deepEqual(seen, [
    [primary, "same-model"],
    [secondary, "same-model"],
    [primary, "same-model"],
  ]);
  assert.equal(db.sessions()[0].status, "succeeded");
  assert.doesNotMatch(JSON.stringify([db.events(), db.sessions()]), /dummy-(primary|secondary)/);
  await assert.rejects(engine.execute("", secondary, team), /秘密/);
  team[1].target.provider = "codex";
  await assert.rejects(engine.execute("", "route", team), /接続先/);
  team[1].target.connectionId = "missing";
  await assert.rejects(engine.execute("", "route", team), /接続先/);
  assert.equal(seen.length, 3);
  assert.equal(db.sessions().length, 1);
});
