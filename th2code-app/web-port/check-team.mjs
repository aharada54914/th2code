import * as NodeAssert from "node:assert/strict";
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import * as NodeURL from "node:url";
import { build } from "esbuild";
import { _electron as electron } from "playwright";
import {
  openProviders,
  projectDraft,
  selectThread,
  submit,
  teamSwitch,
} from "../scripts/packaged-web-ui.mjs";
import { Store } from "../host/store.ts";

const assert = NodeAssert.default;
const { copyFileSync, mkdirSync, mkdtempSync, realpathSync, rmSync } = NodeFS;
const { tmpdir } = NodeOS;
const { join, resolve } = NodePath;
const { fileURLToPath } = NodeURL;

const home = realpathSync.native(mkdtempSync(join(tmpdir(), "th2-team-")));
const profile = join(home, "profile");
const project = join(home, "team-first");
const other = join(home, "team-second");
const task = "Review the offline team workflow";
const model = "codex-local";
const question = "Allow offline delegation?";

const otherSession = {
  id: "2f5a4407-7fcc-45fd-b57a-e082379e3533",
  project: other,
  task: "Previous offline thread",
  status: "succeeded",
  members: [
    {
      role: "lead",
      paths: [],
      seconds: 60,
      target: { provider: "codex", connectionId: "codex", modelId: model },
    },
  ],
};

async function prepare() {
  for (const dir of [profile, project, other]) mkdirSync(dir);
  const store = new Store(join(profile, "sessions.db"));
  try {
    store.selectProject(other, true);
    store.open(otherSession);
  } finally {
    store.db.close();
  }
  for (const file of ["index.html", "ui.js", "ui.css", "preload.cjs"])
    copyFileSync(resolve(".audit/production/dist", file), join(home, file));

  // A cancelled child cannot retry. Keep one sibling alive through the other's failure.
  const result = await build({
    entryPoints: ["host/main.ts"],
    platform: "node",
    bundle: true,
    external: ["electron"],
    format: "cjs",
    outfile: join(home, "main.cjs"),
    metafile: true,
    define: { "import.meta.dirname": "__dirname", TEST_PROJECT: JSON.stringify(project) },
    plugins: [
      {
        name: "team-fixture",
        setup(builder) {
          builder.onLoad({ filter: /[/\\]host[/\\]providers\.ts$/ }, () => ({
            contents: `export const registry = { codex: {
          async models(){return [${JSON.stringify(model)}]},
          async run(job,ctx){
            if(job.target.modelId!==${JSON.stringify(model)} || !job.task.includes(${JSON.stringify(task)})) throw Error("Unexpected team job");
            if(job.role==="lead"){
              const answer=await ctx.ask("plan",${JSON.stringify(question)},["Allow once","Deny"]);
              if(answer!=="Allow once") throw Error("Delegation denied");
              return JSON.stringify({jobs:[1,2]});
            }
            if(job.agentId===job.sessionId+"/2" && job.attempt===1) throw Error("Offline transient failure");
            ctx.emit("Offline child ready");
            ctx.signal.throwIfAborted();
            return new Promise((_,reject)=>ctx.signal.addEventListener("abort",()=>reject(ctx.signal.reason),{once:true}));
          }
        }};`,
          }));
        },
      },
    ],
  });
  assert(Object.hasOwn(result.metafile.inputs, "host/providers.ts"));
}

