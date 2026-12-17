import { projectDraft, syntheticPicker, selectThread, confirmStart } from "./packaged-web-ui.mjs";
// Mac ARM64 packaged renderer. CDP supplies the candidate and commits explicitly if key events leave it open.
// No OS input source, candidate UI or physical keystroke is exercised.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { release } from "node:os";
import { join, resolve } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { setTimeout as delay } from "node:timers/promises";
import { _electron as electron } from "playwright";

assert.equal(process.platform, "darwin");
assert.equal(process.arch, "arm64");
const out = ".audit/ime613";
mkdirSync(out, { recursive: true });
const executablePath = resolve(
  process.env.TH2_BINARY ?? ".audit/mac2a1/th2code.app/Contents/MacOS/th2code",
);
const hash = (file) => createHash("sha256").update(readFileSync(file)).digest("hex");
const expected = JSON.parse(
  readFileSync("artifacts/verification/2a1f3bb/mac/clean-switch.json", "utf8"),
);
const report = {
  build: "2a1f3bb",
  platform: process.platform,
  arch: process.arch,
  osRelease: release(),
  node: process.versions.node,
  binarySha256: hash(executablePath),
  asarSha256: hash(resolve(executablePath, "../../Resources/app.asar")),
  simulation:
    "CDP composition with key events and optional insertText, synthetic history and project/model state, submit IPC trapped before engine",
  osImeTested: false,
  checks: [],
  pass: false,
};
assert.equal(report.binarySha256, expected.binarySha256);
assert.equal(report.asarSha256, expected.asarSha256);
const home = mkdtempSync(resolve(out, "profile-"));
const data = join(home, "data");
const history = "日本語入力の確認";
const reading = "にほんご",
  candidate = "日本語";
