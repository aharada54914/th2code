// Opt-in. Supply only the two reviewed Python environments. See docs/desktop-privacy.md.
import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { Desktop } from "../host/desktop.ts";

const [, , localdive, freefall] = process.argv;
assert.ok(localdive && freefall && process.platform !== "win32");
for (const [source, python] of Object.entries({ localdive, freefall })) {
  const dir = mkdtempSync(join(tmpdir(), "pc-audit-"));
  const desktop = new Desktop();
  try {
    const bin = join(dir, source);
    const report = join(dir, "counts.json");
    const args = [resolve(python), resolve("test/desktop-privacy.py"), report, source];
    const command = args.map((arg) => "'" + arg.replaceAll("'", "'\\''") + "'").join(" ");
    writeFileSync(bin, "#!/bin/sh\nexec " + command + ' "$@"\n', {
      mode: 0o700,
    });
    desktop.observe(bin, source);
    for (let i = 0; i < 500 && desktop.status === "試行中"; i++) await delay(30);
    assert.equal(desktop.status, "試行終了");
    assert.equal(desktop.report.digest.length, 64);
    const { cwd, ...counts } = JSON.parse(readFileSync(report, "utf8"));
    assert.equal(existsSync(cwd), false);
    assert.deepEqual(counts, {
      control: 1,
      network: 0,
      unix: source === "freefall" ? 1 : 0,
      child: 0,
      logs: 0,
    });
    console.log(source, counts);
  } finally {
    await desktop.shutdown();
    rmSync(dir, { recursive: true, force: true });
  }
}
