import {
  chooseProject,
  openProviders,
  openTeam,
  teamSwitch,
  closeSettings,
  openLabs,
} from "./packaged-web-ui.mjs";
import { _electron as electron } from "playwright";
import { mkdtempSync, readFileSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import assert from "node:assert/strict";
const scenarios = {
  localdive: ["", "画面取得"],
  freefall: ["", "画面取得"],
  done: ['The "preview" goal is already complete. Finish now without any input.', "完了"],
  scroll: [
    'Choose "scroll_down" once. If history shows scroll down previewed, the goal is complete. Choose done immediately after one scroll.',
    "スクロール",
  ],
  type: [
    'Type "TH2_PREVIEW_TEST" exactly once using type. If history includes typing, finish immediately. Do not press Enter.',
    "文字入力",
  ],
};
const scenario = process.argv[3] ?? "done";
assert.ok(Object.hasOwn(scenarios, scenario));
const [task, expected] = scenarios[scenario];
const binary = realpathSync(process.argv[2]);
const home = mkdtempSync(join(tmpdir(), "th2-preview-"));
const audit = process.argv.includes("--audit-net");
const log = join(home, "chromium.json");
let app;
try {
  const env = { ...process.env };
  for (const key of Object.keys(env))
    if (/^(GEMINI_|TH2_|ANTHROPIC_|OPENAI_|GOOGLE_|CODEX_)/.test(key)) delete env[key];
  app = await electron.launch({
    chromiumSandbox: true,
    ...(process.env.TH2_BINARY ? { executablePath: realpathSync(process.env.TH2_BINARY) } : {}),
    args: [
      ...(audit ? ["--log-net-log=" + log] : []),
      "--user-data-dir=" + home,
      ...(process.env.TH2_BINARY ? [] : ["."]),
    ],
    env,
  });
  const page = await app.firstWindow();
  await app.evaluate(({ dialog }, path) => {
    dialog.showOpenDialog = async () => ({ filePaths: [path], canceled: false });
  }, home);
  await chooseProject(page, home);
  await app.evaluate(({ dialog }, path) => {
    dialog.showOpenDialog = async () => ({ filePaths: [path], canceled: false });
  }, binary);
  await openProviders(page);
  await openTeam(page);
  assert.equal(await page.getByRole("checkbox", { name: /今回の判定のために/ }).isChecked(), false);
  await teamSwitch(page).click();
  await closeSettings(page);
  await openLabs(page);
  const freefall = scenario === "freefall";
  const observe = freefall || scenario === "localdive";
  const enable = page.getByRole("switch", {
    name: freefall ? "Freefall を有効にする" : "localdive を有効にする",
    exact: true,
  });
  assert.equal(await enable.getAttribute("aria-checked"), "false");
  await enable.click();
  if (!observe) await page.getByLabel("操作内容", { exact: true }).fill(task);
  const stop = process.argv[4] === "--stop";
  const start = Date.now();
  await page
    .getByRole("button", {
      name: observe
        ? (freefall ? "Freefall" : "localdive") + " を選択して画面を確認"
        : "選択してプレビュー",
    })
    .click();
  if (stop) {
    await page.getByRole("button", { name: "PC操作を停止" }).click();
  }
  await page
    .getByRole("status")
    .filter({
      hasText:
        /(試行終了|画面取得失敗|実行失敗|時間切れ|停止済み|起動・停止失敗|一時領域の削除失敗)/,
    })
    .waitFor({ timeout: 130000 });
  const { desktop, desktopActions, sessions, desktopReport } = await page.evaluate(() =>
    window.th2.send({ type: "state" }),
  );
  let network;
  if (audit) {
    const control = "http://127.0.0.1:1/th2-audit-control";
    await assert.rejects(
      app.evaluate(
        async ({ session }, url) => await (await session.fromPartition("audit").fetch(url)).text(),
        control,
      ),
      /ERR_UNSAFE_PORT|ERR_NAME_NOT_RESOLVED/,
    );
    await app.close();
    app = null;
    const raw = readFileSync(log, "utf8");
    const events = JSON.parse(raw).events;
    const urls = events.map((e) => e.params?.url).filter((url) => /^(?:https?|wss?):/i.test(url));
    assert.ok(urls.includes(control), "missing Chromium control");
    assert.equal(urls.filter((url) => url !== control).length, 0, "unexpected Chromium URL");
    assert.ok(!/t3\.(codes|chat|tools|gg)|t3code\.(app|com|dev)/i.test(raw));
    network = {
      control: "blocked loopback URL observed",
      events: events.length,
      externalURLs: 0,
    };
  }
  console.log(
    JSON.stringify({
      network,
      desktop,
      desktopActions,
      desktopReport,
      sessions: sessions.length,
      elapsed: Date.now() - start,
      platform: process.platform,
      arch: process.arch,
      dryRun: true,
      packaged: Boolean(process.env.TH2_BINARY),
    }),
  );
  assert.equal(sessions.length, 0);
  if (stop) {
    assert.equal(desktop, "停止済み");
    assert.equal(desktopReport.digest, "");
    assert.deepEqual(desktopActions, []);
  } else {
    assert.equal(desktop, "試行終了");
    assert.ok(desktopActions.includes(expected));
    if (observe) {
      assert.equal(desktopReport.source, scenario);
      assert.match(desktopReport.digest, /^[0-9a-f]{64}$/);
      assert.deepEqual(desktopActions, ["画面取得"]);
    } else assert.ok(desktopActions.includes("完了"));
  }
} finally {
  await app?.close();
  rmSync(home, { recursive: true, force: true });
}
