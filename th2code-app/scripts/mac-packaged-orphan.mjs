// TH2_BINARY must point to the executable inside the packaged .app.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import {
  existsSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { _electron as electron } from "playwright";

assert.equal(process.platform, "darwin");
assert.ok(process.env.TH2_BINARY, "TH2_BINARY required");
const binary = realpathSync(process.env.TH2_BINARY);
const env = { ...process.env };
for (const key of Object.keys(env))
  if (/^(GEMINI_|TH2_|ANTHROPIC_|OPENAI_|GOOGLE_|CODEX_|ELECTRON_|NODE_OPTIONS)/.test(key))
    delete env[key];

const sentinel = String.raw`#!/usr/bin/python3
import json, os, signal, sys, time
signal.alarm(30)
if "--dry-run" not in sys.argv:
    os._exit(2)
root = os.path.dirname(os.path.realpath(__file__))
cleanup = os.path.join(root, "cleanup")
supervisor, cli = os.getppid(), os.getpid()
if not os.fork():
    signal.alarm(30)
    os.setsid()
    if os.fork():
        os._exit(0)
    signal.alarm(30)
    os.setsid()
    signal.signal(signal.SIGTERM, signal.SIG_IGN)
    for fd in range(3):
        os.close(fd)
    while os.getppid() != 1:
        time.sleep(.005)
    ready = os.path.join(root, "ready")
    with open(ready + ".tmp", "w") as f:
        json.dump([supervisor, cli, os.getpid()], f)
    os.rename(ready + ".tmp", ready)
else:
    os.wait()
while not os.path.exists(cleanup) and os.path.isdir(root):
    time.sleep(.02)
os._exit(0)
`;

function snapshot(pids) {
  // The test runner is a positive control for ps, even after all three exit.
  const rows = execFileSync(
    "/bin/ps",
    ["-p", [process.pid, ...pids].join(","), "-o", "pid=,ppid=,pgid="],
    { encoding: "utf8", timeout: 1500 },
  )
    .trim()
    .split("\n")
    .map((line) => line.trim().split(/\s+/).map(Number));
  assert.ok(rows.some(([pid]) => pid === process.pid));
  return new Map(rows.map(([pid, parent, group]) => [pid, { parent, group }]));
}

async function until(check, message) {
  const deadline = Date.now() + 6000;
  do {
    if (check()) return;
    await delay(40);
  } while (Date.now() < deadline);
  assert.fail(message);
}

for (const mode of ["stopDesktop", "quit", "optOut"]) {
  if (process.argv.includes("--opt-out-only") && mode !== "optOut") continue;
  const home = mkdtempSync(join(tmpdir(), "th2-packaged-orphan-"));
  const file = join(home, "localdive");
  const marker = join(home, "ready");
  let app, pids;
  try {
    writeFileSync(file, sentinel, { mode: 0o700 });
    app = await electron.launch({
      executablePath: binary,
      chromiumSandbox: true,
      args: ["--user-data-dir=" + join(home, "profile")],
      env,
    });
    const page = await app.firstWindow();
    assert.ok(
      await app.evaluate(({ app, dialog }, path) => {
        dialog.showOpenDialog = async () => ({
          filePaths: [path],
          canceled: false,
        });
        return app.isPackaged;
      }, file),
      "packaged app required",
    );
    const state = await page.evaluate(() =>
      window.th2.send({
        type: "setDesktopOptIn",
        source: "localdive",
        enabled: true,
      }),
    );
    assert.equal(state.desktopOptIn.localdive, true);
    const started = Date.now();
    await page.evaluate(() => window.th2.send({ type: "desktop", task: "sentinel", dryRun: true }));
    await until(() => existsSync(marker), "sentinel did not become ready");
    pids = JSON.parse(readFileSync(marker, "utf8"));
    assert.ok(
      pids.length === 3 &&
        new Set(pids).size === 3 &&
        pids.every((pid) => Number.isSafeInteger(pid) && pid > 1),
    );
    const [supervisor, cli, orphan] = pids;
    const before = snapshot(pids);
    assert.ok(before.get(supervisor)?.parent === app.process().pid, "supervisor missing");
    assert.ok(before.get(cli)?.parent === supervisor, "CLI missing");
    assert.ok(
      before.get(orphan)?.parent === 1 && before.get(orphan)?.group === orphan,
      "orphan not detached",
    );
    console.log(
      mode,
      "READY packaged dry-run CLI started, orphan reparented to PID 1 with stdio closed",
    );
    if (mode === "stopDesktop") await page.evaluate(() => window.th2.send({ type: "stopDesktop" }));
    else if (mode === "optOut") {
      const disabled = await page.evaluate(() =>
        window.th2.send({
          type: "setDesktopOptIn",
          source: "localdive",
          enabled: false,
        }),
      );
      assert.equal(disabled.desktopOptIn.localdive, false);
      await page.waitForFunction(
        async () => (await window.th2.send({ type: "state" })).desktop === "停止済み",
        undefined,
        { timeout: 6000 },
      );
    } else {
      await app.close();
      app = undefined;
    }
    await until(() => snapshot(pids).size === 1, "supervisor, CLI or orphan survived");
    assert.ok(Date.now() - started < 25000, "too close to sentinel alarm to prove shutdown");
    console.log(mode, "PASS supervisor, CLI and orphan gone");
  } finally {
    // Never signal a PID from a file. Both sentinel processes observe this private marker.
    try {
      writeFileSync(join(home, "cleanup"), "");
      await app?.close();
      if (pids) await until(() => snapshot(pids).size === 1, "sentinel cleanup failed");
    } finally {
      rmSync(home, { recursive: true, force: true });
    }
  }
}
