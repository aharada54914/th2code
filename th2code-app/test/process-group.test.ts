import childProcess, { spawn } from "node:child_process";
import { syncBuiltinESMExports } from "node:module";
import { ownGroup, stopSubgroups } from "../adapters/process-group.ts";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, writeFileSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import test from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { agy } from "../adapters/agy.ts";
import { claude } from "../adapters/claude.ts";
import { codex } from "../adapters/codex.ts";
import type { Context } from "../contract.ts";

function alive(pid: number) {
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === "ESRCH") return false;
    throw err;
  }
}
async function waitUntil(check: () => boolean) {
  for (let i = 0; i < 200; i++) {
    if (check()) return;
    await delay(10);
  }
  assert.fail("A07 CLI descendant did not reach expected state");
}

for (const separate of [false, true])
  for (const [bin, adapter] of Object.entries({ agy, claude, codex })) {
    test(
      "A07 " +
        bin +
        (separate ? " separate session" : " same group") +
        " cancellation cleans a SIGTERM-resistant helper without inherited pipes",
      {
        skip: process.platform === "win32",
        timeout: 10000,
      },
      async (t) => {
        const cwd = mkdtempSync(join(tmpdir(), "group-"));
        const ready = join(cwd, "ready");
        const controller = new AbortController();
        const sibling = spawn(process.execPath, ["-e", "setTimeout(()=>{}, 15000)"], {
          detached: true,
          stdio: "ignore",
        });
        t.after(() => {
          sibling.kill("SIGKILL");
        });
        t.after(() => {
          controller.abort();
          if (existsSync(ready))
            for (const pid of JSON.parse(readFileSync(ready, "utf8")))
              if (Number.isSafeInteger(pid) && pid > 1 && pid !== process.pid && alive(pid))
                process.kill(pid, "SIGKILL");
          rmSync(cwd, { recursive: true, force: true });
        });
        writeFileSync(
          join(cwd, bin),
          `#!/usr/bin/env node
require("node:child_process").spawn(process.execPath,["-e",\`
process.on("SIGTERM",()=>{});
setInterval(()=>{},500);
require("node:fs").writeFileSync("ready",JSON.stringify([Number(process.argv[1]),process.pid]));
\`,String(process.pid)],{stdio:"ignore",detached:${separate}});
process.stdin.resume();
process.stdin.on("end",()=>{if("${bin}"!=="claude")process.exit(0)});
setInterval(()=>{},500);
`,
          { mode: 0o700 },
        );
        const c: Context = {
          cwd,
          signal: controller.signal,
          env: { PATH: cwd + ":" + dirname(process.execPath) },
          emit: () => {},
          ask: async () => assert.fail(),
          tool: async () => assert.fail(),
        };
        const pending = adapter.models(c).then(
          () => null,
          (err: unknown) => err,
        );
        await waitUntil(() => existsSync(ready) && readFileSync(ready, "utf8").endsWith("]"));
        const [leader, child] = JSON.parse(readFileSync(ready, "utf8"));
        assert.ok(leader > 1 && child > 1 && leader !== child && alive(leader) && alive(child));
        controller.abort();
        const error = await pending;
        assert.ok(
          error instanceof Error && /cancel|abort|停止/i.test(error.name + error.message),
          String(error),
        );
        await waitUntil(() => !alive(leader) && !alive(child));
        assert.ok(sibling.pid && alive(sibling.pid));
      },
    );
  }

test(
  "A07 never signals a sibling when the second ownership check differs",
  {
    skip: process.platform === "win32",
  },
  async (t) => {
    const start = () =>
      spawn(process.execPath, ["-e", "setTimeout(()=>{},5000)"], {
        detached: true,
        stdio: "ignore",
      });
    const leader = ownGroup(start()),
      sibling = start();
    const root = leader.pid,
      other = sibling.pid;
    const signals: number[] = [];
    const kill = process.kill;
    const intercept = t.mock.method(
      process,
      "kill",
      (pid: number, signal: NodeJS.Signals | number) => {
        if (signal === "SIGKILL") {
          signals.push(pid);
          return true;
        }
        return kill(pid, signal);
      },
    );
    let count = 0;
    const snapshot = t.mock.method(
      childProcess,
      "execFileSync",
      () =>
        `${root} ${process.pid} ${root}\n${other} ${++count === 1 ? root : process.pid} ${other}\n`,
    );
    try {
      syncBuiltinESMExports();
      assert.ok(root && other);
      assert.throws(() => stopSubgroups(leader), /再確認/);
      assert.equal(count, 2);
      assert.deepEqual(signals, []);
      assert.ok(alive(other));
    } finally {
      snapshot.mock.restore();
      syncBuiltinESMExports();
      intercept.mock.restore();
      leader.kill("SIGKILL");
      sibling.kill("SIGKILL");
    }
  },
);
