import * as NodeChildProcess from "node:child_process";
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import * as NodeUtil from "node:util";
import electron from "electron";
import { validatePreferences } from "./validate-electron-preferences.js";

// Only a stopped Electron profile's copied "Local Storage" folder is needed.
// Chromium opens a second disposable copy because LevelDB writes on open.
function extract(source, out) {
  const parent = NodePath.dirname(NodeFS.realpathSync(source));
  if (
    ["sessions.db", "Local State", "SingletonLock"].some((file) =>
      NodeFS.existsSync(NodePath.join(parent, file)),
    )
  )
    throw Error("Use a separate copy of Local Storage");
  const level = NodePath.join(source, "leveldb");
  if (!NodeFS.lstatSync(source).isDirectory() || !NodeFS.lstatSync(level).isDirectory())
    throw Error("Expected a Local Storage copy");
  const root = NodeFS.realpathSync(
    NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "th2-storage-")),
  );
  try {
    const profile = NodePath.join(root, "profile");
    const dest = NodePath.join(profile, "Local Storage", "leveldb");
    NodeFS.mkdirSync(dest, { recursive: true, mode: 0o700 });
    for (const file of NodeFS.readdirSync(level)) {
      if (!/^(CURRENT|MANIFEST-\d+|\d+\.(ldb|sst|log))$/.test(file)) continue;
      const path = NodePath.join(level, file);
      if (!NodeFS.lstatSync(path).isFile()) throw Error("Invalid storage copy");
      NodeFS.copyFileSync(path, NodePath.join(dest, file), NodeFS.constants.COPYFILE_EXCL);
    }
    const manifest = NodeFS.readFileSync(NodePath.join(dest, "CURRENT"), "utf8").trim();
    if (
      !/^MANIFEST-\d+$/.test(manifest) ||
      !NodeFS.lstatSync(NodePath.join(dest, manifest)).isFile()
    )
      throw Error("Incomplete storage copy");

    NodeFS.writeFileSync(
      NodePath.join(profile, "index.html"),
      '<!doctype html><meta http-equiv="Content-Security-Policy" content="default-src \'none\'">',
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
    NodeChildProcess.execFileSync(
      electron,
      [
        "--user-data-dir=" + profile,
        "--disable-background-networking",
        "--disable-component-update",
        "--disable-sync",
        "--host-resolver-rules=MAP * ~NOTFOUND",
        NodePath.join(import.meta.dirname, "read-electron-preferences.cjs"),
      ],
      { cwd: root, env, timeout: 30000, stdio: "ignore" },
    );
    const data = validatePreferences(
      JSON.parse(NodeFS.readFileSync(NodePath.join(profile, "export.json"), "utf8")),
    );
    NodeFS.writeFileSync(out, JSON.stringify(data), { flag: "wx", mode: 0o600 });
    console.log(
      Object.keys(data).length +
        " 件を保存しました。スレッド名などを含むため非公開で保管してください。",
    );
  } finally {
    NodeFS.rmSync(root, { recursive: true, force: true });
  }
}

const { values } = NodeUtil.parseArgs({
  options: { "from-copy": { type: "string" }, out: { type: "string" } },
});
const source = values["from-copy"];
if (!source || !values.out || !NodePath.isAbsolute(source) || !NodePath.isAbsolute(values.out)) {
  console.error(
    'Usage: node scripts/export-electron-preferences.mjs --from-copy "/copy/Local Storage" --out "/private/preferences.json"',
  );
  process.exitCode = 2;
} else {
  try {
    extract(source, values.out);
  } catch {
    console.error(
      "抽出できませんでした。停止後のコピー、移行対象データの有無・形式、未使用の出力先を確認してください。",
    );
    process.exitCode = 1;
  }
}
