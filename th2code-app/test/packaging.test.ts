import { test } from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { mkdtempSync, mkdirSync, rmSync, writeFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";

const afterPack = createRequire(import.meta.url)("../scripts/check-native.cjs");
test("afterPack removes only the Electron demo and rejects other archives", async () => {
  const dir = mkdtempSync(join(tmpdir(), "th2-pack-"));
  const check = () =>
    afterPack({
      electronPlatformName: "linux",
      appOutDir: dir,
      packager: { getResourcesDir: (path: string) => path },
    });
  try {
    writeFileSync(join(dir, "default_app.asar"), "demo");
    await assert.rejects(check, /ENOENT/);
    writeFileSync(join(dir, "app.asar"), "app");
    await check();
    await check();
    assert.deepEqual(readdirSync(dir), ["app.asar"]);
    mkdirSync(join(dir, "sub"));
    writeFileSync(join(dir, "sub", "extra.ASAR"), "unexpected");
    await assert.rejects(check, /extra.ASAR/);
    mkdirSync(join(dir, "default_app.asar"));
    await assert.rejects(check, /isFile/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
