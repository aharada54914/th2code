import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { test, type TestContext } from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath, pathToFileURL } from "node:url";
import { compileFunction } from "node:vm";
import { buildSync } from "esbuild";
import type { State, Context } from "../contract.ts";

// Use the production main entry (including both SDK clients and the real IPC
// handler). Only the window, file chooser and fetch transport are synthetic.
function mainBundle(mockProbe: boolean) {
  return buildSync({
    entryPoints: [join(dirname(fileURLToPath(import.meta.url)), "../host/main.ts")],
    platform: "node",
    format: "cjs",
    bundle: true,
    write: false,
    external: mockProbe ? ["electron", "./providers.ts"] : ["electron"],
    define: { "import.meta.dirname": "__dirname", TEST_PROJECT: '""' },
  }).outputFiles[0].text;
}
const bundle = mainBundle(false);
const base = "https://generativelanguage.googleapis.com";
const primary = {
  provider: "gemini-api",
  connectionId: "gemini-api",
  modelId: "gemini-primary",
};
const light = {
  ...primary,
  connectionId: "gemini-secondary",
  modelId: "gemini-light",
};
const start = {
  type: "start",
  task: "synthetic inspection",
  members: [{ role: "lead", target: primary, paths: [], seconds: 5 }],
  decision: {
    light,
    documents: ["accepted-document", "excluded-document"],
    media: false,
  },
};
async function fixture(t: TestContext, mockProbe = false) {
  const root = mkdtempSync(join(tmpdir(), "th2-a10-"));
  const pdf = join(root, "synthetic.pdf"),
    file = join(root, "sessions.db");
  // Keep simulated effort values within the host's 16-letter wire format.
  const token = () =>
    randomUUID()
      .replace(/[^a-f]/g, "")
      .padEnd(14, "x")
      .slice(0, 14);
  const keys = mockProbe ? [token(), token()] : ["A" + randomUUID(), "B" + randomUUID()];
  const oldEnv = process.env;
  let db: DatabaseSync | undefined;
  t.after(() => {
    process.env = oldEnv;
    db?.close();
    rmSync(root, { recursive: true, force: true });
  });
  process.env = {
    ...oldEnv,
    GEMINI_API_KEY: keys[0],
    TH2_GEMINI_SECONDARY_KEY: keys[1],
  };
  delete process.env.GOOGLE_API_KEY;
  const clean = (value: string | Buffer) => !keys.some((k) => value.includes(k));
  const seen: string[] = [];
  let safeProbe = false;
  let denied = false,
    echoModel = false;
  t.mock.method(globalThis, "fetch", async (input: RequestInfo | URL, init?: RequestInit) => {
    const req = new Request(input, init);
    const raw = await req.text();
    const slot = keys.indexOf(req.headers.get("x-goog-api-key") ?? "");
    req.headers.delete("x-goog-api-key");
    const safe =
      slot >= 0 && clean(raw) && clean(req.url) && clean(JSON.stringify([...req.headers]));
    // Only save labels. A swallowed error or unexpected SDK retry still fails the test.
    seen.push("unexpected");
    if (!safe) throw Error("unsafe SDK request");
    if (req.url === base + "/v1/models" && req.method === "GET" && !raw) {
      seen[seen.length - 1] = "list" + slot;
      const id = echoModel ? "gemini-" + keys[slot] : [primary, light][slot].modelId;
      return Response.json({
        models: [
          {
            name: "models/" + id,
            supportedGenerationMethods: ["generateContent"],
          },
        ],
      });
    }
    if (
      req.url === base + "/v1beta/decisions" &&
      req.method === "POST" &&
      slot === 0 &&
      req.redirect === "error"
    ) {
      const data = JSON.parse(raw);
      const second = data.input[1];
      if (data.model !== "gemini-decision-2" || data.input[0].text !== "Task: " + start.task)
        throw Error("bad decision request");
      const step = second
        ? start.decision.documents.findIndex((d) => second.text === "Candidate: " + d)
        : -2;
      if (step === -1) throw Error("bad candidate");
      seen[seen.length - 1] = denied ? "denied" : step === -2 ? "route" : "doc" + step;
      if (denied)
        return Response.json({ error: { code: 401, message: keys.join(" ") } }, { status: 401 });
      return Response.json({
        answers: {
          match: {
            type: "noul",
            confidence: 0.9,
            noul: step === 0 ? 0.9 : 0.1,
          },
        },
      });
    }
    if (
      req.url === base + "/v1/models/gemini-light:streamGenerateContent?alt=sse" &&
      req.method === "POST" &&
      slot === 1 &&
      raw.includes(start.decision.documents[0]) &&
      !raw.includes(start.decision.documents[1])
    ) {
      seen[seen.length - 1] = "generate1";
      const text = "redaction-check " + keys.join(" ");
      const chunk = {
        candidates: [
          {
            content: { role: "model", parts: [{ text }] },
            finishReason: "STOP",
          },
        ],
      };
      return new Response("data: " + JSON.stringify(chunk) + "\r\n\r\n", {
        headers: { "content-type": "text/event-stream" },
      });
    }
    throw Error("unexpected SDK destination");
  });
  const noop = () => {};
  const frame = { url: pathToFileURL(join(root, "index.html")).href };
  const sender = { mainFrame: frame, setWindowOpenHandler: noop, on: noop };
  let handler!: (event: unknown, raw: unknown) => Promise<State>;
  let ready!: Promise<void>;
  const electron = {
    app: {
      on: noop,
      enableSandbox: noop,
      requestSingleInstanceLock: () => true,
      getPath: () => root,
      commandLine: {
        hasSwitch: () => false,
        getSwitchValue: () => "",
        appendSwitch: noop,
        removeSwitch: noop,
      },
      whenReady: () => ({
        then: (init: () => Promise<void>) => {
          ready = init();
        },
      }),
    },
    BrowserWindow: class {
      webContents = sender;
      on = noop;
      loadFile = noop;
    },
    session: {
      defaultSession: {
        setPermissionRequestHandler: noop,
        setPermissionCheckHandler: noop,
        webRequest: { onBeforeRequest: noop },
      },
    },
    dialog: { showOpenDialog: async () => ({ filePaths: [pdf] }) },
    ipcMain: {
      handle: (name: string, fn: typeof handler) => {
        assert.equal(name, "th2");
        handler = fn;
      },
    },
  };
  const require = createRequire(import.meta.url);
  const sqlite = {
    ...require("node:sqlite"),
    DatabaseSync: class extends DatabaseSync {
      constructor(path: string) {
        super(path);
        db = this;
      }
    },
  };
  const probes: string[] = [];
  const fakeRegistry = {
    registry: {
      codex: {
        async models(c: Context) {
          probes.push("effort");
          c.reportEfforts?.("safe-model", safeProbe ? ["high"] : ["high", ...keys]);
          return ["safe-model"];
        },
      },
      "claude-code": {
        async models() {
          probes.push("error");
          throw Error(safeProbe ? "synthetic error" : "synthetic " + keys.join(" "));
        },
      },
    },
  };
  compileFunction(mockProbe ? mainBundle(true) : bundle, [
    "require",
    "__dirname",
    "__filename",
    "module",
    "exports",
  ])(
    (id: string) =>
      mockProbe && id.endsWith("providers.ts")
        ? fakeRegistry
        : id === "electron"
          ? electron
          : id === "node:sqlite"
            ? sqlite
            : require(id),
    root,
    join(root, "main.cjs"),
    { exports: {} },
    {},
  );
  await ready;
  assert.ok(db);

  const send = (raw: unknown) => handler({ sender, senderFrame: frame }, raw);
  const probe = (connectionId: string) =>
    send({ type: "probe", provider: "gemini-api", connectionId });
  return {
    safeProbe: () => {
      safeProbe = true;
    },
    probes,
    db,
    keys,
    pdf,
    root,
    file,
    send,
    probe,
    seen,
    clean,
    deny: () => {
      denied = true;
    },
    echo: () => {
      echoModel = true;
    },
  };
}

