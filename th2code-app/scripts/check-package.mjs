import { listPackage, extractFile } from "@electron/asar";
import { readFileSync, writeFileSync } from "node:fs";
import { strict as assert } from "node:assert";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { join } from "node:path";
const stage = ".audit/production";
const archive = process.argv[2];
const shipped = [
  "package.json",
  "THIRD-PARTY.txt",
  "dist/index.html",
  "dist/main.cjs",
  "dist/preload.cjs",
  "dist/ui.css",
  "dist/ui.js",
];
const files = listPackage(archive)
  .map((p) => p.replaceAll("\\", "/").slice(1))
  .sort();
assert.deepEqual(files, [...shipped, "dist"].sort());
for (const file of shipped) {
  const staged = readFileSync(join(stage, file));
  assert.ok(extractFile(archive, file).equals(staged), "ASAR mismatch: " + file);
  if (file === "package.json") continue;
  if (file === "dist/index.html") {
    const html = readFileSync(file, "utf8")
      .replace("script-src 'self';", "script-src 'self' 'wasm-unsafe-eval';")
      .replace("<script src=", '<script type="module" src=')
      .replace(
        "img-src data:;",
        "img-src data: blob:; font-src data:; media-src blob:; worker-src blob:;",
      );
    assert.ok(staged.equals(Buffer.from(html)), "Stage mismatch: " + file);
    continue;
  }
  const source = file.replace(/^dist\/ui\.(css|js)$/, ".audit/web-port/app.$1");
  assert.ok(staged.equals(readFileSync(source)), "Stage mismatch: " + file);
}
const meta = JSON.parse(extractFile(archive, "package.json"));
assert.equal(meta.main, "dist/main.cjs");
assert.deepEqual(Object.keys(meta.dependencies ?? {}), []);
execFileSync(process.execPath, ["web-port/audit.mjs"], { stdio: "inherit" });
execFileSync(process.execPath, ["scripts/privacy.mjs", archive], {
  stdio: "inherit",
});
writeFileSync(
  "artifacts/verification/asar.json",
  JSON.stringify(
    {
      files,
      sha256: createHash("sha256").update(readFileSync(archive)).digest("hex"),
      identical: true,
    },
    null,
    2,
  ),
);
