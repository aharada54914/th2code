import * as NodeAssert from "node:assert/strict";
import * as NodeChildProcess from "node:child_process";
import * as NodeEvents from "node:events";
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import * as NodeReadline from "node:readline";
import * as NodeTest from "node:test";
import { buildSync } from "esbuild";
import { Store } from "../host/store.ts";

const root = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "th2-sidecar-"));
const bundle = NodePath.join(root, "sidecar.cjs");
NodeTest.after(() => NodeFS.rmSync(root, { recursive: true, force: true }));
buildSync({
  entryPoints: [NodePath.join(import.meta.dirname, "../host/sidecar.ts")],
  bundle: true,
  platform: "node",
  format: "cjs",
  define: { TEST_PROJECT: '""', "import.meta.dirname": "__dirname" },
  outfile: bundle,
});

function launch(profile: string, timeout = 10000) {
  const child = NodeChildProcess.spawn(process.execPath, [bundle, profile], {
    env: {
      HOME: root,
      USERPROFILE: root,
      SystemRoot: process.env.SystemRoot,
      GEMINI_API_KEY: "primary-canary",
      TH2_GEMINI_SECONDARY_KEY: "secondary-canary",
    },
    cwd: root,
    timeout,
  });
  const exit = NodeEvents.EventEmitter.once(child, "close");
  const lines = NodeReadline.createInterface({ input: child.stdout })[Symbol.asyncIterator]();
  return {
    child,
    exit,
    send: (frame: object) => child.stdin.write(JSON.stringify(frame) + "\n"),
    async next() {
      const line = await lines.next();
      NodeAssert.ok(!line.done, "sidecar closed without a reply");
      NodeAssert.doesNotMatch(line.value, /primary-canary|secondary-canary/);
      return JSON.parse(line.value);
    },
  };
}

NodeTest.test(
  "dialog replies stay separate from requests and allow concurrent state and stop",
  async () => {
    const { send, next, exit } = launch(NodePath.join(root, "dialogs"));
    send({ id: 1, raw: { type: "project" } });
    const picker = await next();
    NodeAssert.equal(picker.kind, "folder");
    send({ id: 2, raw: { type: "state" }, action: null, audio: null });
    const initial = await next();
    NodeAssert.equal(initial.id, 2);
    NodeAssert.equal(initial.result.project, "");
    NodeAssert.equal(initial.result.health["gemini-secondary"], "未確認");
    send({ dialog: picker.dialog, paths: [root], confirmed: false });
    const selected = await next();
    NodeAssert.equal(selected.id, 1);
    NodeAssert.equal(selected.result.project, root);

    send({ id: 3, raw: { type: "setDesktopOptIn", source: "localdive", enabled: true } });
    NodeAssert.equal((await next()).result.desktopOptIn.localdive, true);
    send({ id: 4, raw: { type: "desktop", task: "offline test", dryRun: false } });
    const file = await next();
    NodeAssert.equal(file.kind, "file");
    send({ dialog: file.dialog, paths: [bundle], confirmed: false });
    const prompt = await next();
    NodeAssert.equal(prompt.kind, "confirm");
    NodeAssert.equal(prompt.detail, "offline test\n" + bundle);
    send({ id: 5, raw: { type: "stopDesktop" } });
    NodeAssert.equal((await next()).result.desktop, "停止済み");
    send({ dialog: prompt.dialog, paths: [], confirmed: true });
    const stopped = await next();
    NodeAssert.equal(stopped.id, 4);
    NodeAssert.equal(stopped.result.desktop, "停止済み");

    send({ id: 6, raw: { type: "project" } });
    NodeAssert.equal((await next()).kind, "folder");
    send({ shutdown: true });
    NodeAssert.deepEqual(await exit, [0, null]);
  },
);

