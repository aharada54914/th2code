import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { racePackage } from "./check-race-proof.mjs";

export const digest = (file) => createHash("sha256").update(readFileSync(file)).digest("hex");
export const pictures = ["active-2.png", "active-1.png", "finished.png"];
export function target(id) {
  assert.ok(["win-x64", "win-arm64", "mac-arm64"].includes(id));
  const arch = id.split("-")[1],
    platform = id.startsWith("win-") ? "win32" : "darwin";
  const manifest = readFileSync(
    new URL("../artifacts/verification/05d428a/packages/portable.sha256", import.meta.url),
    "utf8",
  );
  const rows = manifest
    .split(/\r?\n/)
    .filter((s) => s.endsWith("  release/05d428a/th2code-" + id + ".zip"));
  assert.equal(rows.length, 1);
  const archive = rows[0].split(" ")[0];
  assert.match(archive, /^[a-f0-9]{64}$/);
  return { platform, arch, archive, ...racePackage("05d428a", platform, arch) };
}
export function checkHost(p, id) {
  const expected = target(id);
  assert.deepEqual(p.package, expected);
  assert.equal(p.nodeArch, expected.arch);
  assert.equal(p.nodePlatform, expected.platform);
  assert.match(p.node, /^\d+\.\d+\.\d+$/);
  assert.ok(Number.parseInt(p.node, 10) >= 26);
  if (expected.platform === "win32") {
    const w = p.windows;
    assert.equal(w.osArch, expected.arch);
    assert.equal(w.shellArch, expected.arch);
    assert.equal(w.interactive, true);
    assert.ok(
      Array.isArray(w.cpu) &&
        w.cpu.length > 0 &&
        w.cpu.every((n) => n === (expected.arch === "arm64" ? 12 : 9)),
    );
    assert.ok(Number.isSafeInteger(w.build) && w.build > 0);
    assert.equal(w.build, Number(p.osRelease.split(".")[2]));
  } else assert.equal(p.windows, undefined);
}
export function check(p, id) {
  checkHost(p, id);
  assert.equal(p.electronArch, p.nodeArch);
  assert.equal(p.electronPlatform, p.nodePlatform);
  assert.equal(p.packagedSandbox, true);
  assert.equal(p.simulation, "offline Codex app-server and project dialog");
  assert.equal(p.pass, true);
  assert.equal(p.stage, "complete");
  assert.ok(!p.error && !p.cleanupFailed);
  assert.equal(p.launchCount, 4);
  assert.equal(p.remainingBeforeClose, 0);
  assert.equal(p.remainingAfterClose, 0);
  assert.equal(p.integrity, "ok");
  assert.equal(p.projectUnchanged, true);
  assert.equal(p.correctSiblingResult, true);
  assert.equal(p.onlySiblingLive, true);
  const runs = (a, b) => [
    [0, 1, "succeeded"],
    [1, 1, a],
    [2, 1, b],
  ];
  assert.deepEqual(
    p.selections.map((s) => s.selected),
    [2, 1],
  );
  for (const s of p.selections) {
    assert.equal(s.status, "waiting_children");
    assert.deepEqual(s.runs, runs("running", "running"));
    assert.equal(s.bothOriginalProcessesLive, true);
    assert.deepEqual(s.visible, [s.selected]);
  }
  assert.equal(p.afterCancel.status, "waiting_children");
  assert.deepEqual(p.afterCancel.runs, runs("cancelled", "running"));
  assert.equal(p.final.status, "failed");
  assert.deepEqual(p.final.runs, runs("cancelled", "succeeded"));
  assert.deepEqual(p.outbox, [
    [1, "cancelled", 0, true],
    [2, "succeeded", 0, true],
  ]);
  const ev = p.events;
  for (const [i, e] of ev.entries()) {
    assert.equal(e.seq, i + 1);
    assert.ok(
      !["diff", "command", "applied", "waiting_approval", "retry_pending"].includes(e.kind),
    );
  }
  const agents = (k) => ev.filter((e) => e.kind === k).map((e) => e.agent);
  assert.deepEqual(agents("running").sort(), [0, 1, 2]);
  assert.deepEqual(agents("cancelled"), [1]);
  assert.deepEqual(agents("error"), [0]);
  assert.deepEqual(agents("failed"), []);
  assert.deepEqual(agents("succeeded"), [0, 2]);
  const seq = (agent, kind) => ev.find((e) => e.agent === agent && e.kind === kind).seq;
  const [a, b] = p.selections.map((s) => s.seq);
  assert.ok([a, b, p.afterCancel.seq, p.final.seq].every(Number.isSafeInteger));
  assert.ok(
    seq(0, "running") < seq(0, "succeeded") &&
      [1, 2].every(
        (i) =>
          seq(0, "succeeded") < seq(i, "running") &&
          seq(i, "running") < seq(i, "stream") &&
          seq(i, "stream") <= a,
      ) &&
      a <= b &&
      b < seq(1, "cancelled") &&
      seq(1, "cancelled") <= p.afterCancel.seq &&
      p.afterCancel.seq < seq(2, "succeeded") &&
      seq(2, "succeeded") < seq(0, "error") &&
      p.final.seq === ev.length,
  );
}
export function verify(dir, id) {
  const p = JSON.parse(readFileSync(join(dir, "siblings.json"), "utf8"));
  check(p, id);
  const hashes = pictures.map((name) => digest(join(dir, name)));
  assert.equal(new Set(hashes).size, 3);
  assert.deepEqual(p.screenshots, hashes);
}
if (import.meta.main) {
  const [id, dir] = process.argv.slice(2);
  assert.equal(process.argv.length, 4);
  verify(dir, id);
  console.log("PASS 05d428a " + id + " synthetic siblings");
}
