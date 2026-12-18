import * as NodeAssert from "node:assert/strict";
import * as NodeChildProcess from "node:child_process";
import * as NodeCrypto from "node:crypto";
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import * as NodeTest from "node:test";
import * as NodeVM from "node:vm";
import electron from "electron";
import desktopTarget from "./desktop-target.cjs";
import { validatePreferences } from "./validate-electron-preferences.js";

const id = "fd203c63-7260-45ce-a6b6-6d17d20e4c88";
const title = "th2code.thread-title.v1:" + id;
const position = "th2code.thread-placement.v1:" + id;
const settings = "th2code.preferences.v1";
const budget = "th2code.budget.v1";
const archive = "th2code.archive.v1";
const advanced = "t3code:typography-advanced";
const client = "t3code:client-settings:v1";
const model = { instanceId: "codex", model: "example" };
const valid = {
  [title]: "日本語の会話",
  [advanced]: "true",
  [client]: JSON.stringify({
    fontSizeInterface: 12,
    fontSizePrompt: 20,
    fontSizeCode: 18,
    fontSizeTerminal: 8,
    fontFamilySans: "ヒラギノ角ゴ ProN",
    fontFamilyComposer: "",
    fontFamilyCode: '"SF Mono", Menlo',
    fontFamilyTerminal: "monospace",
    fontSmoothing: false,
  }),
  [position]: JSON.stringify({
    pinnedAt: 123,
    pinOrderKey: "m",
    snoozedAt: 234,
    snoozedUntil: 345,
    sequence: 1,
  }),
  [settings]: JSON.stringify({
    defaultModelSelection: model,
    favorites: [{ provider: "codex", model: "example" }],
    providerModelPreferences: { codex: { hiddenModels: [], modelOrder: ["example"] } },
    projectSettingsOverrides: { "th2-%2Fexample": { defaultModelSelection: model } },
  }),
  [budget]: JSON.stringify({
    maxRuns: "8",
    maxTurns: "200",
    maxSeconds: "200",
    maxTokens: "",
    strict: false,
  }),
  [archive]: JSON.stringify({ [id]: 123 }),
};
const mixed = {
  ...valid,
  [client]: JSON.stringify({
    ...JSON.parse(valid[client]),
    speechStreaming: true,
    defaultRuntimeMode: "full-access",
    connections: ["canary"],
    desktopOptIn: true,
    token: "canary",
  }),
  [settings]: JSON.stringify({
    ...JSON.parse(valid[settings]),
    defaultModelSelection: { ...model, options: { token: "canary" } },
    defaultRuntimeMode: "full-access",
    desktopOptIn: true,
    connections: ["canary"],
  }),
  "th2code.thread-title.v1:__proto__": "canary",
  "th2code.auth": "canary",
  "th2code.desktopOptIn": "true",
};

NodeTest.test(
  "same allowlist runs in the exporter and browser, ignoring credentials and permissions",
  () => {
    NodeAssert.deepEqual(validatePreferences(mixed), valid);
    const source = NodeFS.readFileSync(
      NodePath.join(import.meta.dirname, "validate-electron-preferences.js"),
      "utf8",
    );
    const result = NodeVM.runInNewContext(
      source.replace(/^export /, "") + "\nvalidatePreferences(data);",
      { TextEncoder, data: mixed },
    );
    NodeAssert.deepEqual(JSON.parse(JSON.stringify(result)), valid);
  },
);

NodeTest.test("reject malformed, empty or oversized migration data", () => {
  for (const data of [
    { [advanced]: true },
    { [advanced]: '"false"' },
    { [client]: '{"fontSizeInterface":21}' },
    { [client]: '{"fontSizePrompt":11}' },
    { [client]: '{"fontSizeCode":9}' },
    { [client]: '{"fontSizeTerminal":8.5}' },
    { [client]: '{"fontSmoothing":"true"}' },
    { [client]: JSON.stringify({ fontFamilyCode: "a".repeat(201) }) },
    { [client]: JSON.stringify({ fontFamilySans: "bad\nname" }) },
    { [client]: '{"fontFamilyComposer":"url(https://example.invalid/)"}' },
    {},
    { [title]: "あ".repeat(1400) },
    { [title]: "bad\nname" },
    { [archive]: '{"__proto__":123}' },
    { [settings]: '{"defaultModelSelection":{"instanceId":"unknown","model":"x"}}' },
    { [position]: JSON.stringify({ ...JSON.parse(valid[position]), snoozedAt: null }) },
    { [budget]: JSON.stringify({ ...JSON.parse(valid[budget]), maxRuns: "9" }) },
    { [settings]: " ".repeat(262144) + "{}" },
    Object.fromEntries(
      Array.from({ length: 1100 }, (_, i) => [
        title.slice(0, -4) + i.toString().padStart(4, "0"),
        "a".repeat(4000),
      ]),
    ),
  ])
    NodeAssert.throws(() => validatePreferences(data));
});