NodeTest.test("strict request and command shapes, voice and EOF", async () => {
  const { child, send, next, exit } = launch(NodePath.join(root, "voice"));
  for (const frame of [
    { raw: { type: "state", "primary-canary": true } },
    { raw: { type: "state" }, action: "startVoice" },
    { raw: null, action: "transcribe", audio: "invalid" },
    { raw: null, action: "transcribe", audio: "YWJj" },
    { raw: null, action: "cancelVoice", audio: "YWJj" },
    { raw: { type: "desktop", task: "offline test", dryRun: false } },
    { raw: { type: "project" }, dialogResult: [root] },
  ]) {
    send({ id: 1, ...frame });
    NodeAssert.equal(typeof (await next()).error, "string");
  }
  send({ id: 2, raw: null, action: "cancelVoice" });
  NodeAssert.deepEqual(await next(), { id: 2, result: null });
  child.stdin.end();
  NodeAssert.deepEqual(await exit, [0, null]);
});

NodeTest.test("exclude competing profile opens and release the lock even on crash", async () => {
  const profile = NodePath.join(root, "exclusive");
  const first = launch(profile);
  first.send({ id: 1, raw: { type: "project" } });
  first.send({ dialog: (await first.next()).dialog, paths: [root], confirmed: false });
  NodeAssert.equal((await first.next()).result.project, root);
  const blocked = launch(profile);
  NodeAssert.deepEqual(await blocked.exit, [1, null]);
  first.child.kill("SIGKILL");
  await first.exit;
  const restarted = launch(profile);
  restarted.send({ id: 1, raw: { type: "state" } });
  NodeAssert.equal((await restarted.next()).result.project, root);
  restarted.child.stdin.end();
  NodeAssert.deepEqual(await restarted.exit, [0, null]);
});

NodeTest.test("reject oversized unterminated frames before EOF", async () => {
  const { child, exit } = launch(NodePath.join(root, "limit"));
  child.stdin.write(Buffer.alloc(4 * 1024 * 1024 + 1, 32));
  NodeAssert.deepEqual(await exit, [1, null]);
});

NodeTest.test(
  "large state streams bounded frames without splitting emoji or losing the following reply",
  async () => {
    const profile = NodePath.join(root, "large");
    NodeFS.mkdirSync(profile);
    const store = new Store(NodePath.join(profile, "sessions.db"));
    const text = "あ".repeat(64000);
    // Place a surrogate pair across the first 4 Mi UTF-16 boundary.
    let offset = '{"id":1,"result":{"sessions":[],"events":['.length;
    let special = "";
    let index = -1;
    store.tx(() => {
      for (let i = 0; i < 350; i++) {
        const event = { sessionId: "s", agent: 0, seq: i + 1, kind: "out", text: "" };
        const empty = JSON.stringify(event).length;
        const at = 4 * 1024 * 1024 - 1 - (offset + empty - 2);
        if (at >= 0 && at < text.length - 4) {
          special = text.slice(0, at) + '🙂"\n' + text.slice(at + 4);
          index = i;
        }
        store.event("s", 0, "out", i === index ? special : text);
        offset += empty + text.length + 1;
      }
    });
    store.db.close();
    NodeAssert.notEqual(index, -1);
    const { child, next, exit } = launch(profile, 30000);
    child.stdin.end(
      '{"id":1,"raw":{"type":"state"}}\n{"id":2,"raw":null,"action":"cancelVoice"}\n',
    );
    const chunks: string[] = [];
    for (;;) {
      const frame = await next();
      NodeAssert.equal(frame.id, 1);
      NodeAssert.ok(frame.chunk.length > 0 && frame.chunk.length <= 4 * 1024 * 1024);
      NodeAssert.ok(frame.chunk.isWellFormed());
      NodeAssert.ok(Buffer.byteLength(JSON.stringify(frame)) < 64 * 1024 * 1024);
      chunks.push(frame.chunk);
      if (frame.last) break;
    }
    NodeAssert.equal(chunks[0].length, 4 * 1024 * 1024 - 1);
    NodeAssert.ok(chunks[1].startsWith("🙂"));
    const snapshot = JSON.parse(chunks.join(""));
    NodeAssert.equal(snapshot.id, 1);
    NodeAssert.equal(snapshot.result.events.length, 350);
    for (const [i, event] of snapshot.result.events.entries())
      NodeAssert.ok(event.text === (i === index ? special : text));
    NodeAssert.deepEqual(await next(), { id: 2, result: null });
    NodeAssert.deepEqual(await exit, [0, null]);
  },
);
