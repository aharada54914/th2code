import { test } from "node:test";
import assert from "node:assert/strict";
import { score } from "../adapters/decision.ts";

test("Decision 2 uses the official SDK with fixed destination, one request and P(true)", async (t) => {
  const requests: Request[] = [];
  const key = "dummy-secret-decisions";
  const original = globalThis.fetch;
  t.after(() => {
    globalThis.fetch = original;
  });
  let status = 200;
  let body: unknown = {
    answers: { match: { type: "noul", confidence: 0.9, noul: 0.1 } },
  };
  globalThis.fetch = async (input, init) => {
    requests.push(new Request(input, init));
    return Response.json(body, { status });
  };
  const task = "inspect";
  const signal = AbortSignal.timeout(10000);
  const route = { mode: "route", task } as const;
  const all = [
    route,
    { mode: "rag", task, data: "document text" },
    ...["image/png", "application/pdf", "audio/wav", "video/mp4"].map((mime) => ({
      mode: "media" as const,
      task,
      mime,
      data: "YQ==",
    })),
  ] as const;
  for (const input of all) {
    assert.equal(await score(key, input, signal), 0.1);
    const req = requests.pop()!;
    assert.equal(req.url, "https://generativelanguage.googleapis.com/v1beta/decisions");
    assert.equal(req.method, "POST");
    assert.equal(req.headers.get("x-goog-api-key"), key);
    assert.equal(req.redirect, "error");
    const payload = await req.json();
    assert.ok(!JSON.stringify(payload).includes(key));
    assert.equal(payload.model, "gemini-decision-2");
    assert.equal(payload.questions.match.type, "noul");
    assert.equal(payload.input[0].text, "Task: inspect");
    if (input.mode === "media")
      assert.deepEqual(payload.input[1], {
        type: input.mime === "application/pdf" ? "document" : input.mime.split("/")[0],
        mime_type: input.mime,
        data: input.data,
      });
    if (input.mode === "rag") assert.equal(payload.input[1].text, "Candidate: document text");
    if (input.mode === "route") assert.equal(payload.input.length, 1);
  }
  for (const input of [
    { ...route, task: key },
    { ...route, data: "unexpected" },
    { ...route, task: "" },
    { mode: "rag", task, data: "x".repeat(128001) },
    { mode: "media", task, mime: "text/html", data: "aA==" },
    { mode: "media", task, mime: "image/png", data: "https://example.org" },
  ] as const)
    await assert.rejects(score(key, input, signal));
  await assert.rejects(
    score(
      key,
      {
        mode: "media",
        task,
        mime: "application/pdf",
        data: Buffer.from(key).toString("base64"),
      },
      signal,
    ),
  );
  await assert.rejects(score("", route, signal));
  await assert.rejects(score(key, route, AbortSignal.abort()), {
    name: "AbortError",
  });
  assert.equal(requests.length, 0);
  for (const noul of [-1, 1.01, "0.1", null]) {
    body = { answers: { match: { type: "noul", noul, confidence: 0.9 } } };
    await assert.rejects(score(key, route, signal));
  }
  assert.equal(requests.length, 4);
  status = 429;
  body = { error: { message: key } };
  await assert.rejects(
    score(key, route, signal),
    (e) => e instanceof Error && !e.message.includes(key),
  );
  assert.equal(requests.length, 5);
});

test(
  "Decision 2 propagates cancellation to the SDK request",
  {
    timeout: 2000,
  },
  async (t) => {
    const original = globalThis.fetch;
    t.after(() => {
      globalThis.fetch = original;
    });
    const cancel = new AbortController();
    let count = 0,
      observed = false;
    globalThis.fetch = async (input, init) => {
      count++;
      const req = new Request(input, init);
      cancel.abort();
      observed = req.signal.aborted;
      req.signal.throwIfAborted();
      throw Error("signal was not propagated");
    };
    await assert.rejects(score("dummy-secret", { mode: "route", task: "read" }, cancel.signal), {
      name: "AbortError",
    });
    assert.equal(count, 1);
    assert.ok(observed);
  },
);
