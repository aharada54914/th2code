// Test-only wrapper. Run with the actual virtualenv interpreter, preserving its path.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

const [source, python] = process.argv.slice(2);
assert.ok(["localdive", "freefall"].includes(source) && python);
assert.notEqual(process.platform, "win32");
const dir = mkdtempSync(join(tmpdir(), "th2-mcp-audit-"));
try {
  const bin = join(dir, source),
    report = join(dir, "stats.json");
  const quote = (s) => "'" + s.replaceAll("'", "'\\''") + "'";
  const args = [resolve(python), resolve("scripts/preview-audit.py"), report, source];
  writeFileSync(bin, "#!/bin/sh\nexec " + args.map(quote).join(" ") + ' "$@"\n', { mode: 0o700 });
  let result = null;
  let failure;
  try {
    result = JSON.parse(
      execFileSync(process.execPath, ["scripts/preview.mjs", bin, source, "--audit-net"], {
        encoding: "utf8",
        timeout: 150000,
      }),
    );
  } catch (error) {
    failure = error;
    try {
      result = JSON.parse(error.stdout);
    } catch {
      // No structured preview result. Never include raw output.
    }
  }
  const audit = existsSync(report)
    ? JSON.parse(readFileSync(report, "utf8"))
    : { source, status: "unobserved", controls: null, observed: null };
  console.log(JSON.stringify({ result, audit }, null, 2));
  if (failure) throw new Error("MCP preview failed");
  assert.equal(audit.status, "complete");
  assert.equal(audit.source, source);
  assert.equal(audit.controls.external, 1);
  assert.ok(audit.controls.local >= 2);
  assert.equal(audit.observed.external, 0);
  assert.equal(audit.observed.local, 0);
  assert.equal(result.network.externalURLs, 0);
} finally {
  rmSync(dir, { recursive: true, force: true });
}
