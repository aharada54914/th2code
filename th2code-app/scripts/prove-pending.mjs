import { spawnSync } from "node:child_process";
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
const out = "artifacts/verification";
mkdirSync(".audit", { recursive: true });
const cwd = mkdtempSync(".audit/proof-");
try {
  for (const p of [
    "host",
    "renderer",
    "web-port/shared",
    "test/replay.ts",
    "adapters",
    "contract.ts",
    "scripts/build.mjs",
    "build/icon.png",
    "scripts/chromium-network.mjs",
    "scripts/fixture.mjs",
    "scripts/packaged-web-ui.mjs",
    "scripts/smoke.mjs",
    "fixture",
    "package.json",
    "tsconfig.json",
  ])
    cpSync(p, join(cwd, p), { recursive: true });
  mkdirSync(join(cwd, out), { recursive: true });
  const engine = join(cwd, "host/engine.ts");
  const normal = readFileSync(engine, "utf8");
  const guard = "if (asks.size)";
  assert.equal(normal.split(guard).length, 2);
  for (const [name, source] of [
    ["mutation", normal.replace(guard, "if (false)")],
    ["head", normal],
  ]) {
    writeFileSync(engine, source);
    const r = spawnSync(process.execPath, ["scripts/smoke.mjs", "pending"], {
      cwd,
      timeout: 60000,
      encoding: "utf8",
    });
    assert.ifError(r.error);
    const digest = createHash("sha256").update(source).digest("hex");
    if (name === "mutation") {
      assert.equal(r.status, 1, r.stderr);
      assert.match(r.stderr, /AssertionError \[ERR_ASSERTION\]: A16_PENDING_APPLIED/);
      assert.match(r.stderr, /actual: [\s\S]*?value\.trim\(\)/);
      console.log(name, digest, "A16_PENDING_APPLIED detected");
    } else {
      assert.equal(r.status, 0, r.stderr);
      assert.match(r.stdout, /desktop PASS pending/);
      for (const suffix of [".json", ".png", "-dark.png"])
        cpSync(join(cwd, out, "pending" + suffix), join(out, "pending" + suffix));
      console.log(name, digest, r.stdout.trim());
    }
  }
} finally {
  rmSync(cwd, { recursive: true, force: true });
}
