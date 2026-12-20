import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { test } from "node:test";
import { gemini } from "../adapters/gemini.ts";
import type { Member } from "../contract.ts";
import { cleanup, context, Engine, isolateKey } from "../host/engine.ts";
import { Store } from "../host/store.ts";
import { registry } from "./replay.ts";

test("A10 Gemini SDK binds each key only to its own discovery and inference requests", async (t) => {
  const primary = `dummyP${randomUUID()}`;
  const secondary = `dummyS${randomUUID()}`;
  delete process.env.GOOGLE_API_KEY;
  process.env.GEMINI_API_KEY = primary;
  process.env.TH2_GEMINI_SECONDARY_KEY = secondary;
  isolateKey();
  const db = new Store(":memory:");
  t.after(() => {
    db.db.close();
    isolateKey();
  });
  const engine = new Engine(db, { ...registry, "gemini-api": gemini });
  const connections = ["gemini-api", "gemini-secondary"];
  const plans = [
    ["P", "list"],
    ["S", "list"],
    ["P", "plan"],
    ["S", "echo"],
    ["P", "summary"],
    ["S", "plan"],
    ["P", "error"],
  ] as const;
  const noKey = (text: string) => !text.includes(primary) && !text.includes(secondary);
  // Record verdicts, never raw credentials. Check outside fetch so Engine cannot
  // swallow assertion failures during the intentional 401.
  const verdicts: boolean[] = [];
  const transport = t.mock.method(
    globalThis,
    "fetch",
    async (input: RequestInfo | URL, init?: RequestInit) => {
      const req = new Request(input, init);
      const [slot, step] = plans[verdicts.length];
      const expected = slot === "P" ? primary : secondary;
      const body = await req.text();
      const url = "https://generativelanguage.googleapis.com/v1/models";
      const list = step === "list";
      const destination = list ? url : `${url}/gemini-${slot}:streamGenerateContent?alt=sse`;
      const key = req.headers.get("x-goog-api-key");
      req.headers.delete("x-goog-api-key");
      verdicts.push(
        req.url === destination &&
          req.method === (list ? "GET" : "POST") &&
          key === expected &&
          noKey(JSON.stringify([...req.headers])) &&
          noKey(body) &&
          (!list || body === "") &&
          (step !== "summary" || body.includes("echo [secret] [secret]")),
      );
      if (list)
        return Response.json({
          models: [
            {
              name: `models/gemini-${slot}`,
              supportedGenerationMethods: ["generateContent"],
            },
          ],
        });
      if (step === "error")
        return Response.json(
          { error: { code: 401, message: `denied ${primary} ${secondary}` } },
          { status: 401 },
        );
      const text =
        step === "plan"
          ? '{"jobs":[1]}'
          : step === "echo"
            ? `echo ${secondary} ${primary}`
            : "done";
      const data = {
        candidates: [
          {
            content: { role: "model", parts: [{ text }] },
            finishReason: "STOP",
          },
        ],
      };
      return new Response(`data: ${JSON.stringify(data)}\r\n\r\n`, {
        headers: { "content-type": "text/event-stream" },
      });
    },
  );
  const models: string[] = [];
  for (const connection of connections) {
    const c = context("gemini-api", AbortSignal.timeout(5000), connection);
    try {
      const [model] = await gemini.models(c);
      models.push(model);
    } finally {
      cleanup(c);
    }
  }
  for (const order of [
    [0, 1],
    [1, 0],
  ]) {
    const team: Member[] = order.map((id, i) => ({
      role: i ? "custom" : "lead",
      target: {
        provider: "gemini-api",
        connectionId: connections[id],
        modelId: models[id],
      },
      paths: [],
      seconds: 5,
    }));
    await engine.execute("", "SDK routing", team);
  }
  assert.equal(transport.mock.callCount(), plans.length);
  assert.deepEqual(
    verdicts,
    plans.map(() => true),
  );
  assert.deepEqual(
    db.sessions().map((s) => s.status),
    ["failed", "succeeded"],
  );
  assert.ok(
    db.events().some((e) => e.kind === "failed" && e.text.includes("denied [REDACTED] [secret]")),
  );
  assert.ok(noKey(JSON.stringify(db.events())));
});
