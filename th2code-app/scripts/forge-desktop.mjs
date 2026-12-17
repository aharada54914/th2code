import { openLabs, closeSettings, chooseProject } from "./packaged-web-ui.mjs";
import { _electron as electron } from "playwright";
import { strict as assert } from "node:assert";
import { createHash } from "node:crypto";
import { mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { tmpdir } from "node:os";
const [binary, cli, valid, broken] = process.argv.slice(2).map((p) => resolve(p));
const digest = (data) => createHash("sha256").update(data).digest("hex");
function tree(root) {
  const result = [];
  for (const e of readdirSync(root, { withFileTypes: true, recursive: true })) {
    const path = join(e.parentPath, e.name);
    if (e.isFile()) result.push([path.slice(root.length), digest(readFileSync(path))]);
    else assert.ok(e.isDirectory());
  }
  return digest(JSON.stringify(result.sort()));
}
const before = [tree(valid), tree(broken)];
const home = mkdtempSync(join(tmpdir(), "th2-forge-"));
const env = { ...process.env };
delete env.GEMINI_API_KEY;
delete env.TH2_GEMINI_SECONDARY_KEY;
const app = await electron.launch({
  chromiumSandbox: true,
  executablePath: binary,
  args: ["--user-data-dir=" + home],
  env,
});
try {
  const page = await app.firstWindow();
  page.setDefaultTimeout(10000);
  await app.evaluate(
    (_, { cli, node }) => {
      const proto = process.getBuiltinModule("node:child_process").ChildProcess.prototype;
      const original = proto.spawn;
      globalThis.observedForge = [];
      proto.spawn = function (options) {
        if (options.args.includes(cli)) {
          if (
            options.file !== node ||
            options.envPairs.some((pair) => pair.startsWith("ELECTRON_RUN_AS_NODE="))
          )
            throw Error("unexpected Forge runtime");
          globalThis.observedForge.push(options.args.slice(options.args.indexOf(cli) + 1));
        }
        return original.call(this, options);
      };
    },
    { cli, node: process.execPath },
  );
  const calls = () => app.evaluate(() => globalThis.observedForge);
  const pick = async (p, button) => {
    await app.evaluate(
      ({ dialog }, path) => {
        dialog.showOpenDialog = async () => ({
          canceled: false,
          filePaths: [path.shift()],
        });
      },
      p === cli ? [cli, process.execPath] : [p],
    );
    if (button) await button.click();
    else await chooseProject(page, p);
  };
  const toggle = page.getByLabel("Forge Harness を使う");
  const state = page
    .locator('[data-slot="settings-row"]')
    .filter({ has: toggle })
    .getByRole("status");
  const check = async (text) => state.filter({ hasText: text }).waitFor();
  await openLabs(page);
  await check("プロジェクトを選択してください");
  assert.equal(await toggle.getAttribute("aria-checked"), "false");
  await closeSettings(page);
  const change = async (path) => {
    await pick(path);
    await openLabs(page, false);
    await check("無効");
  };
  await change(valid);
  assert.deepEqual(await calls(), []);
  await pick(cli, toggle);
  await check("CHG-004");
  const ids = (await state.innerText()).match(/CHG-\d+/g);
  assert.deepEqual(ids.sort(), ["CHG-001", "CHG-002", "CHG-003", "CHG-004"]);
  await check("Git 未照合");
  const display = await state.innerText();
  await app.evaluate(({ dialog }) => {
    dialog.showOpenDialog = async () => {
      throw Error("unexpected picker");
    };
  });
  await page.getByRole("button", { name: "状態を更新" }).click();
  await state.filter({ hasText: "CHG-004", hasNotText: display }).waitFor();
  assert.equal(await state.count(), 1);
  await closeSettings(page);
  await change(broken);
  await pick(cli, toggle);
  await check("取得失敗");
  assert.doesNotMatch(await state.innerText(), /CHG-/);
  await toggle.click();
  await check("無効");
  await closeSettings(page);
  await change(valid);
  const observed = await calls();
  assert.deepEqual(
    observed,
    Array.from({ length: 3 }, () => [
      ["--version", "--json"],
      ["status", "--json"],
    ]).flat(),
  );
  assert.deepEqual([tree(valid), tree(broken)], before);
  writeFileSync(
    "artifacts/verification/forge-desktop.json",
    JSON.stringify(
      {
        nodeVersion: process.version,
        cliSha256: digest(readFileSync(cli)),
        asar: digest(readFileSync(join(binary, "../../Resources/app.asar"))),
        ids,
        unchangedTrees: before,
        observed,
        manualRefresh: true,
        projectChangeResets: true,
        incompleteRejected: true,
        disabled: true,
        dialog: "path selection injected",
        platform: process.platform,
      },
      null,
      2,
    ),
  );
  console.log("PASS Forge desktop");
} finally {
  await app.close();
  rmSync(home, { recursive: true, force: true });
}
