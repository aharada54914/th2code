import { spawn } from "node:child_process";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { join, resolve } from "node:path";

const root = resolve(import.meta.dirname, "..");
const app = join(root, ".audit/production");
const manifest = join(app, "package.json");
const main = "dist/main.cjs";

if (process.versions.electron) {
  if (!existsSync(join(app, main)) || !existsSync(manifest)) {
    console.error("Desktop build missing. Run npm run build:desktop first.");
    process.exit(1);
  }
  createRequire(import.meta.url)(join(app, main));
} else if (process.argv[2] === "--stage") {
  // production.mjs copies the workspace entry point into the staged manifest.
  const meta = JSON.parse(readFileSync(manifest, "utf8"));
  writeFileSync(manifest, JSON.stringify({ ...meta, main }));
} else {
  const { default: electron } = await import("electron");
  const p = spawn(electron, [app], {
    stdio: "inherit",
    env: { ...process.env, TH2_NODE: process.execPath },
  });
  p.on("exit", (code) => (process.exitCode = code ?? 1));
}
