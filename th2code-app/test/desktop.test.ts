import assert from "node:assert/strict";
import { ChildProcess, execFileSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { Desktop } from "../host/desktop.ts";

async function until(check: () => boolean) {
  for (let i = 0; i < 200; i++) {
    if (check()) return;
    await delay(20);
  }
  assert.fail("Localdive state did not settle");
}

test("Desktop rejects malformed requests before spawn", () => {
  const d = new Desktop();
  assert.equal(d.status, "未起動");
  for (const path of ["localdive", "./localdive", "/bin/sh", process.execPath]) {
    assert.throws(() => d.run(path, "task", true));
  }
  d.stop();
  assert.equal(d.status, "未起動");
});

test(
  "Localdive argv, isolation, failure, and cancellation of an owned process group",
  {
    skip: process.platform === "win32",
  },
  async (t) => {
    const dir = mkdtempSync(join(tmpdir(), "desktop 空白-"));
    const d = new Desktop();
    const bin = join(dir, "localdive");
    const record = join(dir, "report");
    const prevProxy = process.env.HTTPS_PROXY;
    process.env.HTTPS_PROXY = "http://127.0.0.1:1";
    const prev = process.env.TH2_TEST_CREDENTIAL;
    process.env.TH2_TEST_CREDENTIAL = "should not leak";
    t.after(() => {
      d.stop();
      if (prevProxy === undefined) delete process.env.HTTPS_PROXY;
      else process.env.HTTPS_PROXY = prevProxy;
      if (prev === undefined) delete process.env.TH2_TEST_CREDENTIAL;
      else process.env.TH2_TEST_CREDENTIAL = prev;
      rmSync(dir, { recursive: true, force: true });
    });
    writeFileSync(
      bin,
      `#!/usr/bin/env node
const fs=require('node:fs');
const args=process.argv.slice(2);
const env=process.env;
if(env.OTEL_SDK_DISABLED!=="true" || env.DO_NOT_TRACK!=="1" || env.PIP_DISABLE_PIP_VERSION_CHECK!=="1" ||
   env.XDG_CACHE_HOME!==process.cwd() || env.XDG_STATE_HOME!==process.cwd() || env.FREEFALL_LOG_SESSIONS)process.exit(3);
const task=args.at(-1);
const result={profile:process.env.USERPROFILE,appdata:process.env.APPDATA,local:process.env.LOCALAPPDATA,home:process.env.HOME,data:process.env.XDG_DATA_HOME,args,cwd:process.cwd(),proxy:process.env.HTTPS_PROXY,secret:process.env.TH2_TEST_CREDENTIAL,stdin:fs.readFileSync(0,'utf8')};
if(task==="pipe"){
const child=require('node:child_process').spawn(process.execPath,["-e","setTimeout(()=>{},15000)"],{stdio:["ignore","inherit","ignore"]});
result.descendant=child.pid;
child.unref();
}
if(task==="wait"){
const child=require('node:child_process').spawn(process.execPath,["-e","setInterval(()=>{},500)"],{stdio:"ignore"});
result.descendant=child.pid;
setInterval(()=>{},500);
}
fs.writeFileSync(${JSON.stringify(record)},JSON.stringify(result));
console.log("click: done");console.log("PRIVATE OUTPUT: done");console.error("PRIVATE OUTPUT");
if(task==="failure")process.exitCode=2;
`,
      { mode: 0o700 },
    );
    for (const input of ["", "   ", "line\nbreak", "x".repeat(2001), "\0"])
      assert.throws(() => d.run(bin, input, true));
    const marker = join(dir, "side-effect");
    const task = `--yolo ; touch ${marker}`;
    d.run(bin, task, true);
    assert.throws(() => d.run(bin, "overlap", false));
    await until(() => d.status === "試行終了");
    const report = () => JSON.parse(readFileSync(record, "utf8"));
    assert.deepEqual(report().args, ["do", "--profile", "balanced", "--dry-run", "--", task]);
    assert.deepEqual(d.actions, ["クリック"]);
    assert.equal(report().home, report().cwd);
    assert.equal(report().profile, report().cwd);
    assert.equal(report().appdata, report().cwd);
    assert.equal(report().local, report().cwd);
    assert.equal(report().data, report().cwd);
    assert.equal(report().stdin, "");
    assert.equal(report().secret, undefined);
    assert.equal(report().proxy, undefined);
    assert.equal(existsSync(report().cwd), false);
    assert.equal(existsSync(marker), false);
    d.run(bin, "failure", false);
    await until(() => d.status === "実行失敗");
    assert.deepEqual(report().args, ["do", "--profile", "balanced", "--", "failure"]);
    rmSync(record);
    d.run(bin, "wait", false);
    await until(() => existsSync(record) && readFileSync(record, "utf8").endsWith("}"));
    const pid = report().descendant;
    assert.ok(pid > 1);
    process.kill(pid, 0);
    d.stop();
    await until(() => d.status === "停止済み");
    await until(() => {
      try {
        process.kill(pid, 0);
        return false;
      } catch (e) {
        return (e as NodeJS.ErrnoException).code === "ESRCH";
      }
    });
    assert.equal(existsSync(report().cwd), false);
    d.run(bin, "pipe", true);
    await until(() => d.status === "試行終了");
    assert.ok(report().descendant > 1);
    assert.throws(() => process.kill(report().descendant, 0), { code: "ESRCH" });
    const linked = join(dir, "other", "localdive");
    rmSync(bin);
    symlinkSync(process.execPath, bin);
    assert.throws(() => d.run(bin, "a", false));
    assert.throws(() => d.run(linked, "a", false));
  },
);

test("stopping pending PC dialogs invalidates replies and prevents duplicate selection", async () => {
  for (const phase of ["picker", "confirm", "quit"]) {
    const desktop = new Desktop();
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    let confirms = 0;
    const pending = desktop.select(
      "localdive",
      async () => {
        if (phase === "picker") await gate;
        return "invalid-must-not-be-opened";
      },
      { task: "sentinel", dryRun: false },
      async () => {
        confirms++;
        await gate;
        return true;
      },
    );
    await Promise.resolve();
    assert.equal(desktop.status, phase === "picker" ? "選択中" : "操作確認中");
    await assert.rejects(
      desktop.select("freefall", async () => undefined),
      /実行中/,
    );
    if (phase === "quit") desktop.shutdown();
    else desktop.stop();
    release();
    await pending;
    assert.equal(confirms, phase === "picker" ? 0 : 1);
    assert.equal(desktop.status, "停止済み");
    assert.deepEqual(desktop.actions, []);
    if (phase === "quit")
      await assert.rejects(
        desktop.select("freefall", async () => undefined),
        /終了中/,
      );
    else {
      await desktop.select("freefall", async () => undefined);
      assert.equal(desktop.status, "キャンセル");
    }
  }
});

test("live PC execution never falls through absent or declined confirmation", async () => {
  const desktop = new Desktop();
  const pick = async () => "invalid-must-not-be-opened";
  const request = { task: "sentinel", dryRun: false };
  await desktop.select("localdive", pick, request);
  assert.equal(desktop.status, "キャンセル");
  await desktop.select("localdive", pick, request, async () => false);
  assert.equal(desktop.status, "キャンセル");
});

test(
  "desktop stop signals each owned group once and requires disappearance",
  {
    skip: process.platform === "win32",
  },
  async (t) => {
    const dir = mkdtempSync(join(tmpdir(), "th2-terminate-"));
    const bin = join(dir, "localdive");
    const marker = join(dir, "started");
    const d = new Desktop();
    t.after(async () => {
      await d.shutdown();
      rmSync(dir, { recursive: true, force: true });
    });
    writeFileSync(
      bin,
      `#!/usr/bin/env node
require('node:fs').writeFileSync(${JSON.stringify(marker)},String(process.pid));
setTimeout(()=>{},15000);
`,
      { mode: 0o700 },
    );
    const kill = process.kill;
    const supervised = process.platform === "linux" || process.platform === "darwin";
    const requests: (NodeJS.Signals | number | undefined)[] = [];
    let signals = 0,
      probes = 0,
      pid = 0;
    if (supervised) {
      const send = ChildProcess.prototype.kill;
      t.mock.method(
        ChildProcess.prototype,
        "kill",
        function (this: ChildProcess, signal?: NodeJS.Signals | number) {
          if (this.pid === pid) requests.push(signal);
          return send.call(this, signal);
        },
      );
    }
    t.mock.method(process, "kill", (target: number, signal: NodeJS.Signals | number) => {
      if (target === -pid && signal === "SIGKILL") signals++;
      if (target === -pid && signal === 0) {
        probes++;
        if (probes === 1) throw Object.assign(Error("reaping"), { code: "EPERM" });
      }
      return kill(target, signal);
    });
    d.run(bin, "wait", true);
    await until(() => existsSync(marker) && Number(readFileSync(marker, "utf8")) > 1);
    const cli = Number(readFileSync(marker, "utf8"));
    pid = cli;
    if (supervised) {
      if (process.platform === "darwin") {
        pid = Number(
          execFileSync("/bin/ps", ["-p", String(cli), "-o", "ppid="], {
            encoding: "utf8",
          }),
        );
      } else {
        const status = readFileSync(`/proc/${cli}/status`, "utf8");
        pid = Number(/^PPid:\s+(\d+)$/m.exec(status)?.[1]);
      }
      assert.ok(pid > 1 && pid !== cli && pid !== process.pid);
      assert.ok(kill(pid, 0) && kill(cli, 0) && kill(-pid, 0));
    }
    d.stop();
    d.stop();
    await until(() => d.status === "停止済み");
    if (supervised) {
      assert.deepEqual(requests, ["SIGTERM"]);
      assert.equal(signals, 0);
      assert.throws(() => kill(cli, 0), { code: "ESRCH" });
      assert.throws(() => kill(pid, 0), { code: "ESRCH" });
    } else assert.equal(signals, 1);
    assert.ok(probes >= 2);
    assert.throws(() => kill(-pid, 0), { code: "ESRCH" });
  },
);

test(
  "Desktop cancellation also waits for nested independent sessions",
  {
    skip: process.platform === "win32",
    timeout: 10000,
  },
  async (t) => {
    const dir = mkdtempSync(join(tmpdir(), "th2-sessions-"));
    const bin = join(dir, "localdive"),
      ready = join(dir, "ready");
    const d = new Desktop();
    t.after(async () => {
      await d.shutdown();
      rmSync(dir, { recursive: true, force: true });
    });
    const leaf = `require("node:fs").writeFileSync(${JSON.stringify(ready)},JSON.stringify([process.ppid,process.pid]));setTimeout(()=>{},8000)`;
    const middle = `require("node:child_process").spawn(process.execPath,["-e",${JSON.stringify(leaf)}],{detached:true,stdio:"ignore"});setTimeout(()=>{},8000)`;
    writeFileSync(
      bin,
      `#!/usr/bin/env node
require("node:child_process").spawn(process.execPath,["-e",${JSON.stringify(middle)}],{detached:true,stdio:"ignore"});
setTimeout(()=>{},8000);
`,
      { mode: 0o700 },
    );
    d.run(bin, "wait", true);
    await until(() => existsSync(ready) && readFileSync(ready, "utf8").endsWith("]"));
    const pids = JSON.parse(readFileSync(ready, "utf8"));
    assert.equal(new Set(pids).size, 2);
    for (const pid of pids) assert.ok(pid > 1 && process.kill(pid, 0));
    d.stop();
    await until(() => d.status === "停止済み");
    for (const pid of pids) assert.throws(() => process.kill(pid, 0), { code: "ESRCH" });
  },
);
