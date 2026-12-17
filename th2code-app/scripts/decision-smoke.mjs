import { _electron as electron } from "playwright";
import { execFileSync } from "node:child_process";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { tmpdir } from "node:os";

execFileSync(process.execPath, ["scripts/build.mjs", "replay"]);
const home = mkdtempSync(join(tmpdir(), "th2-decision-"));
let app;
try {
  app = await electron.launch({
    chromiumSandbox: true,
    args: ["--user-data-dir=" + home, resolve(".audit/replay/main.cjs")],
    env: {
      ...process.env,
      TH2_FIXTURE: home,
      GEMINI_API_KEY: "FAKE-DECISION-TEST",
      TH2_GEMINI_SECONDARY_KEY: "",
      TH2_EXPECT_REFERENCE: JSON.stringify(["keep-marker"]),
      TH2_REJECT_REFERENCE: "reject-marker",
    },
  });
  const page = await app.firstWindow();
  page.setDefaultTimeout(12000);
  await app.evaluate(() => {
    globalThis.testDecisions = [];
    globalThis.fetch = async (input, init) => {
      const request = new Request(input, init);
      if (request.url !== "https://generativelanguage.googleapis.com/v1beta/decisions")
        throw Error("unexpected call");
      const requestBody = await request.json();
      const index = globalThis.testDecisions.push(requestBody);
      return Response.json({
        answers: {
          match: {
            type: "noul",
            confidence: 0.95,
            noul: [0.2, 0.7, 0.699][index - 1],
          },
        },
      });
    };
  });
  const input = page.getByRole("textbox", { name: "依頼内容", exact: true });
  const menu = page.getByRole("navigation", { name: "設定メニュー" });
  const openSettings = async () => {
    await page.keyboard.press("ControlOrMeta+,");
    await page.locator("#pane-connections").waitFor();
  };
  const closeSettings = async () => {
    await page.keyboard.press("Escape");
    await page.getByRole("dialog", { name: "設定" }).waitFor({ state: "detached" });
  };
  const openRouting = async () => {
    await openSettings();
    await menu.getByRole("button", { name: "ルーティング", exact: true }).click();
    await page.locator("#decision").filter({ hasText: "Gemini Decision 2 ・ オフ" }).waitFor();
  };
  await input.waitFor();
  await openSettings();
  for (const i of [0, 1])
    await page.locator("article.conn").nth(i).getByText("再確認", { exact: true }).click();
  await page
    .getByText(/モデル 1 件/)
    .nth(1)
    .waitFor();
  await menu.getByRole("button", { name: "チーム", exact: true }).click();
  await page.getByRole("button", { name: "単独実行", exact: true }).click();
  await closeSettings();
  await input.fill("日本語のテスト");
  await openRouting();
  const toggle = page.getByLabel("今回の判定のために Google への送信に同意する");
  assert.equal(await toggle.isChecked(), false);
  await toggle.check();
  await page.getByLabel("軽量モデル").selectOption({ label: "codex / codex-local" });
  await page.getByLabel(/資料候補/).fill("keep-marker\n---\nreject-marker");
  assert.deepEqual(await app.evaluate(() => globalThis.testDecisions), []);
  await closeSettings();
  await page.getByRole("button", { name: "この担当で実行開始", exact: true }).click();
  await page.getByRole("log", { name: "イベントログ" }).waitFor();
  await openRouting();
  await page.getByText(/難易度 0.20.*資料 1\/2/).waitFor();
  assert.equal(await toggle.isChecked(), false);
  let state;
  for (const end = Date.now() + 12000; ;) {
    state = await page.evaluate(() => window.th2.send({ type: "state" }));
    if (state.sessions[0]?.status !== "running" || Date.now() > end) break;
    await new Promise((r) => setTimeout(r, 100));
  }
  assert.equal(state.sessions.length, 1);
  // The replay lead throws unless it received only the adopted reference.
  assert.equal(state.sessions[0].status, "succeeded");
  assert.equal(state.sessions[0].members[0].target.effort, "low");
  assert.equal(state.sessions[0].members[0].target.provider, "codex");
  assert.doesNotMatch(JSON.stringify(state), /keep-marker|reject-marker|FAKE-DECISION-TEST/);
  const calls = await app.evaluate(() => globalThis.testDecisions);
  assert.equal(calls.length, 3);
  assert.match(JSON.stringify(calls[1]), /keep-marker/);
  assert.match(JSON.stringify(calls[2]), /reject-marker/);
  assert.doesNotMatch(JSON.stringify(calls), /FAKE-DECISION-TEST/);
  await app.close();
  app = undefined;
  assert.doesNotMatch(
    readFileSync(join(home, "sessions.db"), "latin1"),
    /keep-marker|reject-marker|FAKE-DECISION-TEST/,
  );
  console.log(
    "Electron Decision 2 replay PASS 3 SDK requests, zero network, 1/2 retained, Codex low, opt-in reset, no raw markers in state or DB",
  );
} finally {
  await app?.close();
  rmSync(home, { recursive: true, force: true });
}