let app;
try {
  mkdirSync(data);
  const file = join(data, "sessions.db");
  const db = new DatabaseSync(file);
  db.exec(
    "CREATE TABLE sessions(id TEXT PRIMARY KEY,project TEXT,task TEXT,members TEXT,status TEXT)",
  );
  db.prepare("INSERT INTO sessions VALUES (?,?,?,?,?)").run(
    "ime",
    home,
    history,
    JSON.stringify([
      {
        role: "lead",
        target: {
          provider: "claude-code",
          connectionId: "claude-code",
          modelId: "synthetic",
        },
        seconds: 60,
        paths: [],
      },
    ]),
    "succeeded",
  );
  db.close();
  app = await electron.launch({
    executablePath,
    chromiumSandbox: true,
    args: [
      "--user-data-dir=" + data,
      "--disable-background-networking",
      "--host-resolver-rules=MAP * ~NOTFOUND",
    ],
    env: { HOME: home, TMPDIR: home, PATH: "/usr/bin:/bin", LANG: "C.UTF-8" },
  });
  const page = await app.firstWindow();
  page.setDefaultTimeout(7000);
  await app.evaluate(
    ({ ipcMain, app, BrowserWindow }, { data, home }) => {
      if (app.getPath("userData") !== data || app.commandLine.hasSwitch("no-sandbox"))
        throw Error("unexpected launch");
      const handler = ipcMain._invokeHandlers.get("th2");
      if (!handler) throw Error("missing IPC");
      globalThis.submissions = [];
      ipcMain.removeHandler("th2");
      ipcMain.handle("th2", async (event, command) => {
        if (
          command.type !== "state" &&
          !(command.type === "selectProject" && command.path === home)
        ) {
          globalThis.submissions.push({
            type: command.type,
            value: command.task ?? command.text,
          });
          throw Error("Test intercepted IPC");
        }
        const state = await handler(event, { type: "state" });
        return {
          ...state,
          project: home,
          models: { ...state.models, "claude-code": ["synthetic"] },
        };
      });
      BrowserWindow.getAllWindows()[0].webContents.debugger.attach("1.3");
    },
    { data, home },
  );
  const send = (method, params) =>
    app.evaluate(
      ({ BrowserWindow }, [method, params]) =>
        BrowserWindow.getAllWindows()[0].webContents.debugger.sendCommand(method, params),
      [method, params],
    );
  const commands = () => app.evaluate(() => globalThis.submissions);
  await page.reload();
  await projectDraft(page, home);
  const picker = await syntheticPicker(page);
  const search = picker.locator("input").first();
  await search.fill("synth");
  const selected = page.locator("[data-model-picker-content]").getByRole("option", {
    name: /synthetic/,
    selected: true,
  });
  await selected.waitFor();
  for (const key of ["Enter", "Escape"]) {
    for (const ime of [{ isComposing: true }, { keyCode: 229 }]) {
      assert.ok(
        await search.evaluate(
          (el, init) =>
            el.dispatchEvent(
              new KeyboardEvent("keydown", {
                bubbles: true,
                cancelable: true,
                ...init,
              }),
            ),
          { key, ...ime },
        ),
      );
      assert.ok(await selected.isVisible());
      assert.equal(await search.inputValue(), "synth");
    }
  }
  await search.press("Escape");
  await search.waitFor({ state: "hidden" });
  assert.deepEqual(await commands(), []);
  const controls = [];
  for (const [field, modifier, command] of [
    ["task", 2, "start"],
    ["follow", 0, "follow"],
  ]) {
    const input = page.getByTestId("composer-editor");
    const check = { field, events: [] };
    report.checks.push(check);
    if (field === "follow") await selectThread(page, history);
    await input.click();
    assert.ok(await input.evaluate((el) => el === document.activeElement));
    assert.equal(await input.textContent(), "");
    await input.evaluate((el) => {
      window.imeTrace = [];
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
            window.imeTrace.push({
              type,
              data: e.data,
              key: e.key,
              ctrl: e.ctrlKey,
              keyCode: e.keyCode,
              composing: e.isComposing,
              trusted: e.isTrusted,
            }),
          { signal: window.imeController.signal },
        );
      }
    });
    const enter = async (modifiers) => {
      for (const type of ["rawKeyDown", "keyUp"])
        await send("Input.dispatchKeyEvent", {
          type,
          key: "Enter",
          code: "Enter",
          windowsVirtualKeyCode: 13,
          nativeVirtualKeyCode: 36,
          modifiers,
        });
    };
    try {
      for (const text of [reading, candidate]) {
        await send("Input.imeSetComposition", {
          text,
          selectionStart: text.length,
          selectionEnd: text.length,
        });
        assert.equal(await input.textContent(), text);
      }
      await input.screenshot({ path: join(out, field + "-candidate.png") });
      await enter(0);
      if (modifier) await enter(modifier);
      await delay(150);
      assert.equal(await input.textContent(), candidate);
      assert.deepEqual(await commands(), controls);
      const ended = await page.evaluate(() =>
        window.imeTrace.some((e) => e.type === "compositionend"),
      );
      check.commit = ended ? "CDP key sequence" : "CDP Input.insertText";
      if (!ended) await send("Input.insertText", { text: candidate });
      await delay(200);
      check.value = await input.textContent();
      assert.equal(check.value, candidate);
      await input.screenshot({ path: join(out, field + "-commit.png") });
      assert.deepEqual(await commands(), controls);
      assert.equal(await page.getByRole("alertdialog").count(), 0);
      check.unexpectedSubmits = 0;
      await enter(modifier);
      await confirmStart(page, home, [
        "claude-code / synthetic",
        field === "task" ? "新しい会話" : "追加質問（参照のみ）・エージェント #0",
      ]);
      await delay(300);
      controls.push({ type: command, value: candidate });
      if ((await commands()).length !== controls.length)
        console.log(
          await page.getByRole("alert").allTextContents(),
          await page
            .locator("[data-chat-provider-model-picker]")
            .evaluateAll((els) =>
              els.map((e) => (e instanceof HTMLButtonElement ? e.innerText : e.value)),
            ),
        );
      assert.deepEqual(await commands(), controls);
      check.control = controls.at(-1);
    } finally {
      check.events = await page.evaluate(() => window.imeTrace);
    }
    const keys = check.events.filter((e) => e.type === "keydown");
    assert.ok(keys.every((e) => e.trusted && e.key === "Enter"));
    assert.deepEqual(
      keys.map((e) => [e.ctrl, e.composing]),
      modifier
        ? [
            [false, true],
            [true, true],
            [true, false],
          ]
        : [
            [false, true],
            [false, false],
          ],
    );
    assert.deepEqual(
      check.events
        .filter((e) => ["compositionstart", "compositionend"].includes(e.type))
        .map((e) => e.type),
      ["compositionstart", "compositionend"],
    );
    for (const text of [reading, candidate])
      assert.ok(
        check.events.some((e) => e.type === "compositionupdate" && e.data === text && e.trusted),
      );
    assert.ok(check.events.some((e) => e.type === "compositionend" && e.data === candidate));
  }
  await app.close();
  app = null;
  const finalDb = new DatabaseSync(file, { readOnly: true });
  report.sessions = finalDb
    .prepare("SELECT id,status FROM sessions")
    .all()
    .map((r) => ({ ...r }));
  report.runs = finalDb.prepare("SELECT count(*) AS n FROM runs").get().n;
  finalDb.close();
  assert.deepEqual(report.sessions, [{ id: "ime", status: "succeeded" }]);
  assert.equal(report.runs, 0);
  report.pass = true;
} finally {
  await app?.close();
  rmSync(home, { recursive: true, force: true });
  writeFileSync(join(out, "result.json"), JSON.stringify(report, null, 2) + "\n");
}
