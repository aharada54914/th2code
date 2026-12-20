import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { dirname, join } from "node:path";
import test from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { ownedCommand, windowsExe } from "../adapters/process-group.ts";

test("windowsExe only probes absolute local PATH entries in order", () => {
  const checked: string[] = [];
  const found = "D:\\日本語 Tools\\agent-1.exe";
  const env = {
    Path: '.;;relative;C:driveRelative;\\root;\\\\host\\bin;C:\\empty;"D:\\日本語 Tools";C:\\last',
  };
  assert.equal(
    windowsExe("agent-1", env, (p) => {
      checked.push(p);
      return p === found;
    }),
    found,
  );
  assert.deepEqual(checked, ["C:\\empty\\agent-1.exe", found]);
  const direct = "C:\\Program Files\\CLI.EXE";
  assert.equal(
    windowsExe(direct, env, (p) => p === direct),
    direct,
  );
  assert.equal(
    windowsExe("agent_2", { PATH: "D:/tools" }, () => true),
    "D:\\tools\\agent_2.exe",
  );
  assert.throws(() => windowsExe(direct, env, () => false));
  assert.throws(() => windowsExe("agent", env, () => false));
});

test("Windows provider CLIs prefer native PATH executables then local installs", () => {
  const env = { Path: '.;"D:\\CLI tools"', USERPROFILE: "C:\\Users\\利用者" };
  for (const name of ["agy", "codex", "claude"]) {
    const first = "D:\\CLI tools\\" + name + ".exe";
    const local = env.USERPROFILE + "\\.local\\bin\\" + name + ".exe";
    assert.equal(
      windowsExe(name, env, () => true),
      first,
    );
    assert.equal(
      windowsExe(name, env, (p) => p === local),
      local,
    );
    assert.throws(() => windowsExe(name, { USERPROFILE: "relative" }, () => true));
  }
  const npm = "C:\\Roaming";
  const exe =
    npm +
    "\\npm\\node_modules\\@openai\\codex\\node_modules\\@openai\\codex-win32-x64\\vendor\\x86_64-pc-windows-msvc\\codex\\codex.exe";
  assert.equal(
    windowsExe("codex", { APPDATA: npm }, (p) => p === exe),
    exe,
  );
});

test("windowsExe rejects shims, relative paths, shares and shell syntax without probing", () => {
  const checked: string[] = [];
  for (const command of [
    "",
    "a.exe",
    "./a",
    "..\\a.exe",
    "C:a.exe",
    "\\a.exe",
    "\\\\host\\share\\a.exe",
    "C:\\a.cmd",
    "C:\\a.bat",
    "C:\\a.ps1",
    'C:\\a".exe',
    "C:\\a\n.exe",
    "agent & exit",
    "agent --help",
  ]) {
    assert.throws(() =>
      windowsExe(command, { PATH: "C:\\bin" }, (p) => {
        checked.push(p);
        return true;
      }),
    );
  }
  assert.deepEqual(checked, []);
});

// Keep both generations alive until explicitly released. The deadline also
// bounds orphan lifetimes if the supervisor under test is broken.
const script = `
const {spawn}=require("node:child_process");
const child=spawn(process.execPath,["-e","process.stdout.write('ready');setTimeout(()=>{},30000)"],{detached:true,stdio:["ignore","pipe","ignore"],windowsHide:true});
setTimeout(()=>process.exit(99),30000);
child.stdout.once("data",()=>{
 process.stdin.setEncoding("utf8");
 let input="";
 process.stdin.on("data",chunk=>{
  input+=chunk;
  if(!input.includes("\\n"))return;
  process.stderr.write("確認\\n");
  process.stdout.write(JSON.stringify({args:process.argv.slice(1),input,pid:process.pid,grandchild:child.pid})+"\\n");
  process.stdin.removeAllListeners("data");
  process.stdin.once("end",()=>process.exit(Number(process.argv[1])));
 });
});
`;

function alive(pid: number) {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ESRCH") return false;
    throw error;
  }
}

for (const mode of ["exit", "failure", "owner", "supervisor"]) {
  test(
    `Windows job tears down only owned descendants on ${mode} termination`,
    {
      skip: process.platform !== "win32",
      timeout: 25000,
    },
    async (t) => {
      const sentinel = () => {
        const child = spawn(process.execPath, ["-e", "setTimeout(()=>{},30000)"], {
          stdio: "ignore",
          windowsHide: true,
        });
        t.after(() => {
          child.kill();
        });
        assert.ok(child.pid);
        return child.pid;
      };
      const sibling = sentinel();
      const values = [
        mode === "failure" ? "37" : "0",
        "日本語 😺",
        "",
        'quote " and \\',
        "C:\\trailing space\\",
        "& | %PATH%",
      ];
      const cli = ["-e", script, "--", ...values];
      const packaged = process.env.TH2_BINARY;
      const [helper, args] = packaged
        ? ([
            join(dirname(packaged), "resources", "th2-job.exe"),
            [String(process.pid), windowsExe(process.execPath, process.env), ...cli],
          ] as const)
        : ownedCommand(process.execPath, cli, process.env);
      assert.deepEqual(args, [String(process.pid), process.execPath, ...cli]);
      const owner = mode === "owner" ? sentinel() : undefined;
      const launchArgs = [...args];
      if (owner) launchArgs[0] = String(owner);
      const job = spawn(helper, launchArgs, { windowsHide: true });
      t.after(() => {
        job.kill();
      });
      const closed = once(job, "close", { signal: AbortSignal.timeout(18000) });
      // The helper can fail before the first line is written.
      void closed.catch(() => {});
      let out = "",
        err = "";
      job.stdout.setEncoding("utf8").on("data", (chunk) => {
        out += chunk;
      });
      job.stderr.setEncoding("utf8").on("data", (chunk) => {
        err += chunk;
      });
      let inputError: Error | undefined;
      job.stdin.on("error", (e) => {
        inputError = e;
      });
      const input = "パイプ 🧪\n";
      job.stdin.write(input);
      for (
        let i = 0;
        i < 500 &&
        (!out.includes("\n") || !err.includes("\n")) &&
        job.exitCode === null &&
        !inputError;
        i++
      )
        await delay(20);
      assert.ifError(inputError);
      assert.ok(out.includes("\n"), `CLI not ready (exit ${job.exitCode}) ${err}`);
      const report = JSON.parse(out);
      assert.deepEqual(report.args, values);
      assert.equal(report.input, input);
      const pids = [report.pid, report.grandchild];
      assert.equal(new Set([...pids, sibling, job.pid, process.pid]).size, 5);
      for (const pid of pids) assert.ok(Number.isInteger(pid) && pid > 1 && alive(pid));
      if (owner) process.kill(owner, "SIGKILL");
      else if (mode === "supervisor") assert.ok(job.kill("SIGKILL"));
      else job.stdin.end();
      const [code, signal] = await closed;
      if (mode === "exit") assert.equal(code, 0);
      if (mode === "failure") assert.equal(code, 37);
      if (mode === "owner") assert.equal(code, 125);
      if (mode === "supervisor") assert.ok(signal || code !== 0);
      assert.equal(err, "確認\n");
      for (let i = 0; i < 200 && pids.some(alive); i++) await delay(20);
      assert.deepEqual(pids.filter(alive), []);
      assert.ok(alive(sibling));
    },
  );
}
