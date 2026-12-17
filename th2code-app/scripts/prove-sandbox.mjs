import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { join, resolve } from "node:path";
import { tmpdir } from "node:os";

const binary = process.env.TH2_BINARY;
const home = mkdtempSync(join(tmpdir(), "th2-sandbox-"));
try {
  const result = spawnSync(
    binary || (await import("electron")).default,
    ["--no-sandbox", "--user-data-dir=" + home, ...(binary ? [] : [resolve("dist/main.cjs")])],
    {
      encoding: "utf8",
      timeout: 15000,
      env: { ...process.env, GEMINI_API_KEY: "", TH2_GEMINI_SECONDARY_KEY: "" },
    },
  );
  assert.ifError(result.error);
  assert.equal(result.status, 78, result.stderr);
  assert.match(result.stderr, /TH2_SANDBOX_REQUIRED/);
  assert.equal(existsSync(join(home, "sessions.db")), false);
  console.log(
    "PASS rejected unsafe launch before session storage",
    process.platform,
    process.arch,
    result.status,
  );
} finally {
  rmSync(home, { recursive: true, force: true });
}
