// POSIX diagnostic. All signals go to the original process.kill implementation.
import { Desktop } from "../host/desktop.ts";
import { mkdtempSync, writeFileSync, rmSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { setTimeout as delay } from "node:timers/promises";
import { ChildProcess } from "node:child_process";
if (process.platform === "win32") throw Error("POSIX sentinel required");
const kill = process.kill,
  emit = ChildProcess.prototype.emit,
  log = [];
process.kill = function (...args) {
  try {
    const result = kill.apply(process, args);
    if (args[1]) log.push(["kill", ...args, result]);
    return result;
  } catch (e) {
    if (args[1]) log.push(["kill", ...args, e.code]);
    throw e;
  }
};
ChildProcess.prototype.emit = function (ev, ...args) {
  if (["error", "exit", "close"].includes(ev))
    log.push([ev, this.pid, ...args.map((a) => a?.message || a)]);
  return emit.call(this, ev, ...args);
};
let count = 0,
  stop = false;
async function run() {
  const dir = mkdtempSync(join(tmpdir(), "th2-race-")),
    bin = join(dir, "localdive"),
    mark = join(dir, "pid");
  const d = new Desktop();
  try {
    writeFileSync(
      bin,
      `#!/usr/bin/env node
const p=require('node:child_process').spawn(process.execPath,['-e','setTimeout(()=>{},10000)'],{stdio:'ignore'});
require('node:fs').writeFileSync(${JSON.stringify(mark)},String(p.pid));
setTimeout(()=>{},10000);
`,
      { mode: 0o700 },
    );
    for (let i = 0; i < 24 && !stop; i++) {
      d.run(bin, "wait", true);
      let pid;
      for (let n = 0; n < 200 && !pid; n++) {
        await delay(5);
        try {
          pid = Number(readFileSync(mark));
        } catch {}
      }
      if (!pid) throw Error("no marker");
      rmSync(mark);
      process.kill(pid, 0);
      d.stop();
      for (let n = 0; n < 200 && d.status === "停止中"; n++) await delay(10);
      count++;
      if (d.status !== "停止済み") {
        stop = true;
        console.log(d.status, pid, log.slice(-28));
        break;
      }
    }
  } finally {
    await d.shutdown();
    rmSync(dir, { recursive: true, force: true });
  }
}
await Promise.all(Array.from({ length: 4 }, run));
process.kill = kill;
ChildProcess.prototype.emit = emit;
console.log("attempts", count, "fail", stop, "errors", log.filter((a) => a[0] === "error").length);

if (count !== 96 || stop || log.some((a) => a[0] === "error")) process.exitCode = 1;
