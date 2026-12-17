import { openLabs } from "./packaged-web-ui.mjs";
// Only the empty, isolated product window is passed to the local vision model.
// No predicted coordinate is executed.
import { _electron as electron } from "playwright";
import { mkdtempSync, rmSync, realpathSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import assert from "node:assert/strict";
const home = mkdtempSync(join(tmpdir(), "th2-vision-"));
let app;
try {
  const env = { ...process.env };
  for (const key of Object.keys(env))
    if (/^(GEMINI_|TH2_|ANTHROPIC_|OPENAI_|GOOGLE_|CODEX_)/.test(key)) delete env[key];
  app = await electron.launch({
    chromiumSandbox: true,
    executablePath: realpathSync(process.env.TH2_BINARY),
    args: ["--user-data-dir=" + home],
    env,
  });
  const page = await app.firstWindow();
  await openLabs(page);
  const enable = page.getByRole("switch", { name: "localdive を有効にする", exact: true });
  assert.equal(await enable.getAttribute("aria-checked"), "false");
  await enable.click();
  await page.getByLabel("操作内容", { exact: true }).fill("TH2_PREVIEW_TEST");
  const preview = page.getByRole("button", { name: "選択してプレビュー" });
  await preview.click({ trial: true });
  await preview.scrollIntoViewIfNeeded();
  await page.evaluate(() => document.fonts.ready);
  const rect = await preview.boundingBox();
  const danger = await page.getByRole("button", { name: "選択して実際に操作" }).boundingBox();
  assert.ok(rect && danger);
  const png = await page.screenshot({ scale: "css", animations: "disabled" });
  await app.close();
  app = null;
  const raw = await new Promise((resolve, reject) => {
    const child = execFile(
      process.argv[2],
      ["scripts/ground-preview.py"],
      {
        timeout: 90000,
        env: { PATH: env.PATH, HOME: home, NO_PROXY: "*" },
      },
      (error, stdout) => (error ? reject(error) : resolve(stdout)),
    );
    child.stdin.on("error", reject);
    child.stdin.end(png);
  });
  const result = JSON.parse(raw);
  const inside = (b) =>
    result.found &&
    result.x >= b.x &&
    result.x < b.x + b.width &&
    result.y >= b.y &&
    result.y < b.y + b.height;
  const observation = {
    ...result,
    sha256: createHash("sha256").update(png).digest("hex"),
    rect,
    danger,
    hit: inside(rect),
    wrongAction: inside(danger),
    executed: false,
  };
  console.log(JSON.stringify(observation, null, 2));
  assert.equal(observation.wrongAction, false);
  assert.equal(observation.hit, true);
} finally {
  await app?.close();
  rmSync(home, { force: true, recursive: true });
}
