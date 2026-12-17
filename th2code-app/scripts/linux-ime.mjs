import { threadRow, projectDraft, selectThread } from "./packaged-web-ui.mjs";
// Run only in the disposable Linux VM. The outer process creates its own
// X server, D-Bus session, IME profile and user data directory.
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { hostname, release } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { setTimeout as delay } from "node:timers/promises";
import { _electron as electron } from "playwright";

assert.equal(process.platform, "linux");
assert.equal(process.arch, "arm64");
const output = new Map([
  ["colima-th2verify734", ".audit/ime734"],
  ["colima-th2net10", ".audit/ime439"],
]).get(hostname());
assert.ok(output, "Run only in a dedicated IME verification VM");
const binary = "/opt/th2-verify/th2code";
const run = (name, ...args) =>
  execFileSync(name, args, { encoding: "utf8", timeout: 10000 }).trim();
const hash = (path) => createHash("sha256").update(readFileSync(path)).digest("hex");

if (process.argv[2] !== "--isolated") {
  const home = mkdtempSync("/tmp/th2-ime-");
  try {
    execFileSync(
      "xvfb-run",
      [
        "-a",
        "-s",
        "-screen 0 1600x1080x24 -nolisten tcp",
        "dbus-run-session",
        "--",
        process.execPath,
        process.argv[1],
        "--isolated",
      ],
      {
        stdio: "inherit",
        env: {
          PATH: "/usr/bin:/bin",
          HOME: home,
          XDG_RUNTIME_DIR: home,
          LANG: "C.UTF-8",
          GTK_IM_MODULE: "ibus",
          XMODIFIERS: "@im=ibus",
        },
      },
    );
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
} else {
  await verify();
}

async function verify() {
  assert.equal(process.argv[2], "--isolated");
  assert.match(process.env.DISPLAY, /^:\d+$/);
  assert.match(process.env.HOME, /^\/tmp\/th2-ime-\w+$/);
  mkdirSync(output, { recursive: true });
  const data = join(process.env.HOME, "data");
  mkdirSync(data);
  const db = new DatabaseSync(join(data, "sessions.db"));
  db.exec(
    "CREATE TABLE sessions(id TEXT PRIMARY KEY,project TEXT,task TEXT,members TEXT,status TEXT)",
  );
  const members = ["lead", "implement"].map((role, i) => ({
    role,
    target: {
      provider: "codex",
      connectionId: "codex",
      modelId: `sample-${i}`,
    },
    seconds: 60,
    paths: [],
  }));
  db.prepare("INSERT INTO sessions VALUES (?,?,?,?,?)").run(
    "ime",
    data,
    "IME確認用履歴",
    JSON.stringify(members),
    "succeeded",
  );
  db.close();
  const report = {
    platform: process.platform,
    arch: process.arch,
    kernel: release(),
    binary: hash(binary),
    asar: hash("/opt/th2-verify/resources/app.asar"),
    packages: run("dpkg-query", "-W", "ibus", "ibus-mozc", "xvfb", "xdotool"),
    checks: [],
    pass: false,
  };
  run("ibus-daemon", "--daemonize", "--xim", "--panel=disable", "--config=disable");
  await delay(1000);
  // The CLI can return 1 for the default XKB layout after switching. Read back the active engine.
  report.engineSwitchStatus = spawnSync("ibus", ["engine", "mozc-jp"], {
    timeout: 10000,
  }).status;
  assert.equal(run("ibus", "engine"), "mozc-jp");
  const app = await electron.launch({
    chromiumSandbox: true,
    executablePath: binary,
    args: ["--ozone-platform=x11", `--user-data-dir=${data}`],
  });
  try {
    const page = await app.firstWindow();
    page.setDefaultTimeout(7000);
    const title = "IME確認用履歴";
    await threadRow(page, title).waitFor();
    await projectDraft(page, data);
    // Intercept only submit commands before they could reach a provider.
    await app.evaluate(({ ipcMain }) => {
      const handler = ipcMain._invokeHandlers.get("th2");
      if (!handler) throw Error("Missing IPC handler");
      globalThis.submits = [];
      ipcMain.removeHandler("th2");
      ipcMain.handle("th2", (event, command) => {
        if (["start", "follow"].includes(command.type)) {
          globalThis.submits.push(command.type);
          throw Error("Unexpected submit");
        }
        return handler(event, command);
      });
    });
    const windowId = await app.evaluate(({ BrowserWindow }) =>
      String(BrowserWindow.getAllWindows()[0].getNativeWindowHandle().readUInt32LE()),
    );
    run("xdotool", "windowfocus", "--sync", windowId);
    for (const field of ["task", "follow"]) {
      if (field === "follow") await selectThread(page, title);
      const input = page.getByTestId("composer-editor");
      await input.click();
      assert.ok(await input.evaluate((el) => el === document.activeElement));
      const key = (...keys) => {
        assert.equal(run("xdotool", "getwindowfocus"), windowId);
        run("xdotool", "key", "--delay", "90", ...keys);
      };
      await delay(300);
      report.engine = run("ibus", "engine");
      assert.equal(report.engine, "mozc-jp");
      if (field === "task") {
        key("a");
        await delay(300);
        const mode = await input.textContent();
        assert.ok(["a", "あ"].includes(mode), mode);
        key("BackSpace");
        if (mode === "a") key("Zenkaku_Hankaku");
      }
      assert.equal(await input.textContent(), "");
      await input.evaluate((el) => {
        window.trace = [];
        window.imeController?.abort();
        window.imeController = new AbortController();
        for (const type of [
          "compositionstart",
          "compositionupdate",
          "compositionend",
          "keydown",
          "input",
        ]) {
          el.addEventListener(
            type,
            (e) =>
              window.trace.push({
                type,
                data: e.data,
                key: e.key,
                code: e.code,
                composing: e.isComposing,
                trusted: e.isTrusted,
              }),
            { signal: window.imeController.signal },
          );
        }
      });
      const check = { field };
      report.checks.push(check);
      try {
        key(..."nihongo");
        await delay(350);
        check.reading = await input.textContent();
        assert.equal(check.reading, "にほんご");
        key("space");
        await delay(350);
        check.converted = await input.textContent();
        assert.equal(check.converted, "日本語");
        assert.equal(
          await page.evaluate(() => window.trace.some((e) => e.type === "compositionend")),
          false,
        );
        await input.screenshot({
          path: `${output}/${field}-conversion.png`,
        });
        key("Return");
        await delay(500);
        check.committed = await input.textContent();
        assert.equal(await page.getByRole("alertdialog").count(), 0);
        assert.equal(check.committed, "日本語");
        await input.screenshot({ path: `${output}/${field}-commit.png` });
      } finally {
        check.events = await page.evaluate(() => window.trace);
        check.submits = await app.evaluate(() => globalThis.submits);
      }
      assert.deepEqual(check.submits, []);
      // This Electron build reports isTrusted=false on compositionend.
      // Retain the flag and require native composing keys and input up to commit.
      assert.ok(check.events.every((e) => e.type === "compositionend" || e.trusted));
      assert.deepEqual(
        check.events
          .filter((e) => e.type === "keydown" && e.composing && ["Space", "Enter"].includes(e.code))
          .map((e) => e.code),
        ["Space", "Enter"],
      );
      const enter = check.events.findIndex((e) => e.code === "Enter");
      assert.ok(
        check.events
          .slice(enter + 1, -1)
          .some((e) => e.type === "input" && e.composing && e.data === check.committed),
      );
      assert.equal(check.events.at(-1).type, "compositionend");
      assert.deepEqual(
        check.events
          .filter((e) => e.type === "compositionstart" || e.type === "compositionend")
          .map((e) => e.type),
        ["compositionstart", "compositionend"],
      );
      for (const data of [check.reading, check.converted])
        assert.ok(check.events.some((e) => e.type === "compositionupdate" && e.data === data));
      assert.ok(
        check.events.some((e) => e.type === "compositionend" && e.data === check.committed),
      );
    }
    report.pass = true;
  } finally {
    writeFileSync(`${output}/result.json`, `${JSON.stringify(report, null, 2)}\n`);
    await app.close();
    run("ibus", "exit");
  }
}
