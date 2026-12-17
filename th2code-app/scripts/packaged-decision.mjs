// Packaged, offline. Only the project picker and Codex discovery are synthetic.
import {
  chooseProject,
  closeSettings,
  openProviders,
  choose,
  member,
  openTeam,
  teamSwitch,
  probe,
  submit,
  confirmStart,
} from "./packaged-web-ui.mjs";
import { spawn } from "node:child_process";
import { once } from "node:events";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import {
  createReadStream,
  realpathSync,
  mkdtempSync,
  mkdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { fileURLToPath } from "node:url";
import { tmpdir } from "node:os";
import { join, isAbsolute, dirname, basename } from "node:path";
import { _electron as electron } from "playwright";

const { TH2_BINARY: binary, TH2_PROOF: out } = process.env;
assert.ok(binary && isAbsolute(binary) && out && ["darwin", "linux"].includes(process.platform));
async function sha256(file) {
  const hash = createHash("sha256");
  for await (const chunk of createReadStream(file)) hash.update(chunk);
  return hash.digest("hex");
}
async function verifyArchive(path, binarySha256, asarSha256) {
  const manifest = readFileSync(join(dirname(path), "portable.sha256"), "utf8");
  const release = basename(dirname(path));
  assert.match(release, /^[a-f0-9]{7,40}$/);
  assert.equal(basename(path), "th2code-mac-arm64.zip");
  const zipSha256 = await sha256(path);
  assert.ok(
    manifest.split("\n").includes(`${zipSha256}  release/${release}/th2code-mac-arm64.zip`),
  );
  const entryHash = async (entry) => {
    const child = spawn("/usr/bin/unzip", ["-p", path, `th2code.app/Contents/${entry}`], {
      stdio: ["ignore", "pipe", "ignore"],
    });
    const done = once(child, "close");
    const digest = createHash("sha256");
    for await (const chunk of child.stdout) digest.update(chunk);
    assert.equal((await done)[0], 0);
    return digest.digest("hex");
  };
  const [zipBinarySha256, zipAsarSha256] = await Promise.all([
    entryHash("MacOS/th2code"),
    entryHash("Resources/app.asar"),
  ]);
  assert.equal(zipBinarySha256, binarySha256);
  assert.equal(zipAsarSha256, asarSha256);
  return { zipSha256, zipBinarySha256, zipAsarSha256 };
}
// Read the outgoing argument at the preload IPC call. Never replace the bridge,
// IPC handler or payload. Locate the bundled function even inside a sandbox wrapper.
async function observeStarts(page) {
  const cdp = await page.context().newCDPSession(page);
  const scripts = [];
  cdp.on("Debugger.scriptParsed", (entry) => scripts.push(entry));
  await cdp.send("Debugger.enable");
  const starts = [];
  let observerFailure;
  const pattern = /[\w$]+\.ipcRenderer\.invoke\("th2",([\w$]+)\)/;
  for (const { scriptId, length } of scripts.reverse()) {
    if (length > 200000) continue;
    const { scriptSource } = await cdp.send("Debugger.getScriptSource", {
      scriptId,
    });
    const match = pattern.exec(scriptSource);
    if (!match) continue;
    const lines = scriptSource.slice(0, match.index).split("\n");
    const location = {
      scriptId,
      lineNumber: lines.length - 1,
      columnNumber: lines.at(-1).length,
    };
    const { breakpointId } = await cdp.send("Debugger.setBreakpoint", {
      location,
    });
    cdp.on("Debugger.paused", async ({ callFrames, hitBreakpoints }) => {
      try {
        if (!hitBreakpoints?.includes(breakpointId)) return;
        const { result, exceptionDetails } = await cdp.send("Debugger.evaluateOnCallFrame", {
          callFrameId: callFrames[0].callFrameId,
          expression: match[1],
          returnByValue: true,
          throwOnSideEffect: true,
        });
        if (exceptionDetails) throw Error("Cannot read preload argument");
        if (result.value?.type === "start") starts.push(result.value);
      } catch (e) {
        observerFailure = e;
      } finally {
        await cdp.send("Debugger.resume");
      }
    });
    return async () => {
      await cdp.send("Debugger.removeBreakpoint", { breakpointId });
      await cdp.detach();
      if (observerFailure) throw observerFailure;
      return starts;
    };
  }
  throw Error("No preload IPC invocation found");
}
const home = mkdtempSync(join(tmpdir(), "th2-offline-"));
const project = join(home, "synthetic");
let app;
try {
  mkdirSync(project);
  mkdirSync(out, { recursive: true });
  writeFileSync(
    join(home, "codex"),
    `#!/usr/bin/python3
import json, os, sys
assert sys.argv[1]=='app-server'
features={sys.argv[i+1]:False for i,v in enumerate(sys.argv) if v=='--disable'}
responses={'initialize':{},'config/read':{'config':{'features':features,'agents':{'enabled':False},'web_search':'disabled'}},'account/read':{'account':{'type':'chatgpt'}},'model/list':{'data':[{'model':name,'supportedReasoningEfforts':[{'reasoningEffort':'low'},{'reasoningEffort':'high'}]} for name in ['offline-main','offline-light']],'nextCursor':None}}
for line in sys.stdin:
 msg=json.loads(line)
 method=msg['method']
 with open(os.path.join(os.path.dirname(__file__),'methods'),'a') as f:
  print(method,file=f)
 if method=='initialized':continue
 if method not in responses:sys.exit(2)
 print(json.dumps({'id':msg['id'],'result':responses[method]}),flush=True)
`,
    { mode: 0o700 },
  );
  app = await electron.launch({
    executablePath: binary,
    chromiumSandbox: true,
    args: [`--user-data-dir=${join(home, "profile")}`],
    env: {
      PATH: home,
      HOME: home,
      TMPDIR: home,
      LANG: "ja_JP.UTF-8",
      ...(process.platform === "linux"
        ? { DISPLAY: process.env.DISPLAY, XAUTHORITY: process.env.XAUTHORITY }
        : {}),
    },
  });
  const { executable, asar, ...info } = await app.evaluate(({ app, dialog }, dir) => {
    dialog.showOpenDialog = async () => ({
      canceled: false,
      filePaths: [dir],
    });
    return {
      executable: process.execPath,
      asar: app.getAppPath(),
      packaged: app.isPackaged,
      arch: process.arch,
      platform: process.platform,
    };
  }, project);
  assert.ok(info.packaged);
  assert.equal(realpathSync(executable), realpathSync(binary));
  assert.ok(asar.endsWith("/app.asar"));
  const [binarySha256, asarSha256] = await Promise.all([sha256(executable), sha256(asar)]);
  const archive =
    process.platform === "darwin"
      ? await verifyArchive(
          process.env.TH2_ARCHIVE ??
            fileURLToPath(new URL("../release/2a1f3bb/th2code-mac-arm64.zip", import.meta.url)),
          binarySha256,
          asarSha256,
        )
      : undefined;

  const page = await app.firstWindow();
  page.setDefaultTimeout(10000);
  await chooseProject(page, project);
  await openProviders(page);
  const discovery = await probe(page, "codex");
  assert.deepEqual(discovery.models.codex, ["offline-main", "offline-light"]);
  await openTeam(page);
  await member(page, 0, "codex", "offline-light");
  await choose(page, "親の推論レベル", "low");
  await member(page, 0, "codex", "offline-main");
  await choose(page, "親の推論レベル", "high");
  const section = page
    .locator("section")
    .filter({
      has: page.getByRole("switch", { name: "次の依頼の担当AIを設定" }),
    })
    .last();
  const toggle = page.getByRole("checkbox", { name: /今回の判定のために/ });
  const defaultOff = !(await toggle.isChecked());
  assert.ok(defaultOff);
  await toggle.check();
  const light = page.getByLabel("軽量モデル", { exact: true });
  await choose(page, "軽量モデル", "codex / offline-light");
  const docs = page.getByLabel(/資料候補/);
  const expected = ["合成資料A", "合成資料B"];
  await docs.fill(expected.join("\n---\n"));
  const media = page.getByRole("checkbox", { name: /開始時に添付/ });
  const mediaStates = [await media.isChecked()];
  await media.check();
  mediaStates.push(await media.isChecked());
  await media.uncheck();
  mediaStates.push(await media.isChecked());
  await media.check();
  await section.screenshot({ path: join(out, "decision-options.png") });
  const [raw, attached, enabled, selection, lead] = await Promise.all([
    docs.inputValue(),
    media.isChecked(),
    toggle.isChecked(),
    light.innerText(),
    page.getByLabel("親のモデル", { exact: true }).innerText(),
  ]);
  mediaStates.push(attached);
  assert.deepEqual(mediaStates, [false, true, false, true]);
  assert.ok(enabled);
  assert.equal(selection.trim(), "codex / offline-light");
  assert.equal(lead.trim(), "codex / offline-main");
  const efforts = discovery.efforts.codex;
  assert.ok(efforts["offline-light"].includes("low") && efforts["offline-main"].includes("high"));
  const documents = raw
    .split(/^---$/m)
    .map((s) => s.trim())
    .filter(Boolean);
  assert.deepEqual(documents, expected);
  await closeSettings(page);
  const finishObservation = await observeStarts(page);
  await submit(page, "合成依頼");
  await page
    .getByRole("alert")
    .filter({ hasText: "添付には親の候補に Gemini 第1接続が必要です" })
    .waitFor();
  await openProviders(page);
  assert.ok(await media.isChecked());
  await media.uncheck();
  await closeSettings(page);
  await page.getByTestId("composer-editor").press("Enter");
  await confirmStart(page, project, [
    "lead / codex / offline-main",
    "軽量モデル候補 codex / offline-light",
    "資料 2 件を Google に送信します。",
  ]);
  const error = page
    .getByRole("alert")
    .filter({ hasText: "Decision 2 には GEMINI_API_KEY が必要です" });
  await error.waitFor();
  const missingKeyRejected = await error.isVisible();
  assert.ok(missingKeyRejected);
  await error.screenshot({ path: join(out, "decision-no-key.png") });
  await openProviders(page);
  const resetOff =
    (await teamSwitch(page).getAttribute("aria-checked")) === "false" ||
    !(await toggle.isChecked());
  const summaryAfterReject = await section.innerText();
  await section.screenshot({ path: join(out, "decision-reset.png") });
  const starts = await finishObservation();
  assert.equal(starts.length, 1);
  const { members, decision } = starts[0];
  assert.deepEqual(decision.documents, expected);
  assert.equal(decision.media, false);
  assert.equal(decision.light.modelId, "offline-light");
  assert.equal(members[0].target.modelId, "offline-main");
  const beforeReload = await page.evaluate(() => window.th2.send({ type: "state" }));
  assert.equal(beforeReload.sessions.length, 0);
  assert.equal(beforeReload.project, project);
  await page.reload();
  await openProviders(page);
  const summaryAfterReload = await section.innerText();
  const offAfterReload = (await teamSwitch(page).getAttribute("aria-checked")) === "false";
  assert.ok(offAfterReload);
  await section.screenshot({ path: join(out, "decision-reload.png") });
  await openTeam(page);
  assert.equal(await toggle.isChecked(), false);
  await toggle.check();
  assert.equal(await docs.inputValue(), "");
  assert.equal(await media.isChecked(), false);
  assert.equal((await light.innerText()).trim(), "軽量モデルに切り替えない");
  await toggle.uncheck();
  const state = await page.evaluate(() => window.th2.send({ type: "state" }));
  assert.equal(state.sessions.length, 0);
  assert.equal(state.project, project);
  const methods = readFileSync(join(home, "methods"), "utf8").trim().split("\n");
  assert.deepEqual(methods, [
    "initialize",
    "initialized",
    "config/read",
    "account/read",
    "model/list",
  ]);
  await app.close();
  app = undefined;
  const imageSha256 = Object.fromEntries(
    await Promise.all(
      [
        "decision-options.png",
        "decision-no-key.png",
        "decision-reset.png",
        "decision-reload.png",
      ].map(async (file) => [file, await sha256(join(out, file))]),
    ),
  );
  assert.ok(resetOff, "Decision consent remained enabled after rejection");
  const proof = {
    ...archive,
    imageSha256,
    summaryAfterReject,
    summaryAfterReload,
    offAfterReload,
    ipc: {
      observedAt: "preload ipcRenderer.invoke",
      starts: starts.length,
      documents: decision.documents.length,
      media: decision.media,
      lead: members[0].target.modelId,
      light: decision.light.modelId,
    },
    ...info,
    synthetic: ["project picker", "Codex discovery"],
    methods,
    binarySha256,
    asarSha256,
    scope: "UI and missing-key rejection only. No live inference or document scoring.",
    defaultOff,
    enabledBeforeStart: enabled,
    lowHighSelectable: true,
    codexMediaRejectedBeforeIpc: true,
    documentsEntered: documents.length,
    mediaStates,
    mediaToggle: mediaStates[1] && !mediaStates[2] && attached,
    missingKeyRejected,
    resetOff,
    sessions: state.sessions.length,
  };
  writeFileSync(join(out, "decision.json"), `${JSON.stringify(proof, null, 2)}\n`);
  console.log("packaged Decision 2 offline PASS");
} finally {
  await app?.close();
  rmSync(home, { recursive: true, force: true });
}
