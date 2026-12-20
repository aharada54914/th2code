import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { once } from "node:events";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test, { type TestContext } from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import {
  detached,
  ownedCommand,
  ownGroup,
  stopSubgroups,
  terminateOwnedGroup,
} from "../adapters/process-group.ts";

// The daemon exits on its own cleanup marker. Never signal a reparented PID.
const fixture = String.raw`
import os, signal, time
signal.alarm(45)
if not os.fork():
    signal.alarm(45)
    os.setsid()
    if os.fork():
        os._exit(0)
    signal.alarm(45)
    os.setsid()
    signal.signal(signal.SIGTERM, signal.SIG_IGN)
    for fd in range(3):
        os.close(fd)
    while os.getppid() != 1:
        time.sleep(.005)
    with open("pid.tmp", "w") as f:
        f.write(str(os.getpid()))
    os.rename("pid.tmp", "pid")
    while not os.path.exists("cleanup"):
        time.sleep(.01)
    os._exit(0)
os.wait()
while not os.path.exists("finish"):
    time.sleep(.01)
os._exit(17)
`;

// Include our own PID so a missing daemon cannot mask a failed ps.
function status(pid: number) {
  const rows = execFileSync("/bin/ps", ["-p", process.pid + "," + pid, "-o", "pid=,ppid=,pgid="], {
    encoding: "utf8",
    timeout: 1500,
  })
    .trim()
    .split("\n")
    .map((row) => row.trim().split(/\s+/).map(Number));
  assert.ok(rows.some((row) => row[0] === process.pid));
  return rows.find((row) => row[0] === pid);
}

async function gone(pid: number, message: string, deadline = Date.now() + 6000) {
  while (Date.now() < deadline && status(pid)) await delay(40);
  assert.equal(status(pid), undefined, message);
}

function readPid(path: string) {
  const pid = Number(readFileSync(path, "utf8"));
  assert.ok(Number.isSafeInteger(pid) && pid > 1);
  return pid;
}

async function launch(t: TestContext, host = false) {
  const [file, args] = ownedCommand("/usr/bin/python3", ["-I", "-S", "-c", fixture], {});
  const cwd = mkdtempSync(join(tmpdir(), "th2-mac-orphan-"));
  const controller = new AbortController();
  const child = host
    ? spawn(
        process.execPath,
        [
          "--input-type=module",
          "-e",
          `
        import {spawn} from "node:child_process";
        import {writeFileSync} from "node:fs";
        const worker = spawn(${JSON.stringify(file)}, [String(process.pid), ...${JSON.stringify(args.slice(1))}], {detached:true, stdio:"ignore"});
        writeFileSync("worker", String(worker.pid));
    `,
        ],
        { cwd, stdio: "ignore" },
      )
    : ownGroup(spawn(file, args, { cwd, detached, stdio: "ignore" }), controller.signal);
  const closed = once(child, "close");
  void closed.catch(() => {});
  const pidFile = join(cwd, "pid");
  t.after(async () => {
    try {
      writeFileSync(join(cwd, "cleanup"), "");
      writeFileSync(join(cwd, "finish"), "");
      child.kill("SIGKILL");
      if (existsSync(pidFile)) await gone(readPid(pidFile), "daemon cleanup failed");
    } finally {
      rmSync(cwd, { recursive: true, force: true });
    }
  });
  const deadline = Date.now() + 8000;
  while (Date.now() < deadline && !existsSync(pidFile)) await delay(20);
  const pid = readPid(pidFile);
  const worker = host ? readPid(join(cwd, "worker")) : Number(child.pid);
  assert.ok(worker);
  function assertRunning() {
    assert.deepEqual(status(pid), [pid, 1, pid]);
    assert.deepEqual(status(worker), [worker, host ? child.pid : process.pid, worker]);
    assert.equal(child.exitCode, null);
    assert.equal(child.signalCode, null);
  }
  assertRunning();
  return {
    assertRunning,
    async stop(mode: string) {
      if (mode === "abort") {
        controller.abort();
        child.kill("SIGTERM");
      } else if (mode === "desktop") {
        stopSubgroups(child);
        terminateOwnedGroup(child);
      } else if (mode === "exit") writeFileSync(join(cwd, "finish"), "");
      else assert.ok(child.kill("SIGKILL"));
      const [code, signal] = await closed;
      if (mode === "exit") assert.equal(code, 17);
      const message = "orphan still present (pid, ppid, pgid)";
      if (host) {
        assert.equal(signal, "SIGKILL");
        const deadline = Date.now() + 6000;
        await gone(worker, "supervisor survived host death", deadline);
        await gone(pid, message, deadline);
      } else {
        for (let i = 0; i < 40 && status(pid); i++) await delay(20);
        assert.equal(status(pid), undefined, message);
      }
    },
  };
}

const options = { skip: process.platform !== "darwin", timeout: 30000 };
for (const mode of ["abort", "exit", "desktop", "escalate", "host"]) {
  test("A07 macOS double fork reparented before " + mode, options, async (t) => {
    const sibling = spawn(process.execPath, ["-e", "setTimeout(()=>{},45000)"], {
      detached,
      stdio: "ignore",
    });
    t.after(() => {
      sibling.kill("SIGKILL");
    });
    const cli = await launch(t, mode === "host");
    await cli.stop(mode);
    assert.ok(sibling.pid);
    assert.deepEqual(status(sibling.pid), [sibling.pid, process.pid, sibling.pid]);
  });
}

test("A07 macOS stopping one CLI preserves the other CLI and its daemon", options, async (t) => {
  const first = await launch(t);
  const second = await launch(t);
  first.assertRunning();
  await first.stop("desktop");
  second.assertRunning();
  await second.stop("exit");
});