NodeTest.test("read only an isolated synthetic LevelDB and never overwrite an export", (t) => {
  const root = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "th2-export-test-"));
  t.after(() => NodeFS.rmSync(root, { recursive: true, force: true }));
  const profile = NodePath.join(root, "synthetic");
  const page = NodePath.join(root, "index.html");
  const seed = NodePath.join(root, "seed.cjs");
  NodeFS.writeFileSync(page, "<!doctype html>");
  NodeFS.writeFileSync(
    seed,
    `
    const { app, BrowserWindow } = require("electron");
    app.enableSandbox();
    app.whenReady().then(async () => {
      const window = new BrowserWindow({show: false, webPreferences: {spellcheck: false}});
      await window.loadFile(${JSON.stringify(page)});
      await window.webContents.executeJavaScript(${JSON.stringify(
        "for (const [k,v] of Object.entries(" +
          JSON.stringify(mixed) +
          ")) localStorage.setItem(k,v); true;",
      )});
      app.quit();
    }).catch(() => app.exit(1));
  `,
  );
  const env = {
    HOME: root,
    USERPROFILE: root,
    APPDATA: root,
    LOCALAPPDATA: root,
    XDG_CONFIG_HOME: root,
  };
  for (const key of [
    "PATH",
    "SystemRoot",
    "TEMP",
    "TMP",
    "TMPDIR",
    "DISPLAY",
    "XAUTHORITY",
    "WAYLAND_DISPLAY",
    "XDG_RUNTIME_DIR",
    "DBUS_SESSION_BUS_ADDRESS",
  ])
    if (process.env[key]) env[key] = process.env[key];
  const options = { cwd: root, env, encoding: "utf8", timeout: 30000 };
  const seeded = NodeChildProcess.spawnSync(
    electron,
    [
      "--user-data-dir=" + profile,
      "--disable-background-networking",
      "--disable-component-update",
      "--disable-sync",
      "--host-resolver-rules=MAP * ~NOTFOUND",
      seed,
    ],
    options,
  );
  NodeAssert.equal(seeded.status, 0, seeded.stderr);
  const original = NodePath.join(profile, "Local Storage");
  NodeFS.writeFileSync(NodePath.join(profile, "sessions.db"), "synthetic marker");
  const source = NodePath.join(root, "snapshot", "Local Storage");
  NodeFS.cpSync(original, source, { recursive: true });
  const out = NodePath.join(root, "private.json");
  const hashes = () =>
    NodeFS.readdirSync(NodePath.join(source, "leveldb"))
      .sort()
      .map((name) => [
        name,
        NodeCrypto.createHash("sha256")
          .update(NodeFS.readFileSync(NodePath.join(source, "leveldb", name)))
          .digest("hex"),
      ]);
  const before = hashes();
  const run = (from = source) =>
    NodeChildProcess.spawnSync(
      process.execPath,
      [
        NodePath.join(import.meta.dirname, "export-electron-preferences.mjs"),
        "--from-copy",
        from,
        "--out",
        out,
      ],
      options,
    );
  NodeAssert.equal(run(original).status, 1);
  const result = run();
  NodeAssert.equal(result.status, 0, result.stderr);
  NodeAssert.doesNotMatch(result.stdout + result.stderr, /canary/);
  NodeAssert.deepEqual(JSON.parse(NodeFS.readFileSync(out, "utf8")), valid);
  if (!desktopTarget(NodeOS).win) NodeAssert.equal(NodeFS.statSync(out).mode & 0o777, 0o600);
  NodeFS.writeFileSync(out, "keep");
  NodeAssert.equal(run().status, 1);
  NodeAssert.equal(NodeFS.readFileSync(out, "utf8"), "keep");
  NodeAssert.deepEqual(hashes(), before);
});
