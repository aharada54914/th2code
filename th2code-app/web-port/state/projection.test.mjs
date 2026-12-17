import * as NodeAssert from "node:assert/strict";
import * as NodeModule from "node:module";

const assert = NodeAssert.default;
const { createRequire, registerHooks } = NodeModule;

const { test } = process.env.VITEST ? await import("vite-plus/test") : await import("node:test");

const web = new URL("../../../apps/web/package.json", import.meta.url);
const DateTime = createRequire(web)("effect/DateTime");

function loadProjection() {
  // Vitest's module runner bypasses Node resolution hooks for dynamic imports.
  const hooks = registerHooks({
    resolve(name, context, next) {
      if (name === "@t3tools/contracts" || name === "effect/DateTime")
        return next(name, { ...context, parentURL: web.href });
      return next(name, context);
    },
  });
  try {
    return createRequire(import.meta.url)("./projection.ts");
  } finally {
    hooks.deregister();
  }
}
const { projectSession, projectFor } = loadProjection();

const observed = "2026-01-01T00:00:00Z";
const project = projectFor("/demo", observed);
function projectState(status, rows = []) {
  const members = ["lead", "implement", "test"].map((role) => ({
    role,
    target: { connectionId: "local", modelId: "demo" },
  }));
  const session = {
    id: "demo",
    project: "/demo",
    task: "task",
    members,
    status,
  };
  const events = rows.map(([kind, text, agent = 0], i) => ({
    sessionId: session.id,
    agent,
    seq: i + 1,
    kind,
    text,
  }));
  return projectSession(session, project.id, events, DateTime.makeUnsafe(observed));
}

test("shell preserves queue and wait states without inventing requests", () => {
  for (const [status, expected] of Object.entries({
    queued: "queued",
    waiting_approval: "waiting",
    waiting_children: "waiting",
    cancelling: "running",
    succeeded: "completed",
    unknown: "idle",
  })) {
    const { shell } = projectState(status);
    assert.equal(shell.status, expected, status);
    assert.equal(shell.pendingRuntimeRequest, null);
    assert.equal(shell.activeRunId, null);
  }
});

test("only unfinished child streams stay live while siblings finish", () => {
  const rows = [
    ["stream", "partial", 1],
    ["stream", "a", 2],
    ["failed", "failed", 1],
    ["stream", "b", 2],
  ];
  const { data } = projectState("waiting_children", rows);
  assert.deepEqual(
    data.messages.slice(1).map((m) => [m.text, m.streaming]),
    [
      ["[implement #1] partial", false],
      ["[test #2] ab", true],
    ],
  );
  const live = data.turnItems.find((item) => item.streaming);
  assert.equal(live.status, "running");
  assert.equal(live.completedAt, null);
  assert.equal(projectState("failed", rows).shell.latestVisibleMessage.streaming, false);
  const done = projectState("waiting_children", [...rows, ["succeeded", "done", 2]]);
  assert.equal(done.data.messages.length, 3);
  assert.equal(done.shell.latestVisibleMessage.text, "[test #2] done");
  assert.equal(done.shell.latestVisibleMessage.streaming, false);
});

test("mixed unified diffs preserve host updates and identify adds, deletes and moves", () => {
  const diff = [
    "--- /dev/null",
    "+++ b/new file",
    "@@ -0,0 +1 @@",
    "+new",
    "--- a/gone",
    "+++ /dev/null",
    "@@ -1 +0,0 @@",
    "-gone",
    "--- a/old",
    "+++ b/renamed",
    "@@ -1 +1 @@",
    "-old",
    "+edited",
    "--- a/keep",
    "+++ b/keep",
    "@@ -0,0 +1 @@",
    "+content",
  ].join("\n");
  const item = projectState("succeeded", [["diff", diff]]).data.turnItems.at(-1);
  assert.equal(item.type, "file_change");
  assert.equal(item.fileName, "new file");
  assert.equal(item.diffStr, diff);
  assert.deepEqual(item.changes, [
    { operation: "add", path: "new file" },
    { operation: "delete", path: "gone" },
    { operation: "move", oldPath: "old", path: "renamed" },
    { operation: "update", path: "keep" },
  ]);
});

test("unsupported diffs remain readable notices", () => {
  const diff = "--- a/file\n+++ b/file\nBinary files differ";
  const item = projectState("running", [["diff", diff]]).data.turnItems.at(-1);
  assert.equal(item.type, "system_notice");
  assert.equal(item.message, "[diff] " + diff);
});
