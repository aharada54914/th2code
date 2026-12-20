import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { check, digest, pictures, target, verify } from "../scripts/windows-siblings-check.mjs";

// Record fixtures only. These do not launch a Windows package.
function sample(id = "win-x64") {
  const pkg = target(id);
  const snapshot = (seq, one = "running", two = "running", status = "waiting_children") => ({
    seq,
    status,
    runs: [
      [0, 1, "succeeded"],
      [1, 1, one],
      [2, 1, two],
    ],
  });
  return {
    package: pkg,
    nodeArch: pkg.arch,
    nodePlatform: pkg.platform,
    electronArch: pkg.arch,
    electronPlatform: pkg.platform,
    node: "26.13.1",
    osRelease: "10.0.26100",
    ...(pkg.platform === "win32"
      ? {
          windows: {
            osArch: pkg.arch,
            shellArch: pkg.arch,
            cpu: [pkg.arch === "arm64" ? 12 : 9],
            build: 26100,
            interactive: true,
          },
        }
      : {}),
    simulation: "offline Codex app-server and project dialog",
    pass: true,
    stage: "complete",
    packagedSandbox: true,
    launchCount: 4,
    remainingBeforeClose: 0,
    remainingAfterClose: 0,
    integrity: "ok",
    projectUnchanged: true,
    correctSiblingResult: true,
    onlySiblingLive: true,
    selections: [2, 1].map((selected) => ({
      ...snapshot(6),
      selected,
      visible: [selected],
      bothOriginalProcessesLive: true,
    })),
    afterCancel: snapshot(7, "cancelled"),
    final: snapshot(9, "cancelled", "succeeded", "failed"),
    outbox: [
      [1, "cancelled", 0, true],
      [2, "succeeded", 0, true],
    ],
    events: [
      [0, "running"],
      [0, "succeeded"],
      [1, "running"],
      [2, "running"],
      [1, "stream"],
      [2, "stream"],
      [1, "cancelled"],
      [2, "succeeded"],
      [0, "error"],
    ].map(([agent, kind], i) => ({ agent, kind, seq: i + 1 })),
  };
}

for (const id of ["win-x64", "win-arm64", "mac-arm64"]) {
  test("synthetic record matches only " + id, () => {
    check(sample(id), id);
    assert.throws(() => check(sample(id), id === "win-x64" ? "win-arm64" : "win-x64"));
  });
}
for (const [name, change] of Object.entries({
  wrongArchive: (p) => (p.package.archive = "0".repeat(64)),
  wrongAsar: (p) => (p.package.asar = "0".repeat(64)),
  emulatedCpu: (p) => (p.windows.cpu = [12]),
  wrongBuild: (p) => p.windows.build++,
  background: (p) => (p.windows.interactive = false),
  wrongElectron: (p) => (p.electronArch = "arm64"),
  wrongTab: (p) => (p.selections[1].visible = [2]),
  switchedAfterStop: (p) => (p.selections[1].seq = 7),
  stoppedOther: (p) => (p.events[6].agent = 2),
  missingStream: (p) => (p.events[5].kind = "usage"),
  siblingAlsoStopped: (p) => (p.afterCancel.runs[2][2] = "cancelled"),
  siblingExitedEarly: (p) => (p.onlySiblingLive = false),
  wrongResult: (p) => (p.correctSiblingResult = false),
  wrongRecipient: (p) => (p.outbox[1][0] = 1),
  wrongMessage: (p) => (p.outbox[1][3] = false),
  delivered: (p) => (p.outbox[0][2] = 1),
  beforeClose: (p) => (p.remainingBeforeClose = 1),
  afterClose: (p) => (p.remainingAfterClose = 1),
  cleanup: (p) => (p.cleanupFailed = true),
  extraLaunch: (p) => p.launchCount++,
  changedProject: (p) => (p.projectUnchanged = false),
})) {
  test("reject " + name, () => {
    const p = sample();
    change(p);
    assert.throws(() => check(p, "win-x64"));
  });
}
test("require all three distinct matching screenshots", (t) => {
  const dir = mkdtempSync(join(tmpdir(), "siblings-check-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const save = () =>
    writeFileSync(
      join(dir, "siblings.json"),
      JSON.stringify({
        ...sample(),
        screenshots: pictures.map((file) => digest(join(dir, file))),
      }),
    );
  for (const file of pictures) writeFileSync(join(dir, file), file);
  save();
  verify(dir, "win-x64");
  const first = join(dir, pictures[0]);
  writeFileSync(first, pictures[1]);
  assert.throws(() => verify(dir, "win-x64"));
  save();
  assert.throws(() => verify(dir, "win-x64"));
  rmSync(first);
  assert.throws(() => verify(dir, "win-x64"));
});