test("A10 Decision 2 IPC rejects both credentials before routing and isolates a secondary-model handoff on disk", async (t) => {
  const f = await fixture(t);
  const { db, keys, clean, seen, send } = f;
  db.exec("PRAGMA wal_autocheckpoint=0");
  for (const target of [primary, light]) {
    const state = await f.probe(target.connectionId);
    assert.ok(clean(JSON.stringify(state)));
  }
  const forbidden = (e: unknown) => e instanceof Error && e.message === "秘密値が含まれています";
  for (const key of keys) {
    await assert.rejects(send({ ...start, task: "task " + key }), forbidden);
    await assert.rejects(
      send({
        ...start,
        decision: { ...start.decision, documents: ["safe", "document " + key] },
      }),
      forbidden,
    );
    writeFileSync(
      f.pdf,
      Buffer.concat([Buffer.from("%PDF-1.4\n\0" + key), Buffer.from([0xff, 0])]),
    );
    assert.ok(!clean(readFileSync(f.pdf)));
    await assert.rejects(
      send({ ...start, decision: { documents: ["safe"], media: true } }),
      forbidden,
    );
    rmSync(f.pdf);
  }
  assert.deepEqual(seen, ["list0", "list1"]);
  assert.equal((await send({ type: "state" })).sessions.length, 0);
  let state = await send(start);
  for (let i = 0; i < 200 && state.sessions[0]?.status === "running"; i++) {
    assert.ok(clean(JSON.stringify(state)));
    await delay(10);
    state = await send({ type: "state" });
  }
  assert.equal(state.sessions[0]?.status, "succeeded");
  assert.ok(state.decision?.includes("gemini-secondary / gemini-light"));
  assert.ok(clean(JSON.stringify(state)));
  assert.deepEqual(seen, ["list0", "list1", "route", "doc0", "doc1", "generate1"]);
  f.deny();
  await assert.rejects(
    send(start),
    (e) => e instanceof Error && e.message === "Decision 2 への接続または判定に失敗しました",
  );
  assert.deepEqual(seen, ["list0", "list1", "route", "doc0", "doc1", "generate1", "denied"]);
  state = await send({ type: "state" });
  assert.equal(state.sessions.length, 1);
  assert.equal(state.decision, "判定中止・本実行なし");
  const safe = (data: Buffer | string) =>
    clean(data) && start.decision.documents.every((d) => !data.includes(d));
  const marker = "redaction-check";
  assert.ok(state.events.some((e) => e.kind === "succeeded" && e.text.startsWith(marker)));
  const snapshot = JSON.stringify(state);
  assert.ok(safe(snapshot));
  const proof = join(f.root, "ui.json");
  writeFileSync(proof, snapshot);
  for (const table of ["sessions", "runs", "events", "outbox", "approvals"])
    assert.ok(safe(JSON.stringify(db.prepare("SELECT * FROM " + table).all())));
  function scan(path: string, expectMarker = true) {
    const bytes = readFileSync(path);
    assert.ok(bytes.length > 0 && safe(bytes));
    if (expectMarker) assert.ok(bytes.includes(marker));
  }
  scan(proof);
  scan(f.file + "-wal");
  scan(f.file + "-shm", false);
  db.exec("PRAGMA wal_checkpoint(TRUNCATE)");
  scan(f.file);
});

