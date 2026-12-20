// From th2code-app with Git, Node 26 and Playwright installed:
// TH2_BINARY=<extracted th2code.exe> TH2_PROOF=<dir> node scripts/windows-race.mjs [--build 27845e9]
// --mac-control runs the same new interleaving without claiming Windows coverage.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { release, tmpdir } from "node:os";
import { delimiter, dirname, join, resolve } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { setTimeout as delay } from "node:timers/promises";
import { _electron as electron } from "playwright";
import { raceArgs, raceManifest, racePackage } from "./check-race-proof.mjs";
import { fixture } from "./fixture.mjs";

function windowsHost() {
  const cmd = `
	$ErrorActionPreference = 'Stop'
	$os = Get-CimInstance Win32_OperatingSystem
	[ordered]@{
		build = [int]$os.BuildNumber
		osArch = [Runtime.InteropServices.RuntimeInformation]::OSArchitecture.ToString().ToLowerInvariant()
		shellArch = [Runtime.InteropServices.RuntimeInformation]::ProcessArchitecture.ToString().ToLowerInvariant()
		cpu = @(Get-CimInstance Win32_Processor | ForEach-Object { [int]$_.Architecture })
	} | ConvertTo-Json -Compress
	`;
  const shell = join(
    process.env.SystemRoot,
    "System32",
    "WindowsPowerShell",
    "v1.0",
    "powershell.exe",
  );
  return JSON.parse(
    execFileSync(shell, ["-NoLogo", "-NoProfile", "-NonInteractive", "-Command", cmd], {
      encoding: "utf8",
      timeout: 15000,
      windowsHide: true,
      stdio: ["ignore", "pipe", "pipe"],
    }),
  );
}

function checkWindowsHost({ osArch, shellArch, cpu, build }, nodeArch, nodeMajor) {
  assert.ok(nodeArch === "x64" || nodeArch === "arm64");
  assert.ok(Number.isInteger(nodeMajor) && nodeMajor >= 26);
  assert.ok(Number.isInteger(build) && build > 0);
  assert.equal(osArch, nodeArch);
  assert.equal(shellArch, nodeArch);
  assert.ok(
    Array.isArray(cpu) && cpu.length > 0 && cpu.every((n) => n === (nodeArch === "arm64" ? 12 : 9)),
  );
}

const { build, mac, fixtures } = raceArgs(true);
if (fixtures && ["ed559df", "8aa1ee8", "227590b", "8cfee52"].includes(build)) {
  const expected = racePackage(build, "win32", "x64");
  assert.ok(expected.checksSha256 && expected.archiveSha256);
  for (const [platform, arch] of [
    ["win32", "arm64"],
    ["darwin", "x64"],
    ["darwin", "arm64"],
  ])
    assert.throws(() => racePackage(build, platform, arch));
  console.log(`${build} manifest only: Windows x64 accepted, three unsupported targets rejected`);
}
if (fixtures) {
  const x64 = { osArch: "x64", shellArch: "x64", cpu: [9], build: 22631 };
  const arm = { ...x64, osArch: "arm64", shellArch: "arm64", cpu: [12] };
  checkWindowsHost(x64, "x64", 26);
  checkWindowsHost(arm, "arm64", 26);
  for (const invalid of [
    arm,
    { ...x64, cpu: [12] },
    { ...x64, cpu: [9, 12] },
    { ...x64, cpu: [] },
    { ...x64, osArch: "arm64" },
    { ...x64, shellArch: "arm64" },
    { ...x64, build: 0 },
  ])
    assert.throws(() => checkWindowsHost(invalid, "x64", 26));
  assert.throws(() => checkWindowsHost(x64, "x64", 25));
  console.log("Synthetic only: accepted native x64 and ARM64, rejected 8 mismatches");
  process.exit(0);
}
assert.equal(process.platform, mac ? "darwin" : "win32");
const binary = resolve(process.env.TH2_BINARY);
const out = resolve(process.env.TH2_PROOF);
mkdirSync(out, { recursive: true });
const home = realpathSync(mkdtempSync(join(tmpdir(), "th2-race-")));
const data = join(home, "profile");
const resources = resolve(dirname(binary), mac ? "../Resources" : "resources");
const hash = (file) => createHash("sha256").update(readFileSync(file)).digest("hex");
const json = (file) => JSON.parse(readFileSync(file, "utf8"));
const proof = {
  platform: process.platform,
  arch: process.arch,
  fixture: "offline Codex protocol",
  stage: "host",
  node: process.versions.node,
  osRelease: release(),
  pass: false,
};
let project, app, db;
const rows = (sql) => db.prepare(sql).all();
const status = () => rows("SELECT status FROM sessions")[0]?.status;
const runs = () =>
  rows("SELECT agent,attempt,status FROM runs ORDER BY rowid").map((r) => [
    r.agent,
    r.attempt,
    r.status,
  ]);
