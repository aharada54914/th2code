import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { createGeminiAdapter } from "../adapters/gemini.ts";
import type { Member } from "../contract.ts";
import { Engine, isolateKey } from "../host/engine.ts";
import { Store } from "../host/store.ts";
import { registry } from "./replay.ts";

test("A10 disk store, live WAL and audit evidence redact both Gemini keys", async (t) => {
  const project = mkdtempSync(join(tmpdir(), "th2-disk-"));
  const file = join(project, "store.sqlite");
  const primary = `dummyP${randomUUID()}`;
  const secondary = `dummyS${randomUUID()}`;
  const check = (data: Buffer | string) => {
    if (data.includes(primary) || data.includes(secondary))
      throw Error("plaintext canary detected");
  };
  // Exercise the same binary reader with each key before inspecting real output.
  const control = join(project, "control");
  const scan = (path: string) => {
    const bytes = readFileSync(path);
    check(bytes);
    return bytes;
  };
  process.env.GEMINI_API_KEY = primary;
  process.env.TH2_GEMINI_SECONDARY_KEY = secondary;
  isolateKey();
  const fetch = t.mock.method(globalThis, "fetch", async () => {
    throw Error("network disabled");
  });
  let store: Store | undefined;
  try {
    for (const key of [primary, secondary]) {
      writeFileSync(control, Buffer.from(`\0${key}\0`));
      assert.throws(() => scan(control), /plaintext canary detected/);
    }
    rmSync(control);
    const db = new Store(file);
    store = db;
    db.db.exec("PRAGMA wal_autocheckpoint=0");
    const routes: string[] = [];
    const bodies: string[] = [];
    let fail = false;
    const gemini = createGeminiAdapter({
      clientFactory: (key) => ({
        async listModels() {
          return [];
        },
        async generateContentStream({ abortSignal: _, ...payload }) {
          routes.push(key === primary ? "P" : key === secondary ? "S" : "?");
          bodies.push(JSON.stringify(payload));
          if (key === secondary && fail) throw Error(`401 own=${secondary} other=${primary}`);
          const text =
            key === secondary
              ? `echo ${secondary} ${primary}`
              : routes.length === 3
                ? "done"
                : '{"jobs":[1]}';
          return (async function* () {
            yield { text };
          })();
        },
      }),
    });
    const engine = new Engine(db, { ...registry, "gemini-api": gemini });
    const team: Member[] = ["gemini-api", "gemini-secondary"].map((connectionId, i) => ({
      role: i ? "custom" : "lead",
      target: { provider: "gemini-api", connectionId, modelId: "m" },
      paths: [],
      seconds: 5,
    }));
    for (const status of ["succeeded", "failed"]) {
      fail = status === "failed";
      await engine.execute(project, `disk-${status}`, team);
      for (const body of bodies) check(body);
      const sessions = db.sessions();
      const events = db.events();
      const [current] = sessions;
      assert.equal(current.status, status);
      const marker = fail ? "401 own=[REDACTED] other=[secret]" : "echo [secret] [secret]";
      assert.ok(
        events.some(
          (e) =>
            e.sessionId === current.id &&
            e.agent === 1 &&
            e.kind === status &&
            e.text.includes(marker),
        ),
      );
      for (const table of ["sessions", "events", "runs", "outbox", "approvals"])
        check(JSON.stringify(db.db.prepare(`SELECT * FROM ${table}`).all()));
      // Test-only evidence snapshot of the session and audit data exposed to the UI.
      const evidence = join(project, `${status}.json`);
      writeFileSync(evidence, JSON.stringify({ sessions, events }));
      assert.ok(scan(evidence).includes(marker));
      assert.ok(scan(`${file}-wal`).includes(marker));
      scan(`${file}-shm`);
      db.db.exec("PRAGMA wal_checkpoint(TRUNCATE)");
      assert.ok(scan(file).includes(marker));
    }
    assert.deepEqual(routes, ["P", "S", "P", "P", "S"]);
    assert.ok(bodies[2].includes("echo [secret] [secret]"));
    assert.equal(fetch.mock.callCount(), 0);
  } finally {
    store?.db.close();
    isolateKey();
    rmSync(project, { recursive: true, force: true });
  }
});
