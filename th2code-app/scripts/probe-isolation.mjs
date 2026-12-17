import {
  chooseProject,
  openProviders,
  openTeam,
  member,
  probe,
  verifyProviders,
} from "./packaged-web-ui.mjs";
import { _electron as electron } from "playwright";
import assert from "node:assert/strict";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  realpathSync,
  rmSync,
  symlinkSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { join, resolve } from "node:path";
import { tmpdir } from "node:os";
import { execFileSync } from "node:child_process";

assert.notEqual(process.platform, "win32", "POSIX test harness");
const cli = realpathSync(process.argv[2]);
const output = resolve(process.argv[3]);
const root = mkdtempSync(join(tmpdir(), "th2-probe-"));
const bin = join(root, "bin"),
  home = join(root, "profile"),
  guest = join(root, "guest");
const command = join(bin, "codex");
const report = {
  platform: process.platform,
  arch: process.arch,
  cli: execFileSync(cli, ["--version"], { encoding: "utf8" }).trim(),
  inference: false,
  checks: [],
};
let app;
try {
  for (const p of [bin, home, guest, output]) mkdirSync(p, { recursive: true });
  const env = { ...process.env, PATH: bin + ":/usr/bin:/bin" };
  for (const name of Object.keys(env))
    if (/^(GEMINI_|TH2_|ANTHROPIC_|OPENAI_|GOOGLE_|CODEX_)/.test(name)) delete env[name];
  assert.equal(existsSync(join(home, "sessions.db")), false);
  app = await electron.launch({
    chromiumSandbox: true,
    args: ["--user-data-dir=" + home, "."],
    env,
    timeout: 20000,
  });
  const page = await app.firstWindow();
  page.setDefaultTimeout(35000);
  const state = () => page.evaluate(() => window.th2.send({ type: "state" }));
  await app.evaluate(({ dialog }, dir) => {
    dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [dir] });
  }, guest);
  await chooseProject(page, guest);
  await openProviders(page);
  assert.equal((await verifyProviders(page)).length, 4);
  assert.equal((await state()).sessions.length, 0);
  assert.deepEqual(Object.values((await state()).health), Array(4).fill("未確認"));
  const failures = {
    "claude-code": /ENOENT|実行できません|未導入/,
    "gemini-api": /GEMINI_API_KEY/,
    antigravity: /ACP 接続失敗/,
  };
  const check = async (id, pattern) => {
    const result = await probe(page, id, (await state()).health[id]);
    assert.match(result.health[id], pattern);
    return result;
  };
  for (const [id, pattern] of Object.entries(failures)) await check(id, pattern);
  const missing = await check("codex", /起動・接続できません/);
  report.checks.push({ empty: true, missing: missing.health });
  // Run the installed CLI with a disposable, credential-free home. No logout.
  const quote = (s) => "'" + s.replaceAll("'", "'\\''") + "'";
  writeFileSync(
    command,
    "#!/bin/sh\nexport HOME=" +
      quote(guest) +
      " CODEX_HOME=" +
      quote(guest) +
      "\nexec " +
      quote(cli) +
      ' "$@"\n',
    { mode: 0o700 },
  );
  await check("codex", /ログインが必要/);
  report.checks.push({ signedOut: (await state()).health.codex });
  unlinkSync(command);
  symlinkSync(cli, command);
  const ready = await check("codex", /候補取得済み/);
  await openTeam(page);
  const model = ready.models.codex.at(-1);
  assert.ok(model && ready.models.codex.length > 1);
  await member(page, 0, "codex", model);
  const selection = page.getByLabel("親のモデル", { exact: true });
  const selected = "codex / " + model;
  for (const [id, pattern] of Object.entries(failures)) await check(id, pattern);
  assert.deepEqual((await state()).models, ready.models);
  assert.equal((await selection.innerText()).trim(), selected);
  await page.screenshot({ path: join(output, "isolation.png") });
  await page.getByRole("button", { name: "Select codex", exact: true }).click();
  const detail = page.locator("[data-provider-detail]");
  await detail.getByRole("heading", { name: "codex", exact: true }).waitFor();
  await detail.getByRole("button", { name: "切断", exact: true }).click();
  await page
    .locator('[role="alertdialog"],[role="dialog"]')
    .filter({ hasText: "codex を切断しますか？" })
    .getByRole("button", { name: /^(Confirm|確認|OK)$/ })
    .click();
  await detail.getByText("未接続", { exact: true }).waitFor();
  await selection.filter({ hasText: "選び直してください" }).waitFor();
  assert.equal((await selection.innerText()).trim(), "選び直してください");
  assert.ok(!(await state()).models.codex.includes(model));
  await check("codex", /候補取得済み/);
  await selection.filter({ hasText: selected }).waitFor();
  assert.equal((await selection.innerText()).trim(), selected);
  assert.equal(await selection.getAttribute("aria-invalid"), null);
  assert.equal((await state()).sessions.length, 0);
  report.checks.push({
    reconnected: true,
    model,
    models: ready.models.codex,
    otherFailuresPreservedSelection: true,
  });
  writeFileSync(join(output, "isolation.json"), JSON.stringify(report, null, 2) + "\n");
  console.log(report);
} catch (e) {
  if (app)
    console.error(
      await (
        await app.firstWindow()
      )
        .evaluate(async () => (await window.th2.send({ type: "state" })).health)
        .catch(() => null),
    );
  throw e;
} finally {
  await app?.close();
  rmSync(root, { recursive: true, force: true });
}
