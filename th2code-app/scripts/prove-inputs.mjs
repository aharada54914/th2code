import { cpSync, readFileSync, appendFileSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawnSync } from "node:child_process";
import assert from "node:assert/strict";

const cwd = mkdtempSync(join(tmpdir(), "th2-inputs-"));
try {
  const inputs = new Set();
  for (const name of ["main", "preload", "ui"]) {
    const path = "artifacts/verification/" + name + "-inputs.json";
    cpSync(path, join(cwd, path));
    for (const file of JSON.parse(readFileSync(path, "utf8"))) {
      if (file.startsWith("node_modules/")) inputs.add(file);
    }
  }
  for (const file of [
    "dist",
    "host",
    "native",
    "scripts/build-mac-job.mjs",
    "scripts/build-job.mjs",
    "scripts/check-native.cjs",
    "renderer",
    "adapters",
    "contract.ts",
    "package-lock.json",
    "scripts/reviewed-inputs.json",
    ...inputs,
  ])
    cpSync(file, join(cwd, file), { recursive: true });
  function check(expected) {
    const r = spawnSync(process.execPath, [join(process.cwd(), "scripts/privacy.mjs")], {
      cwd,
      encoding: "utf8",
      timeout: 20000,
    });
    assert.ifError(r.error);
    assert.equal(r.status, expected ? 1 : 0, r.stderr);
    if (expected) assert.ok(r.stderr.includes(expected), r.stderr);
  }
  check();
  for (const [path, sample, rule] of [
    ["host/main.ts", "analytics.identify(profile)", "event collection"],
    [
      "dist/preload.cjs",
      'localStorage.setItem("t3.backgroundActivity.clientId", id)',
      "activity report",
    ],
    ["dist/ui.js", "request(WS_METHODS.serverReportClientActivity, payload)", "activity report"],
  ]) {
    appendFileSync(join(cwd, path), "\n" + sample);
    check("Blocked " + rule);
    cpSync(path, join(cwd, path));
    console.log("A10 rejected", rule, path);
  }
  for (const [path, msg] of [
    ["native/mac-job.c", "macOS 管理機能の再監査"],
    ["scripts/build-mac-job.mjs", "macOS 管理機能の再監査"],
    ["native/job.c", "Windows 管理機能の再監査"],
    ["scripts/build-job.mjs", "Windows 管理機能の再監査"],
    ["scripts/check-native.cjs", "Windows 管理機能の再監査"],
    ["package-lock.json", "ロックファイルの再監査"],
    [[...inputs][0], "依存ファイルの再監査"],
  ]) {
    appendFileSync(join(cwd, path), "\n");
    check(msg);
    cpSync(path, join(cwd, path));
    console.log("A10 detected changed bytes", path);
  }
  check();
  console.log("A10 restored", inputs.size);
} finally {
  rmSync(cwd, { force: true, recursive: true });
}