const alive = (pid) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch (e) {
    if (e.code === "ESRCH") return false;
    throw e;
  }
};
async function until(check, ms = 15000) {
  const end = Date.now() + ms;
  while (!check()) {
    assert.ok(Date.now() < end, "timeout");
    await delay(10);
  }
}
try {
  if (!mac) {
    proof.windows = windowsHost();
    checkWindowsHost(proof.windows, process.arch, Number.parseInt(process.versions.node, 10));
    assert.equal(proof.windows.build, Number(proof.osRelease.split(".")[2]));
  }
  proof.stage = "package";
  const expected = racePackage(build, process.platform, process.arch);
  if (expected.checksSha256) {
    const bytes = readFileSync(raceManifest(build, "checks.json"));
    proof.checksSha256 = createHash("sha256").update(bytes).digest("hex");
    assert.equal(proof.checksSha256, expected.checksSha256);
    for (const [path, digest] of Object.entries(JSON.parse(bytes)))
      assert.equal(hash(join(dirname(binary), path)), digest);
    proof.archiveSha256 = expected.archiveSha256;
  }
  proof.binary = hash(binary);
  proof.asar = hash(join(resources, "app.asar"));
  proof.helper = hash(join(resources, mac ? "th2-mac-job" : "th2-job.exe"));
  assert.equal(proof.binary, expected.binary);
  assert.equal(proof.asar, expected.asar);
  assert.equal(proof.helper, expected.helper);
  proof.stage = "offline-cli";
  const source = join(import.meta.dirname, "windows-race-cli.cjs");
  const cli = join(home, mac ? "codex" : "codex.exe");
  if (mac) {
    copyFileSync(source, join(home, "peer.cjs"));
    writeFileSync(cli, '#!/bin/sh\nexec node "$HOME/peer.cjs" "$@"\n', {
      mode: 0o700,
    });
  } else {
    const config = join(home, "sea.json");
    writeFileSync(
      config,
      JSON.stringify({
        main: source,
        output: cli,
        disableExperimentalSEAWarning: true,
        execArgvExtension: "none",
      }),
    );
    execFileSync(process.execPath, ["--build-sea", config], {
      cwd: home,
      stdio: "pipe",
    });
  }
  const git = mac
    ? "/usr/bin/git"
    : execFileSync(join(process.env.SystemRoot, "System32", "where.exe"), ["git.exe"], {
        encoding: "utf8",
      })
        .trim()
        .split(/\r?\n/)[0];
  project = fixture();
  const label = join(project, "src", "label.js");
  const before = hash(label);
  const env = {
    PATH: [
      home,
      dirname(git),
      ...(mac ? [dirname(process.execPath), "/bin"] : [join(process.env.SystemRoot, "System32")]),
    ].join(delimiter),
    HOME: home,
    USERPROFILE: home,
    TEMP: home,
    TMP: home,
    TMPDIR: home,
    APPDATA: home,
    LOCALAPPDATA: home,
  };
  if (!mac) env.SystemRoot = process.env.SystemRoot;
  proof.stage = "launch";
  app = await electron.launch({
    executablePath: binary,
    chromiumSandbox: true,
    args: [`--user-data-dir=${data}`],
    env,
  });
  const page = await app.firstWindow();
  proof.packagedSandbox = await app.evaluate(({ app, dialog }, path) => {
    dialog.showOpenDialog = async () => ({
      canceled: false,
      filePaths: [path],
    });
    return app.isPackaged && !app.commandLine.hasSwitch("no-sandbox");
  }, project);
  assert.ok(proof.packagedSandbox);
  const running = await app.evaluate(({ app }) => ({
    path: app.getAppPath(),
    profile: app.getPath("userData"),
    exe: app.getPath("exe"),
    arch: process.arch,
    platform: process.platform,
  }));
  assert.equal(realpathSync(running.path), realpathSync(join(resources, "app.asar")));
  proof.electronArch = running.arch;
  assert.equal(running.arch, process.arch);
  assert.equal(running.platform, process.platform);
  assert.equal(realpathSync(running.profile), realpathSync(data));
  assert.equal(realpathSync(running.exe), realpathSync(binary));
  assert.equal(hash(running.path), expected.asar);
  proof.build = build;
  proof.manifestCommit = expected.manifestCommit;
  const send = (cmd) => page.evaluate((c) => window.th2.send(c), cmd);
  proof.stage = "probe";
  await send({ type: "project" });
  const probe = await send({
    type: "probe",
    provider: "codex",
    connectionId: "codex",
  });
  assert.deepEqual(probe.models.codex, ["plan", "edit"]);
  db = new DatabaseSync(join(data, "sessions.db"), { readOnly: true });
  proof.stage = "start";
  const startedAt = performance.now();
  const members = ["plan", "edit"].map((modelId, i) => ({
    role: i ? "implement" : "lead",
    target: { provider: "codex", connectionId: "codex", modelId },
    seconds: 30,
    paths: ["src/label.js"],
  }));
  await send({
    type: "start",
    members,
    task: "Offline edit fixture. Delegate the change to child 1.",
  });
  proof.stage = "completion-boundary";
  await until(() => existsSync(join(home, "eof")) && existsSync(join(home, "written")));
  const eof = json(join(home, "eof"));
  const written = json(join(home, "written"));
  const { pid, supervisor, grandchild } = eof;
  assert.equal(written.pid, pid);
  assert.equal(eof.stdinEnded, true);
  const elapsed = BigInt(eof.ns) - BigInt(written.ns);
  assert.ok(elapsed >= 0n);
  const { totalTokens } = written;
  assert.ok(Number.isInteger(totalTokens) && totalTokens >= 100 && totalTokens < 1000000);
  // Independently reconstruct the three exact synthetic frames. Retain no body.
  const expectedText = JSON.stringify({
    summary: "edit",
    files: {
      "src/label.js": "export const normalizeLabel = value => value.trim();\n",
    },
  });
  const expectedWire = [
    {
      method: "thread/tokenUsage/updated",
      params: {
        threadId: "test",
        turnId: "turn",
        tokenUsage: { total: { totalTokens } },
      },
    },
    {
      method: "item/completed",
      params: {
        threadId: "test",
        turnId: "turn",
        item: { type: "agentMessage", text: expectedText },
      },
    },
    {
      method: "turn/completed",
      params: { threadId: "test", turn: { id: "turn", status: "completed" } },
    },
  ]
    .map((frame) => `${JSON.stringify(frame)}\n`)
    .join("");
  assert.equal(written.bytes, Buffer.byteLength(expectedWire));
  assert.equal(written.sha256, createHash("sha256").update(expectedWire).digest("hex"));
  assert.deepEqual(json(join(home, "grandchild")), {
    pid: grandchild,
    parent: pid,
  });
  const pids = [supervisor, pid, grandchild];
  assert.equal(new Set(pids).size, 3);
  assert.ok(pids.every((p) => Number.isInteger(p) && p > 1 && alive(p)));
  proof.before = {
    runs: runs(),
    status: status(),
    live: pids.length,
    syntheticChildTokens: totalTokens,
    completionWriteBytes: written.bytes,
    completionWriteSha256: written.sha256,
    stdinEOF: eof.stdinEnded,
    writeToEofNs: elapsed.toString(),
  };
  assert.equal(proof.before.status, "waiting_children");
  assert.deepEqual(proof.before.runs, [
    [0, 1, "succeeded"],
    [1, 1, "running"],
  ]);
  const [{ id }] = rows("SELECT id FROM sessions");
  proof.stage = "stop";
  assert.equal(rows("SELECT seq FROM events WHERE agent=1 AND kind='usage'").length, 0);
  assert.ok(pids.every(alive));
  const stopAt = performance.now();
  await send({ type: "stop", sessionId: id, agent: 0 });
  proof.stopStatus = status();
  assert.ok(["cancelling", "cancelled"].includes(proof.stopStatus));

  await until(() => status() === "cancelled");
  proof.stage = "reap";
  await until(() => !pids.some(alive), 4000);
  proof.beforeExitRemaining = pids.filter(alive).length;
  assert.equal(proof.beforeExitRemaining, 0);
  proof.stopToReapMs = Math.round(performance.now() - stopAt);
  proof.startToReapMs = Math.round(performance.now() - startedAt);
  proof.watchdogFired = ["cli-timeout", "grandchild-timeout"].some((name) =>
    existsSync(join(home, name)),
  );
  assert.ok(!proof.watchdogFired && proof.startToReapMs < 30000);
  await app.close();
  app = null;
  proof.stage = "host-usage";
  // The Codex adapter only reports the token count for a matching
  // turn/completed. The engine persists usage after joining the supervisor.
  // This witnesses the completion branch, not parsing the proposed edit.
  const usage = rows("SELECT agent,seq,text FROM events WHERE kind='usage' ORDER BY seq");
  assert.deepEqual(
    usage.map((r) => [r.agent, r.text]),
    [
      [0, "トークン 7・累計 7"],
      [1, `トークン ${totalTokens}・累計 ${totalTokens + 7}`],
    ],
  );
  const cancelled = rows("SELECT seq FROM events WHERE kind='cancelled' AND agent=1");
  assert.equal(cancelled.length, 1);
  assert.ok(usage[1].seq < cancelled[0].seq);
  proof.hostUsage = {
    childTokens: Number(usage[1].text.match(/^トークン (\d+)/)[1]),
    usageSeq: usage[1].seq,
    cancelledSeq: cancelled[0].seq,
  };
  proof.stage = "persisted";
  proof.after = {
    status: status(),
    runs: runs(),
    remaining: pids.filter(alive).length,
    leadStarts: rows("SELECT seq FROM events WHERE agent=0 AND kind='running'").length,
    effects: rows(
      "SELECT seq FROM events WHERE kind IN ('command','diff','applied','retry_pending')",
    ).length,
    deliveries: rows("SELECT run FROM outbox WHERE delivered=1").length,
    unchanged: hash(label) === before,
    integrity: rows("PRAGMA integrity_check")[0].integrity_check,
  };
  assert.deepEqual(proof.after, {
    status: "cancelled",
    runs: [
      [0, 1, "succeeded"],
      [1, 1, "cancelled"],
    ],
    remaining: 0,
    leadStarts: 1,
    effects: 0,
    deliveries: 0,
    unchanged: true,
    integrity: "ok",
  });
  proof.stage = "done";
  proof.pass = true;
} catch (e) {
  proof.error = e.code ?? e.name;
  process.exitCode = 1;
} finally {
  try {
    db?.close();
    await app?.close();
    if (project) rmSync(project, { recursive: true, force: true, maxRetries: 5 });
    rmSync(home, { recursive: true, force: true, maxRetries: 5 });
  } catch {
    proof.cleanupFailed = true;
    proof.pass = false;
    process.exitCode = 1;
  }
  writeFileSync(
    join(out, mac ? "mac-control.json" : "windows-race.json"),
    JSON.stringify(proof, null, 2),
  );
  console.log(JSON.stringify(proof));
}
