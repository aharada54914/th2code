import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import {
  detached,
  ownedCommand,
  ownGroup,
  stopSubgroups,
  terminateOwnedGroup,
} from "../adapters/process-group.ts";

const fixture = String.raw`
import os, signal, time
signal.alarm(15)
if not os.fork():
    os.setsid()
    middle = os.getpid()
    if os.fork():
        os._exit(0)
    os.setsid()
    signal.alarm(15)
    while os.getppid() == middle:
        time.sleep(.001)
    signal.signal(signal.SIGTERM, signal.SIG_IGN)
    for fd in range(3):
        os.close(fd)
    with open("pid.tmp", "w") as f:
        f.write(str(os.getpid()))
    os.rename("pid.tmp", "pid")
    signal.pause()
os.wait()
while not os.path.exists("finish"):
    time.sleep(.01)
os._exit(17)
`;

for (const mode of ["abort", "escalate", "desktop", "exit", "host", "fallback"]) {
  test(
    "A07 Linux double fork adopted before " + mode,
    {
      skip: process.platform !== "linux",
      timeout: 10000,
    },
    async (t) => {
      const cwd = mkdtempSync(join(tmpdir(), "th2-orphan-"));
      const controller = new AbortController();
      const sibling = spawn(process.execPath, ["-e", "setTimeout(()=>{},15000)"], {
        detached,
        stdio: "ignore",
      });
      t.after(() => {
        controller.abort();
        sibling.kill("SIGKILL");
        rmSync(cwd, { recursive: true, force: true });
      });
      const [file, args] = ownedCommand("/usr/bin/python3", ["-I", "-S", "-c", fixture], {});
      if (mode === "fallback") {
        assert.match(args[3], /thread-self\/children/);
        args[3] = args[3].replace("thread-self/children", "thread-self/no-children");
      }
      const child =
        mode === "host"
          ? spawn(
              process.execPath,
              [
                "--input-type=module",
                "-e",
                `
				import {spawn} from "node:child_process";
				import {writeFileSync} from "node:fs";
				const args = ${JSON.stringify(args)};
				args[4] = String(process.pid);
				const worker = spawn(${JSON.stringify(file)}, args, {detached:true, stdio:"ignore"});
				writeFileSync("worker", String(worker.pid));
			`,
              ],
              { cwd, stdio: "ignore" },
            )
          : ownGroup(spawn(file, args, { cwd, detached, stdio: "ignore" }), controller.signal);
      const closed = once(child, "close");
      const pidFile = join(cwd, "pid");
      for (let n = 0; n < 300 && !existsSync(pidFile); n++) await delay(10);
      const pid = Number(readFileSync(pidFile, "utf8"));
      const worker =
        mode === "host" ? Number(readFileSync(join(cwd, "worker"), "utf8")) : child.pid;
      const status = "/proc/" + pid + "/status";
      assert.match(readFileSync(status, "utf8"), new RegExp("^PPid:\\s+" + worker + "$", "m"));
      if (mode === "host" || mode === "escalate") child.kill("SIGKILL");
      else if (mode === "abort") controller.abort();
      else if (mode === "desktop") {
        assert.deepEqual(stopSubgroups(child), []);
        terminateOwnedGroup(child);
      } else writeFileSync(join(cwd, "finish"), "");
      const [code] = await closed;
      if (mode === "exit" || mode === "fallback") assert.equal(code, 17);
      if (mode === "host") for (let n = 0; n < 300 && existsSync(status); n++) await delay(10);
      assert.ok(!existsSync(status), "orphan still present");
      assert.ok(sibling.kill(0));
    },
  );
}