async function exercise(page) {
  page.setDefaultTimeout(10000);
  const index = join(home, "index.html");
  await page.waitForURL(
    (url) => url.protocol === "file:" && !/[?#]/.test(url.href) && fileURLToPath(url) === index,
    { waitUntil: "domcontentloaded" },
  );
  const button = (name) => page.getByRole("button", { name, exact: true });
  const state = () => page.evaluate(() => window.th2.send({ type: "state" }));
  const initial = await page.evaluate(() =>
    window.th2.send({ type: "probe", provider: "codex", connectionId: "codex" }),
  );
  assert.deepEqual(initial.models.codex, [model]);
  assert.equal(initial.project, project);
  await page.reload();
  await projectDraft(page, project);
  // Another checkout has the newer history. Home must still reuse the host's empty draft.
  const homeLink = page.getByRole("link", { name: "TH2code home", exact: true });
  const entry = () => page.evaluate(() => [location.hash, history.length, history.state]);
  const beforeHome = await entry();
  await homeLink.click();
  await homeLink.click();
  assert.deepEqual(await entry(), beforeHome);
  const draft = page.getByTestId("composer-editor");
  const settings = page.locator('[data-app-modal] [data-workspace-area="settings"]');
  await button("Settings").click();
  await page.locator('[data-app-modal] [data-settings-section="/settings/appearance"]').click();
  const slider = page.locator("#glass-opacity");
  const originalOpacity = await slider.inputValue();
  const setOpacity = async (value) => {
    await slider.fill(value);
    await page.waitForFunction(
      (value) => document.documentElement.style.getPropertyValue("--glass-opacity") === value + "%",
      value,
    );
  };
  const composerFilter = () =>
    page.locator('[data-testid="composer-editor"]:not([data-app-modal] *)').evaluate((editor) => {
      const shell = editor.closest('[data-slot="composer-shell"]');
      const surface = shell.hasAttribute("data-context-row")
        ? editor.closest('[data-slot="composer-host"]')
        : shell;
      return getComputedStyle(surface, "::before").backdropFilter;
    });
  await setOpacity("95");
  const blurred = await composerFilter();
  assert.match(blurred, /blur\((?!0px\))/);
  await setOpacity("100");
  assert.equal(await composerFilter(), "none");
  await setOpacity("95");
  assert.equal(await composerFilter(), blurred);
  await setOpacity(originalOpacity);
  await settings.locator("header").getByRole("button", { name: "Close", exact: true }).click();
  await settings.waitFor({ state: "hidden" });
  await draft.waitFor();
  await draft.click();
  const blocked = await draft.evaluate((element) => {
    const key = "AIza" + "AB1cd".repeat(7);
    const data = new DataTransfer();
    data.setData("text/plain", "GEMINI_API_KEY=" + key);
    const paste = new ClipboardEvent("paste", {
      clipboardData: data,
      bubbles: true,
      cancelable: true,
    });
    return !element.dispatchEvent(paste);
  });
  assert.equal(blocked, true);
  await page.getByText("Paste blocked. Remove the API key and try again.").first().waitFor();
  assert.equal((await draft.innerText()).trim(), "");
  assert.equal(
    await page.evaluate(() => JSON.stringify(localStorage).includes("AB1cd".repeat(7))),
    false,
  );
  await openProviders(page);
  await teamSwitch(page).click();
  for (const i of [1, 2]) {
    await button("相談役の子を追加").click();
    await page.getByLabel("子 " + i + "のモデル", { exact: true }).click();
    await page.getByRole("option", { name: "codex / " + model }).click();
  }
  await page.locator('[data-slot="select-popup"]:visible').waitFor({ state: "hidden" });
  await settings.locator("header").getByRole("button", { name: "Close", exact: true }).click();
  await settings.waitFor({ state: "hidden" });
  await submit(page, task);
  const dialog = page.getByRole("alertdialog");
  const summary = await dialog.innerText();
  assert(summary.includes(project) && summary.split("custom /").length === 3, summary);
  assert.deepEqual((await state()).sessions, [otherSession]);
  await dialog.getByRole("button", { name: "Confirm", exact: true }).click();
  const prompt = page.getByRole("region", { name: "承認待ち" });
  await prompt.getByText(question, { exact: true }).waitFor();
  const pending = await state();
  const [session, ...previous] = pending.sessions;
  assert.deepEqual(previous, [otherSession]);
  assert.equal(session.project, project);
  assert.equal(session.task, task);
  assert.deepEqual(
    session.members.map((m) => [m.role, m.target.modelId]),
    [
      ["lead", model],
      ["custom", model],
      ["custom", model],
    ],
  );
  assert.deepEqual(
    pending.asks.map((a) => [a.sessionId, a.agent, a.text]),
    [[session.id, 0, question]],
  );
  await prompt.getByRole("button", { name: "Allow once", exact: true }).click();
  await prompt.waitFor({ state: "detached" });
  const retry = button("この子だけ再試行");
  await retry.waitFor();
  const failed = await state();
  assert.deepEqual(failed.asks, []);
  assert.deepEqual(
    failed.retries.map((r) => [r.sessionId, r.agent]),
    [[session.id, 2]],
  );
  assert(
    failed.events.some(
      (e) => e.agent === 2 && e.kind === "failed" && e.text.includes("Offline transient failure"),
    ),
  );
  assert(
    failed.events.some(
      (e) => e.agent === 1 && e.kind === "stream" && e.text === "Offline child ready",
    ),
  );
  console.log("PASS team send, lead approval and sibling failure");
  await button("#1 custom · " + model + " を停止").click();
  await page.waitForFunction(async () =>
    (await window.th2.send({ type: "state" })).events.some(
      (e) => e.agent === 1 && e.kind === "cancelled",
    ),
  );
  const stopped = await state();
  assert.deepEqual(stopped.sessions, [{ ...session, status: "waiting_children" }, otherSession]);
  assert.deepEqual(stopped.retries, failed.retries);
  await retry.click();
  await retry.waitFor({ state: "hidden" });
  await page.waitForFunction(async () =>
    (await window.th2.send({ type: "state" })).events.some(
      (e) => e.agent === 2 && e.kind === "stream" && e.text === "Offline child ready",
    ),
  );
  const resumed = await state();
  assert.deepEqual(resumed.retries, []);
  assert.deepEqual(
    resumed.events.filter((e) => e.kind === "running").map((e) => e.agent),
    [0, 1, 2, 2],
  );
  assert(
    resumed.events.some(
      (e) => e.agent === 2 && e.kind === "stream" && e.text === "Offline child ready",
    ),
  );
  console.log("PASS child 1 stopped, only child 2 retried");
  await button("Stop generation").click();
  await page.getByText(/追加質問の宛先/).waitFor();
  const done = await state();
  assert.deepEqual(done.sessions, [{ ...session, status: "cancelled" }, otherSession]);
  assert(done.events.some((e) => e.agent === 2 && e.kind === "cancelled"));
  const previousRow = await selectThread(page, otherSession.task);
  await projectDraft(page, other);
  await previousRow.and(page.locator('[aria-current="page"]')).waitFor({ state: "hidden" });
  await page.waitForFunction(
    async (path) => (await window.th2.send({ type: "state" })).project === path,
    other,
  );
  const editor = page.getByTestId("composer-editor");
  await editor.waitFor();
  assert.equal(await editor.innerText().then((s) => s.trim()), "");
  assert.deepEqual((await state()).sessions, done.sessions);
}

let app;
try {
  await prepare();
  const env = { HOME: home, TMPDIR: home, TEMP: home, TMP: home, LANG: "en_US.UTF-8" };
  for (const key of [
    "PATH",
    "DISPLAY",
    "WAYLAND_DISPLAY",
    "XAUTHORITY",
    "SystemRoot",
    "WINDIR",
    "ComSpec",
    "PATHEXT",
  ])
    if (process.env[key]) env[key] = process.env[key];
  if (process.platform === "win32")
    Object.assign(env, { USERPROFILE: home, APPDATA: home, LOCALAPPDATA: home });
  app = await electron.launch({
    chromiumSandbox: true,
    args: [
      "--user-data-dir=" + profile,
      "--lang=en-US",
      "--disable-background-networking",
      "--host-resolver-rules=MAP * ~NOTFOUND",
      join(home, "main.cjs"),
    ],
    env,
  });
  const errors = [];
  app.process().stderr.on("data", (chunk) => {
    if (chunk.toString().includes("DENIED_NETWORK")) errors.push("DENIED_NETWORK");
  });
  app.context().on("weberror", (event) => errors.push(event.error().message));
  app.context().on("request", (r) => {
    if (!/^(file|data|blob):/.test(r.url())) errors.push(r.resourceType());
  });
  const page = await app.firstWindow();
  page.on("websocket", () => errors.push("WebSocket"));
  assert.equal(await app.evaluate(({ app }) => app.getPath("userData")), profile);
  try {
    await exercise(page);
  } catch (error) {
    console.error((await page.locator("body").innerText()).slice(-1200));
    throw error;
  }
  assert.deepEqual(errors, []);
  console.log("PASS production web-port team session stop and project switch, offline");
} finally {
  try {
    await app?.close();
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
}