test("A10 model discovery must not expose a reflected credential to the Decision 2 picker", async (t) => {
  const f = await fixture(t);
  f.echo();
  const checks: boolean[] = [];
  for (const target of [primary, light]) {
    const state = await f.probe(target.connectionId);
    checks.push(f.clean(JSON.stringify(state)));
    assert.ok(state.models[target.connectionId as "gemini-api" | "gemini-secondary"]?.length === 0);
  }
  assert.deepEqual(f.seen, ["list0", "list1"]);
  assert.deepEqual(checks, [true, true]);
});

// Simulate untrusted adapter responses, not an actual CLI or provider login.
test("A10 probe metadata must keep reflected keys out of effort lists and error status", async (t) => {
  const f = await fixture(t, true);
  const out: boolean[] = [];
  for (const provider of ["codex", "claude-code"] as const) {
    const state = await f.send({ type: "probe", provider });
    out.push(f.clean(JSON.stringify(state)));
    assert.equal(state.models[provider].length, 0);
  }
  assert.deepEqual(f.probes, ["effort", "error"]);
  assert.equal(f.seen.length, 0);
  assert.deepEqual(out, [true, true]);
  f.safeProbe();
  const good = await f.send({ type: "probe", provider: "codex" });
  assert.deepEqual(good.models.codex, ["safe-model"]);
  assert.deepEqual(good.efforts?.codex?.["safe-model"], ["high"]);
  const error = await f.send({ type: "probe", provider: "claude-code" });
  assert.ok(error.health["claude-code"].includes("synthetic error"));
  assert.deepEqual(f.probes, ["effort", "error", "effort", "error"]);
  assert.equal(f.seen.length, 0);
});
