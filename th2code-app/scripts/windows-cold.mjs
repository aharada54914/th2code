import { verifyEmpty } from "./packaged-web-ui.mjs";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import {
  closeSync,
  existsSync,
  fstatSync,
  mkdtempSync,
  openSync,
  readFileSync,
  realpathSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { _electron as electron } from "playwright";

function identity(stat) {
  assert.ok(stat.isFile() && stat.ino > 0n && stat.nlink > 0n);
  return { device: String(stat.dev), inode: String(stat.ino) };
}
function inspect(file) {
  const db = new DatabaseSync(file, { readOnly: true });
  try {
    const integrity = db
      .prepare("PRAGMA integrity_check")
      .all()
      .map((r) => r.integrity_check);
    assert.deepEqual(integrity, ["ok"]);
    const version = db.prepare("PRAGMA user_version").get().user_version;
    assert.equal(version, 1);
    const tables = db
      .prepare("SELECT name FROM sqlite_master WHERE type='table' ORDER BY name")
      .all()
      .map((r) => r.name);
    assert.deepEqual(tables, ["approvals", "events", "outbox", "projects", "runs", "sessions"]);
    const counts = {};
    for (const name of tables) {
      counts[name] = db.prepare(`SELECT count(*) AS n FROM ${name}`).get().n;
      assert.equal(counts[name], 0);
    }
    return { integrity, version, counts };
  } finally {
    db.close();
  }
}
export async function checkCold(profile, launch) {
  const file = join(profile, "sessions.db");
  const id = () => identity(statSync(file, { bigint: true }));
  assert.equal(existsSync(profile), false);
  async function run(restart) {
    const dbBeforeLaunch = existsSync(file);
    assert.equal(dbBeforeLaunch, restart);
    const app = await launch(profile);
    const exit = new Promise((resolve) => app.process().once("exit", resolve));
    let whileOpen;
    try {
      await app.ready();
      whileOpen = id();
    } finally {
      await app.close();
    }
    const exitCode = await exit;
    assert.equal(exitCode, 0);
    const afterClose = id();
    assert.deepEqual(afterClose, whileOpen);
    return {
      dbBeforeLaunch,
      whileOpen,
      afterClose,
      exitCode,
      emptyState: true,
      ...inspect(file),
    };
  }
  const first = await run(false);
  const fd = openSync(file, "r");
  try {
    const beforeRestart = identity(fstatSync(fd, { bigint: true }));
    assert.deepEqual(beforeRestart, first.afterClose);
    const restart = await run(true);
    assert.deepEqual(restart.whileOpen, beforeRestart);
    assert.deepEqual(identity(fstatSync(fd, { bigint: true })), beforeRestart);
    assert.deepEqual(id(), beforeRestart);
    return { first, beforeRestart, restart, sameFile: true };
  } finally {
    closeSync(fd);
  }
}

async function main() {
  const [arch, asar] = process.argv.slice(2);
  assert.equal(process.platform, "win32");
  assert.ok(["x64", "arm64"].includes(arch));
  assert.equal(process.arch, arch);
  assert.match(asar, /^[A-F0-9]{64}$/);
  const binary = realpathSync(process.env.TH2_BINARY);
  const archive = realpathSync(join(dirname(binary), "resources", "app.asar"));
  const home = mkdtempSync(join(tmpdir(), "th2-cold-"));
  const { SystemRoot } = process.env;
  let result;
  try {
    result = await checkCold(join(home, "profile"), async (profile) => {
      const app = await electron.launch({
        executablePath: binary,
        chromiumSandbox: true,
        args: [`--user-data-dir=${profile}`],
        timeout: 30000,
        env: {
          HOME: home,
          USERPROFILE: home,
          APPDATA: home,
          LOCALAPPDATA: home,
          TEMP: home,
          TMP: home,
          SystemRoot,
          PATH: join(SystemRoot, "System32"),
        },
      });
      return {
        process: () => app.process(),
        close: () => app.close(),
        async ready() {
          const page = await app.firstWindow({ timeout: 20000 });
          const info = await app.evaluate(({ app }) => ({
            exe: app.getPath("exe"),
            profile: app.getPath("userData"),
            archive: app.getAppPath(),
            packaged: app.isPackaged,
            platform: process.platform,
            arch: process.arch,
            noSandbox: app.commandLine.hasSwitch("no-sandbox"),
          }));
          assert.equal(info.platform, "win32");
          assert.equal(info.arch, arch);
          assert.equal(info.packaged, true);
          assert.equal(info.noSandbox, false);
          assert.equal(realpathSync(info.exe), binary);
          assert.equal(realpathSync(info.profile), realpathSync(profile));
          assert.equal(realpathSync(info.archive), archive);
          assert.equal(
            createHash("sha256").update(readFileSync(archive)).digest("hex").toUpperCase(),
            asar,
          );
          page.setDefaultTimeout(12000);
          await verifyEmpty(page);
        },
      };
    });
  } finally {
    rmSync(home, {
      recursive: true,
      force: true,
      maxRetries: 8,
      retryDelay: 150,
    });
  }
  writeFileSync(
    "artifacts/verification/cold.json",
    `${JSON.stringify({ arch, asar, ...result }, null, 2)}\n`,
    { flag: "wx" },
  );
}
if (import.meta.main) await main();
