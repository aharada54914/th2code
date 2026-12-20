import * as NodeFS from "node:fs";
import * as NodePath from "node:path";
import { assertFinalCsp } from "./final-csp.mjs";

const { copyFileSync, mkdirSync, readFileSync, rmSync, writeFileSync } = NodeFS;
const { join, resolve } = NodePath;

await import("../scripts/privacy.mjs");
await import("./build.mjs");
await import("./audit.mjs");
if (process.exitCode) throw new Error("Privacy audit failed. Assembly stopped.");

const app = resolve(".audit/production");
const dist = join(app, "dist");
rmSync(app, { recursive: true, force: true });
mkdirSync(dist, { recursive: true });
for (const file of ["main.cjs", "preload.cjs"]) {
  copyFileSync(join("dist", file), join(dist, file));
}
for (const ext of ["css", "js"]) {
  copyFileSync(join(".audit/web-port", "app." + ext), join(dist, "ui." + ext));
}
const html = readFileSync("dist/index.html", "utf8")
  .replace("script-src 'self';", "script-src 'self' 'wasm-unsafe-eval';")
  .replace("<script src=", '<script type="module" src=')
  .replace(
    "img-src data:;",
    "img-src data: blob:; font-src data:; media-src blob:; worker-src blob:;",
  );
assertFinalCsp(html);
writeFileSync(join(dist, "index.html"), html);
copyFileSync("THIRD-PARTY.txt", join(app, "THIRD-PARTY.txt"));

// Unpacked Electron resolves the helper beside dist. Packaged apps use extraResources.
const helper = { darwin: "th2-mac-job", win32: "th2-job.exe" }[process.platform];
if (helper) {
  const bin = join("native-bin", process.arch);
  mkdirSync(join(app, bin), { recursive: true });
  copyFileSync(join(bin, helper), join(app, bin, helper));
}

const { name, productName, desktopName, version, description, author, type } = JSON.parse(
  readFileSync("package.json", "utf8"),
);
writeFileSync(
  join(app, "package.json"),
  JSON.stringify({
    name,
    productName,
    desktopName,
    version,
    description,
    author,
    main: "dist/main.cjs",
    type,
  }),
);
