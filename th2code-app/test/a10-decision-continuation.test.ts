import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { gemini } from "../adapters/gemini.ts";
import type { Member } from "../contract.ts";
import { Engine, guardExternal, isolateKey } from "../host/engine.ts";
import { Store } from "../host/store.ts";
import { triage } from "../host/triage.ts";
import { registry } from "./replay.ts";

for (const scenario of [
  "clean control",
  "clean embedded JSON",
  "escaped embedded JSON",
  "escaped nested argument",
  "with reflected keys",
  "primary split",
  "secondary split",
  "nested argument",
  "call id",
  "thought signature",
  "inline data",
]) {
  const reflected = !scenario.startsWith("clean ");
  test("A10 Decision 2 to secondary Gemini search continuation " + scenario, async (t) => {
    const dir = mkdtempSync(join(tmpdir(), "th2-continuation-"));
    const file = join(dir, "sessions.db");
    const store = new Store(file);
    const old = process.env;
    const keys = ["primary-" + randomUUID(), "secondary-" + randomUUID()];
    process.env = {
      ...old,
      GEMINI_API_KEY: keys[0],
      TH2_GEMINI_SECONDARY_KEY: keys[1],
    };
    delete process.env.GOOGLE_API_KEY;
    isolateKey();
    t.after(() => {
      store.db.close();
      isolateKey();
      process.env = old;
      rmSync(dir, { recursive: true, force: true });
    });
    store.db.exec("PRAGMA wal_autocheckpoint=0");
    const leaks: string[] = [];
    function scan(label: string, data: string | Buffer) {
      keys.forEach((key, i) => {
        if (data.includes(key)) leaks.push(label + ":" + ["primary", "secondary"][i]);
      });
    }
    const calls: string[] = [];
    const origin = "https://generativelanguage.googleapis.com";
    const task = "synthetic search";
    const doc = "reference-" + randomUUID();
    const lead: Member = {
      role: "lead",
      seconds: 10,
      paths: [],
      target: {
        provider: "gemini-api",
        connectionId: "gemini-api",
        modelId: "gemini-main",
      },
    };
    const light = {
      ...lead.target,
      connectionId: "gemini-secondary",
      modelId: "gemini-light",
    };
    t.mock.method(globalThis, "fetch", async (input: RequestInfo | URL, init?: RequestInit) => {
      const req = new Request(input, init);
      const raw = await req.text();
      const step = ["route", "document", "generate", "continue"][calls.length];
      calls.push("unexpected");
      const decision = step === "route" || step === "document";
      const url =
        origin +
        (decision ? "/v1beta/decisions" : "/v1/models/gemini-light:streamGenerateContent?alt=sse");
      if (
        !step ||
        req.method !== "POST" ||
        req.url !== url ||
        req.headers.get("x-goog-api-key") !== keys[Number(!decision)]
      )
        throw Error("wrong destination or key");
      req.headers.delete("x-goog-api-key");
      scan(step + " headers", JSON.stringify([...req.headers]));
      scan(step + " body", raw);
      if (!raw.includes(task) || raw.includes(doc) !== (step !== "route"))
        throw Error("wrong context");
      if (step === "continue" && !raw.includes("functionResponse"))
        throw Error("missing tool reply");
      calls[calls.length - 1] = step;
      if (decision)
        return Response.json({
          answers: {
            match: {
              type: "noul",
              confidence: 0.9,
              noul: step === "route" ? 0.1 : 0.9,
            },
          },
        });
      const key = keys[Number(scenario === "secondary split")];
      const split = scenario.endsWith("split");
      const embedded = JSON.stringify({ nested: [{ note: key }] }).replace(
        key,
        "\\u0070" + key.slice(1),
      );
      const call = {
        id: scenario === "call id" ? keys[1] : "s1",
        name: "search",
        args:
          scenario === "nested argument"
            ? { query: "example", details: [{ note: keys[0] }] }
            : scenario === "escaped nested argument"
              ? { query: "example", details: [{ note: embedded }] }
              : { query: "example" },
      };
      const parts =
        step === "generate"
          ? [
              {
                text: split
                  ? key.slice(12)
                  : scenario === "with reflected keys"
                    ? keys.join(" ")
                    : scenario === "escaped embedded JSON"
                      ? embedded
                      : scenario === "clean embedded JSON"
                        ? '{"note":"\\u0070ublic"}'
                        : "searching",
              },
              ...(scenario === "inline data"
                ? [
                    {
                      inlineData: {
                        mimeType: "image/png",
                        data: Buffer.from(keys[0]).toString("base64"),
                      },
                    },
                  ]
                : []),
              {
                functionCall: call,
                ...(scenario === "thought signature" ? { thoughtSignature: keys[0] } : {}),
              },
            ]
          : [{ text: "synthetic-complete" }];
      const frame = (parts: unknown[]) =>
        `data: ${JSON.stringify({ candidates: [{ content: { role: "model", parts } }], usageMetadata: { totalTokenCount: 20 } })}\r\n\r\n`;
      const prefix = step === "generate" && split ? frame([{ text: key.slice(0, 12) }]) : "";
      return new Response(prefix + frame(parts), {
        headers: { "content-type": "text/event-stream" },
      });
    });
    guardExternal(task, doc);
    const extra = await triage(
      keys[0],
      task,
      lead,
      { light, documents: [doc], media: false },
      [],
      AbortSignal.timeout(10000),
    );
    assert.deepEqual(extra.target, light);
    lead.target = extra.target;
    await new Engine(store, { ...registry, "gemini-api": gemini }).execute(
      "",
      task,
      [lead],
      undefined,
      extra,
    );
    const snapshot = JSON.stringify({
      decision: extra.summary,
      sessions: store.sessions(),
      events: store.events(),
    });
    const proof = join(dir, "audit.json");
    writeFileSync(proof, snapshot);
    for (const table of ["sessions", "runs", "events", "outbox", "approvals"])
      scan(table, JSON.stringify(store.db.prepare("SELECT * FROM " + table).all()));
    for (const path of [proof, file + "-wal", file + "-shm"]) {
      const bytes = readFileSync(path);
      assert.ok(bytes.length > 0);
      scan(path === proof ? "audit" : path.slice(-3), bytes);
    }
    store.db.exec("PRAGMA wal_checkpoint(TRUNCATE)");
    const bytes = readFileSync(file);
    assert.ok(bytes.includes(task) && snapshot.includes(task));
    scan("database", bytes);
    const status = store.sessions()[0].status;
    assert.deepEqual(leaks, []);
    assert.deepEqual(
      calls,
      reflected ? ["route", "document", "generate"] : ["route", "document", "generate", "continue"],
    );
    if (reflected) {
      assert.equal(status, "failed");
      assert.ok(
        store
          .events()
          .some((e) => e.kind === "failed" && e.text.includes("秘密値が含まれています")),
      );
    } else {
      assert.equal(status, "succeeded");
      assert.ok(snapshot.includes("synthetic-complete"));
    }
  });
}
