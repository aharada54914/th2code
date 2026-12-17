import * as NodeChildProcess from "node:child_process";
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import electron from "electron";
import { assertFinalCsp } from "./final-csp.mjs";

const { spawn } = NodeChildProcess;
const { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } = NodeFS;
const { tmpdir } = NodeOS;
const { join, resolve } = NodePath;

// Use the existing production host as read-only input for the isolated desktop.
await import("../scripts/privacy.mjs");
await import("./build.mjs");
await import("./audit.mjs");
if (process.exitCode) throw new Error("Privacy audit failed. Desktop launch stopped.");

const dir = resolve(".audit/desktop");
const bundle = resolve(".audit/web-port");
mkdirSync(dir, { recursive: true });
for (const file of ["main.cjs", "preload.cjs"]) {
  copyFileSync(join("dist", file), join(dir, file));
}

// The production host resolves its process supervisor one directory above main.cjs.
const helper = { darwin: "th2-mac-job", win32: "th2-job.exe" }[process.platform];
if (helper) {
  const bin = join("native-bin", process.arch);
  mkdirSync(join(".audit", bin), { recursive: true });
  copyFileSync(join(bin, helper), join(".audit", bin, helper));
}

const html = readFileSync("dist/index.html", "utf8")
  .replace("script-src 'self';", "script-src 'self' 'wasm-unsafe-eval';")
  .replace("<script src=", '<script type="module" src=')
  .replace(
    "img-src data:;",
    "img-src data: blob:; font-src data:; media-src blob:; worker-src blob:;",
  );
assertFinalCsp(html);
writeFileSync(join(dir, "index.html"), html);

// Only the HTML, CSS and JS are readable by the sandboxed renderer.
for (const ext of ["css", "js"]) {
  copyFileSync(join(bundle, "app." + ext), join(dir, "ui." + ext));
}

const profile = mkdtempSync(join(tmpdir(), "th2-desktop-"));
const env = { TH2_NODE: process.execPath, HOME: profile, USERPROFILE: profile };
for (const key of [
  "PATH",
  "LANG",
  "TMPDIR",
  "TEMP",
  "TMP",
  "SystemRoot",
  "DISPLAY",
  "WAYLAND_DISPLAY",
  "XDG_RUNTIME_DIR",
  "XAUTHORITY",
]) {
  if (process.env[key]) env[key] = process.env[key];
}
try {
  const child = spawn(electron, ["--user-data-dir=" + profile, join(dir, "main.cjs")], {
    stdio: "inherit",
    env,
  });
  process.exitCode = await new Promise((resolve, reject) => {
    child.once("error", reject);
    child.once("exit", (code, signal) => {
      if (signal) console.error("Electron terminated by", signal);
      resolve(code ?? 1);
    });
  });
} finally {
  rmSync(profile, { recursive: true, force: true });
}
