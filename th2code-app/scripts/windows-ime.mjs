import { projectDraft, syntheticPicker, selectThread, confirmStart } from "./packaged-web-ui.mjs";
// Manual Windows IME observation. No input injection or global listeners.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { release, tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { setTimeout as delay } from "node:timers/promises";
import { _electron as electron } from "playwright";
import { target } from "./windows-siblings-check.mjs";

const legacy = "05d428a";
const portable = "8cfee52";
const zipHashes = {
  x64: "0f9d8ba2eae63f03d2ac978ba2042e21ea4c6b55e11ebbee5e0e9c0c0359ef93",
  arm64: "6ebebc8ed0751c721e61914884d9daaf5bef01bb0036ad6139038f868a196b1e",
};
const hash = (file) => createHash("sha256").update(readFileSync(file)).digest("hex");
const portablePins = {
  x64: {
    archive: "2900177d1de0731d6f3803bb268783c0eb7e32306f3812a6cd5c8fb8adb66a51",
    binary: "d267d8864d4243c946d40a47b9317955cb1dd1b265ad6dcfad50dbbc50953787",
    helper: "a28eb9ffca63538daf4e59f2ff13ee9d7ad4c5fb89a76268b0d196fcccde6796",
  },
  arm64: {
    archive: "11ebacc96ba42c8101527f5db58fa543479857acd1e34987fb3fff14814c1e1f",
    binary: "663954f717a8f9648b158f60ca1d16a7797d097f3799db57d4fcb4ad4925cb5c",
    helper: "f09727e81a64c0609fce47f7d04c24409bf8edaeb96b853a0c45a4a9efd7cbdb",
  },
};
// After npm run build:desktop on Windows, save --print-staged-pin separately.
// Supply --staged <sha256> both for observation and for --check <result.json>.
const staged = resolve(import.meta.dirname, "../.audit/production");
function stagedPackage(arch) {
  assert.equal(process.platform, "win32");
  assert.equal(arch, process.arch);
  const manifest = JSON.parse(readFileSync(join(staged, "package.json"), "utf8"));
  assert.equal(manifest.main, "dist/main.cjs");
  const files = [
    "package.json",
    "dist/main.cjs",
    "dist/preload.cjs",
    "dist/index.html",
    "dist/ui.js",
    "dist/ui.css",
    `native-bin/${arch}/th2-job.exe`,
  ];
  const inputs = files.map((name) => [name, hash(join(staged, name))]);
  const binary = hash(electronPath());
  const digest = createHash("sha256")
    .update(JSON.stringify({ arch, binary, inputs }))
    .digest("hex");
  return { platform: "win32", arch, build: "staged", binary, digest };
}

function electronPath() {
  return resolve(import.meta.dirname, "../node_modules/electron/dist/electron.exe");
}

