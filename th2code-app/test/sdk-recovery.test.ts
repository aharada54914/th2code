import { test } from "node:test";
import assert from "node:assert/strict";
import { setTimeout as delay } from "node:timers/promises";
import { Engine, isolateKey } from "../host/engine.ts";
import { Store } from "../host/store.ts";
import { gemini } from "../adapters/gemini.ts";
import { registry } from "./replay.ts";
import type { Member } from "../contract.ts";

for (const fault of [401, 429, "malformed"] as const) {
  test(
    "A03 A09 SDK selective retry on " + fault,
    {
      timeout: 10000,
    },
    async (t) => {
      const original = globalThis.fetch;
      t.after(() => {
        globalThis.fetch = original;
      });
      const primary = "dummy-main-9273",
        secondary = "dummy-other-9263";
      process.env.GEMINI_API_KEY = primary;
      process.env.TH2_GEMINI_SECONDARY_KEY = secondary;
      isolateKey();
      const requests: { key: string | null; path: string; body: string }[] = [];
      globalThis.fetch = async (input, init) => {
        const req = new Request(input, init);
        const url = new URL(req.url);
        assert.equal(url.origin, "https://generativelanguage.googleapis.com");
        const key = req.headers.get("x-goog-api-key");
        requests.push({ key, path: url.pathname, body: await req.text() });
        const headers = { "content-type": "text/event-stream" };
        if (key === secondary && requests.filter((r) => r.key === secondary).length === 1) {
          if (fault === "malformed") return new Response("data: {broken}\r\n\r\n", { headers });
          return Response.json(
            { error: { code: fault, message: "fixture " + secondary } },
            { status: fault },
          );
        }
        const text =
          requests.length === 1
            ? '{"jobs":[1,2]}'
            : key === secondary
              ? "recovered-second"
              : requests.length === 5
                ? "summary"
                : "keep-first";
        const result = {
          candidates: [
            {
              content: { role: "model", parts: [{ text }] },
              finishReason: "STOP",
            },
          ],
        };
        return new Response("data: " + JSON.stringify(result) + "\r\n\r\n", {
          headers,
        });
      };
      const store = new Store(":memory:");
      const engine = new Engine(store, { ...registry, "gemini-api": gemini }, 2500);
      const team: Member[] = [0, 1, 2].map((i) => ({
        role: i ? "custom" : "lead",
        paths: [],
        seconds: 5,
        target: {
          provider: "gemini-api",
          connectionId: i === 2 ? "gemini-secondary" : "gemini-api",
          modelId: i ? "gemini-child" : "gemini-parent",
        },
      }));
      const run = engine.execute("", "sdk retry test", team, {
        maxRuns: 5,
        maxTurns: 5,
        maxSeconds: 25,
      });
      const until = Date.now() + 2000;
      while (!engine.retries.size && Date.now() < until) await delay(5);
      const ids = [...engine.retries.keys()];
      for (const id of ids) engine.decideRetry(id, true);
      await run;
      assert.equal(ids.length, 1);
      assert.equal(
        store.sessions()[0].status,
        "succeeded",
        JSON.stringify(store.events().slice(-3)),
      );
      assert.equal(requests.length, 5);
      assert.deepEqual(
        requests.map((r) => r.key),
        [primary, primary, secondary, secondary, primary],
      );
      for (const [i, r] of requests.entries()) {
        assert.equal(
          r.path,
          "/v1/models/gemini-" +
            (i === 0 || i === 4 ? "parent" : "child") +
            ":streamGenerateContent",
        );
        assert.doesNotMatch(r.body, /dummy-(main|other)/);
      }
      assert.match(requests[4].body, /keep-first/);
      assert.match(requests[4].body, /recovered-second/);
      assert.doesNotMatch(JSON.stringify([store.events(), store.sessions()]), /dummy-(main|other)/);
      assert.equal(engine.retries.size + engine.pending.size + engine.active.size, 0);
    },
  );
}
