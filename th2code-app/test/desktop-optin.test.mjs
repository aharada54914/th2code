// Run after npm run build. Every file chooser is cancelled and command launches are blocked.
import assert from "node:assert/strict";
import { cpSync, mkdtempSync, rmSync, realpathSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { createHash } from "node:crypto";
import test from "node:test";
import { _electron as electron } from "playwright";

test("desktop opt-in is per tool and resets on relaunch with the same profile", async (t) => {
  const home = mkdtempSync(join(tmpdir(), "th2-desktop-optin-"));
  t.after(() => rmSync(home, { recursive: true, force: true, maxRetries: 3 }));
  const executablePath = process.env.TH2_BINARY ? realpathSync(process.env.TH2_BINARY) : undefined;
  if (!executablePath) cpSync("dist", join(home, "dist"), { recursive: true });
  const observe = (source) => ({ type: "observeDesktop", source });
  const task = (dryRun) => ({ type: "desktop", dryRun, task: "synthetic" });
  for (const restart of [false, true]) {
    const app = await electron.launch({
      executablePath,
      args: [
        "--user-data-dir=" + join(home, "profile"),
        ...(executablePath ? [] : [join(home, "dist/main.cjs")]),
      ],
      chromiumSandbox: true,
      env: {
        HOME: home,
        USERPROFILE: home,
        APPDATA: home,
        LOCALAPPDATA: home,
        PATH: home,
        SystemRoot: process.env.SystemRoot,
        DISPLAY: process.env.DISPLAY,
        XAUTHORITY: process.env.XAUTHORITY,
      },
    });
    try {
      const info = await app.evaluate(({ app }) => ({
        exe: app.getPath("exe"),
        profile: app.getPath("userData"),
        archive: app.getAppPath(),
        packaged: app.isPackaged,
        noSandbox: app.commandLine.hasSwitch("no-sandbox"),
        platform: process.platform,
        arch: process.arch,
      }));
      assert.equal(realpathSync(info.profile), realpathSync(join(home, "profile")));
      assert.equal(info.noSandbox, false);
      if (executablePath) {
        assert.equal(info.packaged, true);
        assert.equal(realpathSync(info.exe), executablePath);
        const asar = realpathSync(
          join(
            dirname(executablePath),
            info.platform === "darwin" ? "../Resources" : "resources",
            "app.asar",
          ),
        );
        assert.equal(realpathSync(info.archive), asar);
        t.diagnostic(
          JSON.stringify({
            packaged: true,
            restart,
            platform: info.platform,
            arch: info.arch,
            asar: createHash("sha256").update(readFileSync(asar)).digest("hex"),
          }),
        );
      }
      await app.evaluate(({ dialog, desktopCapturer }) => {
        const calls = (globalThis.desktopTest = {
          picks: 0,
          confirmations: 0,
          captures: 0,
          launches: 0,
        });
        dialog.showOpenDialog = async () => {
          calls.picks++;
          return { canceled: true, filePaths: [] };
        };
        dialog.showMessageBox = async () => {
          calls.confirmations++;
          return { response: 0 };
        };
        desktopCapturer.getSources = async () => {
          calls.captures++;
          throw Error("capture forbidden");
        };
        process.getBuiltinModule("node:child_process").ChildProcess.prototype.spawn = function () {
          calls.launches++;
          throw Error("external process forbidden");
        };
      });
      const page = await app.firstWindow();
      page.setDefaultTimeout(8000);
      const ipc = (cmd) => page.evaluate((cmd) => window.th2.send(cmd), cmd);
      const stats = () => app.evaluate(() => globalThis.desktopTest);
      let picks = 0;
      const quiet = async () =>
        assert.deepEqual(await stats(), {
          picks,
          confirmations: 0,
          captures: 0,
          launches: 0,
        });
      const summary = page.locator("summary").filter({ hasText: /^PC操作/ });
      await summary.click();
      const panel = summary.locator("..");
      const checkbox = (source) =>
        panel.getByRole("checkbox", {
          name: source + " を有効にする",
          exact: true,
        });
      const free = checkbox("Freefall"),
        local = checkbox("localdive");
      const menu = panel.getByRole("combobox");
      const button = (name) => panel.getByRole("button", { name, exact: true });
      const preview = button("選択してプレビュー"),
        actual = button("選択して実際に操作"),
        frame = button("選択して画面を確認");
      const verify = async (freefall, localdive) => {
        const expected = { freefall, localdive };
        await page.waitForFunction(async (expected) => {
          const s = (await window.th2.send({ type: "state" })).desktopOptIn;
          return s.freefall === expected.freefall && s.localdive === expected.localdive;
        }, expected);
        assert.deepEqual((await ipc({ type: "state" })).desktopOptIn, expected);
        // IPC completion can precede the controlled checkbox render.
        await panel
          .getByRole("checkbox", {
            name: "Freefall を有効にする",
            exact: true,
            checked: freefall,
            disabled: false,
          })
          .waitFor();
        await panel
          .getByRole("checkbox", {
            name: "localdive を有効にする",
            exact: true,
            checked: localdive,
            disabled: false,
          })
          .waitFor();
        assert.equal(await free.isChecked(), freefall);
        assert.equal(await local.isChecked(), localdive);
        await menu.selectOption("localdive");
        await panel.getByRole("textbox").fill("synthetic");
        for (const control of [frame, preview, actual])
          assert.equal(await control.isEnabled(), localdive);
        await menu.selectOption("freefall");
        await preview.waitFor({ state: "detached" });
        assert.equal(await actual.count(), 0);
        assert.equal(await frame.isEnabled(), freefall);
        await quiet();
        if (!freefall) await assert.rejects(ipc(observe("freefall")), /無効/);
        if (!localdive) {
          for (const cmd of [observe("localdive"), task(true), task(false)])
            await assert.rejects(ipc(cmd), /無効/);
        }
        await quiet();
        t.diagnostic(JSON.stringify({ restart, ...expected, ...(await stats()) }));
      };
      const allowed = async (cmd, source) => {
        const state = await ipc(cmd);
        assert.equal(state.desktopReport.source, source);
        assert.equal(state.desktop, "キャンセル");
        assert.equal(state.desktopReport.digest, "");
        picks++;
        await quiet();
      };
      await verify(false, false);
      if (restart) continue;
      for (const cmd of [
        { type: "setDesktopOptIn", source: "freefall", enabled: "true" },
        { type: "setDesktopOptIn", source: "both", enabled: true },
        { ...task(true), source: "freefall" },
        { ...observe("freefall"), enabled: true },
      ])
        await assert.rejects(ipc(cmd));
      assert.deepEqual((await ipc({ type: "state" })).desktopOptIn, {
        freefall: false,
        localdive: false,
      });
      await quiet();
      await free.click();
      await verify(true, false);
      await allowed(observe("freefall"), "freefall");
      await local.click();
      await verify(true, true);
      await free.click();
      await verify(false, true);
      await allowed(observe("localdive"), "localdive");
      await allowed(task(true), "localdive");
      await allowed(task(false), "localdive");
      await local.click();
      await verify(false, false);
      await free.click();
      await verify(true, false);
      await local.click();
      await verify(true, true);
    } finally {
      await app.close();
    }
  }
});