export function expected(arch, build = legacy) {
  assert.ok(["x64", "arm64"].includes(arch));
  if (build.startsWith("staged:")) {
    const pinned = stagedPackage(arch);
    assert.equal(build, "staged:" + pinned.digest, "Staged desktop pin mismatch");
    return pinned;
  }
  if (build === legacy) {
    const entry = target("win-" + arch);
    assert.equal(entry.build, build);
    assert.equal(entry.archive, zipHashes[arch]);
    return entry;
  }
  assert.equal(build, portable);
  const manifestCommit = "8cfee524c61e35ed29774203323b9a5dc51b933d";
  const asar = "e6abc52a51d744e0f9a616e741c8c8a0a4f587d581786ad17dc7950f0386ddb3";
  const pins = portablePins[arch];
  const read = (name) =>
    readFileSync(
      new URL(`../artifacts/verification/${build}/packages/${name}`, import.meta.url),
      "utf8",
    );
  const provenance = JSON.parse(read("asar.json"));
  assert.equal(provenance.build, "PASS");
  assert.equal(provenance.commit, manifestCommit);
  assert.equal(provenance.sha256, asar);
  const archive = `th2code-win-${arch}.zip`;
  const suffix = `  release/${build}/${archive}`;
  assert.deepEqual(
    read("portable.sha256")
      .split(/\r?\n/)
      .filter((line) => line.endsWith(suffix)),
    [pins.archive + suffix],
  );
  const rows = JSON.parse(read("portable.json")).filter((row) => row.archive === archive);
  assert.equal(rows.length, 1);
  assert.equal(rows[0].executable, "th2code.exe");
  assert.equal(rows[0].cpu, arch);
  assert.equal(rows[0].asar, asar);
  assert.equal(rows[0].job, pins.helper);
  return { platform: "win32", arch, build, manifestCommit, asar, ...pins };
}
const stages = ["begin", "reading", "converted", "confirm", "end", "released", "submit"];
function validateHost(record, build) {
  const pinned = expected(record.arch, build);
  assert.deepEqual(record.package, pinned);
  assert.equal(record.platform, pinned.platform);
  assert.match(record.node, /^\d+\.\d+\.\d+$/);
  assert.ok(Number.parseInt(record.node, 10) >= 26);
  const w = record.windows;
  assert.equal(w.osArch, pinned.arch);
  assert.equal(w.shellArch, pinned.arch);
  assert.equal(w.interactive, true);
  assert.ok(
    Array.isArray(w.cpu) &&
      w.cpu.length > 0 &&
      w.cpu.every((n) => n === (pinned.arch === "arm64" ? 12 : 9)),
  );
  assert.ok(Number.isSafeInteger(w.build) && w.build > 0);
  assert.equal(w.build, Number(record.osRelease.split(".")[2]));
}
export function check(record, build = record.package.build) {
  assert.equal(record.arch, record.appArch);
  validateHost(record, build);
  assert.equal(record.isolated, true);
  assert.equal(record.closed, true);
  assert.deepEqual(
    record.trace.map((stage) =>
      stage === "task.endUntrusted" || stage === "follow.endUntrusted"
        ? stage.split(".")[0] + ".end"
        : stage,
    ),
    ["task", "follow"].flatMap((field, i) => [
      ...stages.map((stage) => field + "." + stage),
      i ? "blocked.follow" : "blocked.start",
    ]),
  );
  return {
    throughConfirmation: 0,
    blockedStart: 1,
    blockedFollow: 1,
    compositionEndTrusted: ["task", "follow"].map((field) => record.trace.includes(field + ".end")),
  };
}

// Executed in the two fields only. Markers and actual commands use the same
// IPC channel so their ordering does not depend on clocks or polling intervals.
export function observeField(el, field) {
  if (el.isContentEditable) {
    window.imeController?.abort();
    window.imeController = new AbortController();
  }
  const on = (type, fn, capture = false) =>
    el.addEventListener(
      type,
      fn,
      el.isContentEditable ? { capture, signal: window.imeController.signal } : capture,
    );
  const value = () => (el.isContentEditable ? el.textContent : el.value);
  const mark = (stage) => void window.th2.send({ type: "ime-marker", field, stage });
  let reading = false,
    converted = false,
    confirming = null;
  on("compositionstart", (e) => mark(e.isTrusted && !value() ? "begin" : "invalid"));
  on("input", (e) => {
    if (!e.isTrusted || e.inputType === "insertFromPaste") return mark("invalid");
    if (!e.isComposing) return;
    if (!reading && value() === "にほんご") {
      reading = true;
      mark("reading");
    }
    if (!converted && value() === "日本語") {
      converted = true;
      mark("converted");
    }
  });
  on(
    "keydown",
    (e) => {
      if (e.code !== "Enter" && e.code !== "NumpadEnter") return;
      if (!e.isTrusted || e.repeat || e.altKey || e.shiftKey || e.metaKey || value() !== "日本語")
        return mark("invalid");
      if (e.isComposing && !e.ctrlKey) {
        confirming = e.code;
        return mark("confirm");
      }
      if (
        !e.isComposing &&
        e.key === "Enter" &&
        e.keyCode !== 229 &&
        e.ctrlKey === (field === "task")
      )
        return mark("submit");
      mark("invalid");
    },
    true,
  );
  on("keyup", (e) => {
    if (!confirming || (e.code !== "Enter" && e.code !== "NumpadEnter")) return;
    const sameKey = confirming === e.code;
    confirming = null;
    mark(
      sameKey &&
        !e.repeat &&
        !e.altKey &&
        !e.shiftKey &&
        !e.metaKey &&
        e.isTrusted &&
        !e.isComposing &&
        !e.ctrlKey &&
        value() === "日本語"
        ? "released"
        : "invalid",
    );
  });
  // Some Chromium builds dispatch compositionend as untrusted. Retain that
  // distinction and require trusted confirmation and release on both sides.
  on("compositionend", (e) =>
    mark(
      e.data === "日本語" && value() === "日本語"
        ? e.isTrusted
          ? "end"
          : "endUntrusted"
        : "invalid",
    ),
  );
}

