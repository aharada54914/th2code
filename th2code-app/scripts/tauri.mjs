import { build } from "esbuild";
import * as NodeCrypto from "node:crypto";
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import * as NodeChildProcess from "node:child_process";
import desktopTarget from "./desktop-target.cjs";
import { assertFinalCsp } from "../web-port/final-csp.mjs";

const { mac, win, arch } = desktopTarget(NodeOS);
const base = NodePath.resolve("release/tauri");
const root = mac ? NodePath.join(base, "th2code.app/Contents") : base;
const bin = mac ? "MacOS" : win ? "" : "bin";
const resources = mac ? "Resources" : win ? "" : "lib/th2code";
const name = win ? "th2code.exe" : "th2code";
const exe = NodePath.join(root, bin, name);
const run = (file, args) => NodeChildProcess.execFileSync(file, args, { stdio: "inherit" });
if (process.argv[2] === "--launch") {
  run(exe, []);
  process.exit(0);
}

const stage = NodePath.resolve(".audit/tauri");
const ui = NodePath.join(stage, "ui");
const runtime = NodePath.join(stage, "runtime");
const dist = ".audit/production/dist";
const html = NodeFS.readFileSync(NodePath.join(dist, "index.html"), "utf8");
assertFinalCsp(html);
NodeFS.rmSync(stage, { recursive: true, force: true });
NodeFS.mkdirSync(ui, { recursive: true });
NodeFS.mkdirSync(NodePath.join(runtime, "dist"), { recursive: true });
for (const file of ["ui.js", "ui.css"])
  NodeFS.copyFileSync(NodePath.join(dist, file), NodePath.join(ui, file));
NodeFS.writeFileSync(
  NodePath.join(ui, "index.html"),
  html.replace("connect-src 'none'", win ? "connect-src http://ipc.localhost" : "connect-src ipc:"),
);
const sidecar = NodePath.join(runtime, "dist/sidecar.cjs");
const result = await build({
  entryPoints: ["host/sidecar.ts"],
  bundle: true,
  minify: true,
  legalComments: "eof",
  platform: "node",
  format: "cjs",
  define: { "import.meta.dirname": "__dirname", TEST_PROJECT: '""' },
  outfile: sidecar,
  metafile: true,
});
const reviewed = new Set(
  JSON.parse(NodeFS.readFileSync("artifacts/verification/main-inputs.json")),
);
for (const input of Object.keys(result.metafile.inputs)) {
  if (input !== "host/sidecar.ts" && !reviewed.has(input)) throw Error("Unreviewed input " + input);
}
run(process.execPath, [
  "scripts/privacy.mjs",
  sidecar,
  "src-tauri/src",
  "src-tauri/tauri.conf.json",
]);
const helper = mac ? "th2-mac-job" : win ? "th2-job.exe" : null;
if (helper) {
  const path = NodePath.join("native-bin", arch, helper);
  NodeFS.mkdirSync(NodePath.dirname(NodePath.join(runtime, path)), { recursive: true });
  NodeFS.copyFileSync(path, NodePath.join(runtime, path));
}
const node = NodePath.join(runtime, win ? "node.exe" : "node");
NodeFS.copyFileSync(process.execPath, node);
if (mac) {
  run("strip", ["-x", "-S", node]);
  run("codesign", ["--force", "--sign", "-", node]);
}
const license = [
  NodePath.join(NodePath.dirname(process.execPath), "LICENSE"),
  NodePath.join(NodePath.dirname(process.execPath), "../LICENSE"),
].find((path) => NodeFS.existsSync(path));
if (!license) throw Error("Node.js LICENSE is required");
NodeFS.copyFileSync(license, NodePath.join(runtime, "NODE-LICENSE.txt"));
NodeFS.copyFileSync("THIRD-PARTY.txt", NodePath.join(runtime, "THIRD-PARTY.txt"));
run("cargo", ["build", "--release", "--locked", "--manifest-path", "src-tauri/Cargo.toml"]);
NodeFS.rmSync(base, { recursive: true, force: true });
NodeFS.mkdirSync(NodePath.dirname(exe), { recursive: true });
NodeFS.copyFileSync(NodePath.join("src-tauri/target/release", name), exe);
// webview2-com-sys 0.38.2 links the loader statically on MSVC and dynamically on GNU.
if (
  win &&
  /^host: \S+-windows-gnu$/m.test(
    NodeChildProcess.execFileSync("rustc", ["-vV"], { encoding: "utf8" }),
  )
) {
  const digest = {
    x64: "8427b1fc58ec707813e5c0a51eb5d69397bb333250a7b891be4d3b123f1e0f1c",
    arm64: "df5816669f5123595c475d97929240d7d0e04f0bdc7dbe18af1dda42348b73a6",
  }[arch];
  const pattern =
    "src-tauri/target/release/build/webview2-com-sys*/**/out/" + arch + "/WebView2Loader.dll";
  const loader = NodeFS.globSync(pattern)
    .map((path) => NodeFS.readFileSync(path))
    .find((bytes) => NodeCrypto.createHash("sha256").update(bytes).digest("hex") === digest);
  if (!loader) throw Error("Missing or unverified WebView2Loader.dll for " + arch);
  NodeFS.writeFileSync(NodePath.join(base, "WebView2Loader.dll"), loader);
}
if (win)
  NodeFS.copyFileSync(
    "src-tauri/WEBVIEW2-LICENSE.txt",
    NodePath.join(base, "WEBVIEW2-LICENSE.txt"),
  );
NodeFS.cpSync(runtime, NodePath.join(root, resources, "runtime"), { recursive: true });
if (mac) {
  const icons = NodePath.join(stage, "th2code.iconset");
  NodeFS.mkdirSync(icons);
  NodeFS.copyFileSync("src-tauri/icons/icon.png", NodePath.join(icons, "icon_128x128.png"));
  run("iconutil", ["-c", "icns", "-o", NodePath.join(root, resources, "th2code.icns"), icons]);
  NodeFS.copyFileSync("src-tauri/Info.plist", NodePath.join(root, "Info.plist"));
  run("codesign", ["--force", "--deep", "--sign", "-", NodePath.join(base, "th2code.app")]);
}
console.log(exe);
