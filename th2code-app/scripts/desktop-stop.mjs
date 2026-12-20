// Exercise real Electron IPC with delayed native-dialog replies. The only
// executable is a temporary sentinel, never a screen or input tool.
import { _electron as electron } from "playwright";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { setTimeout as delay } from "node:timers/promises";
import assert from "node:assert/strict";

assert.notEqual(process.platform, "win32", "POSIX sentinel required");
const home = mkdtempSync(join(tmpdir(), "th2-dialog-"));
const marker = join(home, "spawned");
let app;
try {
  for (const source of ["freefall", "localdive"]) {
    writeFileSync(
      join(home, source),
      `#!/usr/bin/env node
require("node:fs").writeFileSync(${JSON.stringify(marker)}, JSON.stringify({pid:process.pid,cwd:process.cwd()}));
setInterval(()=>{},1000);
`,
      { mode: 0o700 },
    );
  }
  const env = { ...process.env };
  for (const key of Object.keys(env))
    if (/^(GEMINI_|TH2_|ANTHROPIC_|OPENAI_|GOOGLE_|CODEX_)/.test(key)) delete env[key];
  const binary = process.env.TH2_BINARY;
  app = await electron.launch({
    chromiumSandbox: true,
    executablePath: binary,
    args: ["--user-data-dir=" + home, ...(binary ? [] : ["."])],
    env,
  });
  const page = await app.firstWindow();
  const send = (cmd) => page.evaluate((c) => window.th2.send(c), cmd);
  for (const source of ["freefall", "localdive"]) {
    const state = await send({
      type: "setDesktopOptIn",
      source,
      enabled: true,
    });
    assert.equal(state.desktopOptIn[source], true);
  }
  const until = async (check) => {
    for (let n = 0; n < 150; n++) {
      if (await check()) return;
      await delay(20);
    }
    assert.fail("Timed out waiting for desktop transition");
  };
  for (const [source, phase] of [
    ["freefall", "picker"],
    ["localdive", "picker"],
    ["localdive", "confirmation"],
  ]) {
    await app.evaluate(
      ({ dialog }, { path, phase }) => {
        const selected = { filePaths: [path], canceled: false };
        const defer = (value) =>
          new Promise((resolve) => {
            dialog.releaseTest = () => resolve(value);
          });
        dialog.releaseTest = null;
        dialog.showOpenDialog = async () => (phase === "picker" ? defer(selected) : selected);
        dialog.showMessageBox = async () => defer({ response: 1 });
      },
      { path: join(home, source), phase },
    );
    const cmd =
      phase === "picker"
        ? { type: "observeDesktop", source }
        : { type: "desktop", task: "sentinel", dryRun: false };
    const pending = send(cmd);
    await until(() => app.evaluate(({ dialog }) => Boolean(dialog.releaseTest)));
    await send({ type: "stopDesktop" });
    await app.evaluate(({ dialog }) => dialog.releaseTest());
    const result = await pending;
    assert.equal(result.desktop, "停止済み");
    assert.equal(result.desktopReport.digest, "");
    assert.deepEqual(result.desktopActions, []);
    assert.equal(existsSync(marker), false);
    console.log("PASS stopped before", source, phase);
  }
  await send({ type: "desktop", task: "sentinel", dryRun: true });
  await until(() => existsSync(marker) && readFileSync(marker, "utf8").endsWith("}"));
  const { pid, cwd } = JSON.parse(readFileSync(marker, "utf8"));
  await app.close();
  app = null;
  assert.throws(() => process.kill(pid, 0), { code: "ESRCH" });
  assert.equal(existsSync(cwd), false);
  console.log("PASS fresh preview started, quit reaped child and removed isolated home");
} finally {
  await app?.close();
  rmSync(home, { recursive: true, force: true });
}