// Executed in the Electron main process. Forward only a reconstructed state request.
export function intercept({ ipcMain }, config) {
  const { allowed, project } = Array.isArray(config) ? { allowed: config } : config;
  const state = ipcMain._invokeHandlers.get("th2");
  if (!state) throw Error("missing handler");
  const trace = [];
  globalThis.imeTrace = trace;
  ipcMain.removeHandler("th2");
  ipcMain.handle("th2", async (event, cmd) => {
    if (cmd.type === "state" || (project && cmd.type === "selectProject" && cmd.path === project)) {
      const snapshot = await state(event, { type: "state" });
      return {
        ...snapshot,
        models: Object.fromEntries(
          Object.keys(snapshot.models).map((k) => [
            k,
            !project || k === "claude-code" ? ["synthetic"] : [],
          ]),
        ),
      };
    }
    if (cmd.type === "ime-marker") {
      trace.push(
        ["task", "follow"].includes(cmd.field) &&
          (allowed.includes(cmd.stage) || cmd.stage === "endUntrusted")
          ? cmd.field + "." + cmd.stage
          : "invalid",
      );
      return;
    }
    if (cmd.type === "start" && cmd.task === "日本語") trace.push("blocked.start");
    else if (
      cmd.type === "follow" &&
      cmd.text === "日本語" &&
      cmd.sessionId === "ime" &&
      cmd.agent === 0
    )
      trace.push("blocked.follow");
    else trace.push("blocked.unexpected");
    throw Error("IME 試験のため送信を遮断しました");
  });
}

function seed(data, project) {
  const db = new DatabaseSync(join(data, "sessions.db"));
  try {
    db.exec(
      "CREATE TABLE sessions(id TEXT PRIMARY KEY,project TEXT,task TEXT,members TEXT,status TEXT)",
    );
    const members = [
      {
        role: "lead",
        target: {
          provider: "claude-code",
          connectionId: "claude-code",
          modelId: "synthetic",
        },
        seconds: 60,
        paths: [],
      },
    ];
    db.prepare("INSERT INTO sessions VALUES (?,?,?,?,?)").run(
      "ime",
      project,
      "日本語入力の確認",
      JSON.stringify(members),
      "succeeded",
    );
  } finally {
    db.close();
  }
}

function windowsHost() {
  const cmd = `
	$ErrorActionPreference = 'Stop'
	$os = Get-CimInstance Win32_OperatingSystem
	[ordered]@{
		interactive = ([Diagnostics.Process]::GetCurrentProcess().SessionId -gt 0)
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

async function run(build) {
  if (process.platform !== "win32") {
    console.error("Windows 専用のため起動を拒否しました");
    throw Error();
  }
  const arch = process.arch;
  const pinned = expected(arch, build);
  const zip = resolve("release", build, "th2code-win-" + arch + ".zip");
  const host = {
    platform: process.platform,
    arch,
    osRelease: release(),
    node: process.versions.node,
    windows: windowsHost(),
    package: pinned,
  };
  validateHost(host, build);
  const isStaged = pinned.build === "staged";
  if (!isStaged) assert.equal(hash(zip), pinned.archive);
  mkdirSync(".audit", { recursive: true });
  const label = isStaged ? "-staged" : build === legacy ? "05d" : portable;
  const out = mkdtempSync(`.audit/winime${label}-`);
  const home = realpathSync(mkdtempSync(join(tmpdir(), "th2-ime-")));
  const data = join(home, "profile"),
    project = join(home, "project"),
    pkg = join(home, "package");
  const report = {
    ...host,
    trace: [],
    pass: false,
  };
  let app,
    stop = false;
  process.once("SIGINT", () => {
    stop = true;
  });
  try {
    for (const path of [data, project, pkg]) mkdirSync(path);
    const SystemRoot = process.env.SystemRoot;
    const system = join(SystemRoot, "System32");
    const executablePath = isStaged ? electronPath() : join(pkg, "th2code.exe");
    const appPath = isStaged ? staged : join(pkg, "resources", "app.asar");
    if (!isStaged) {
      execFileSync(join(system, "tar.exe"), ["-xf", zip, "-C", pkg], {
        stdio: "ignore",
        windowsHide: true,
      });
      report.package = {
        ...pinned,
        binary: hash(executablePath),
        asar: hash(appPath),
        helper: hash(join(pkg, "resources", "th2-job.exe")),
        archive: hash(zip),
      };
      assert.deepEqual(report.package, pinned);
    }
    seed(data, project);
    app = await electron.launch({
      executablePath,
      chromiumSandbox: true,
      args: ["--user-data-dir=" + data, ...(isStaged ? [staged] : [])],
      env: {
        SystemRoot,
        PATH: system,
        HOME: home,
        USERPROFILE: home,
        APPDATA: home,
        LOCALAPPDATA: home,
        TMP: home,
        TEMP: home,
      },
    });
    const page = await app.firstWindow({ timeout: 20000 });
    await app.evaluate(intercept, { allowed: stages, project });
    await page.reload();
    const info = await app.evaluate(({ app }) => ({
      exe: app.getPath("exe"),
      asar: app.getAppPath(),
      profile: app.getPath("userData"),
      packaged: app.isPackaged,
      sandbox: !app.commandLine.hasSwitch("no-sandbox"),
      platform: process.platform,
      arch: process.arch,
    }));
    assert.equal(info.packaged, !isStaged);
    assert.ok(info.sandbox && info.platform === "win32" && info.arch === arch);
    for (const [actual, want] of [
      [info.exe, executablePath],
      [info.asar, appPath],
      [info.profile, data],
    ])
      assert.equal(realpathSync(actual), realpathSync(want));
    report.appArch = info.arch;
    report.isolated = true;
    page.setDefaultTimeout(10000);
    await projectDraft(page, project);
    const picker = await syntheticPicker(page);
    const options = picker.getByRole("option", { disabled: false });
    assert.equal(await options.count(), 1);
    assert.equal(
      (await options.first().getByText("synthetic", { exact: true }).innerText()).trim(),
      "synthetic",
    );
    await page.keyboard.press("Escape");
    await picker.waitFor({ state: "hidden" });
    const observe = async (field, input) => {
      await input.waitFor();
      assert.equal(await input.textContent(), "");
      await input.evaluate(observeField, field);
    };
    const input = page.getByTestId("composer-editor");
    await observe("task", input);
    console.log(
      "READY — 依頼内容を入力し、Ctrl+Enter で送信してください。送信は試験用に遮断します。",
    );
    let awaitingHistory = true;
    const confirmed = new Set();
    const end = Date.now() + 600000;
    let finish;
    while (!stop && Date.now() < end) {
      await delay(250);
      report.trace = await app.evaluate(() => globalThis.imeTrace);
      if (report.trace.includes("invalid") || report.trace.includes("blocked.unexpected"))
        throw Error();
      const field = awaitingHistory ? "task" : "follow";
      if (report.trace.includes(field + ".submit") && !confirmed.has(field)) {
        await confirmStart(page, project, [
          "claude-code / synthetic",
          awaitingHistory ? "新しい会話" : "追加質問（参照のみ）・エージェント #0",
        ]);
        confirmed.add(field);
      }
      if (awaitingHistory && report.trace.includes("blocked.start")) {
        await selectThread(page, "日本語入力の確認");
        await observe("follow", input);
        awaitingHistory = false;
        console.log("READY — 追加質問を入力し、Enter で送信してください。");
      }
      if (report.trace.includes("blocked.follow")) finish ??= Date.now() + 2000;
      if (Date.now() >= finish) break;
    }
    assert.ok(!stop && finish && Date.now() >= finish);
    await page.evaluate(() => {
      document.body.inert = true;
    });
    report.trace = await app.evaluate(() => globalThis.imeTrace);
    await app.close();
    app = undefined;
    report.closed = true;
    report.counts = check(report, build);
    report.pass = true;
  } finally {
    try {
      await app?.close();
    } finally {
      rmSync(home, { recursive: true, force: true, maxRetries: 5 });
      writeFileSync(join(out, "result.json"), JSON.stringify(report, null, 2) + "\n", {
        flag: "wx",
      });
      console.log(out, report.pass ? "PASS" : "FAIL");
    }
  }
}
if (import.meta.main) {
  try {
    const args = process.argv.slice(2);
    let build;
    if (args[0] === "--print-staged-pin") {
      assert.equal(args.length, 1);
      console.log(stagedPackage(process.arch).digest);
    } else {
      if (args[0] === "--staged") {
        const digest = args.splice(0, 2)[1];
        assert.match(digest, /^[a-f0-9]{64}$/);
        build = "staged:" + digest;
      } else if (args[0] === "--build") {
        build = args.splice(0, 2)[1];
        assert.ok([legacy, portable].includes(build));
      }
      if (args.length === 2 && args[0] === "--check") {
        const report = JSON.parse(readFileSync(args[1], "utf8"));
        assert.equal(report.pass, true);
        assert.deepEqual(report.counts, check(report, build));
        console.log("保存記録の順序と版照合 PASS", report.package.build, report.arch);
      } else {
        assert.equal(args.length, 0);
        await run(build ?? legacy);
      }
    }
  } catch {
    console.error("Windows IME 試験未成立");
    process.exitCode = 1;
  }
}
