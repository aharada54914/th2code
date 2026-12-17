import * as NodeAssert from "node:assert/strict";
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import * as NodeURL from "node:url";
import { build } from "esbuild";
import { _electron as electron } from "playwright";

import { task, question, answer } from "./approval-provider.mjs";

const assert = NodeAssert.default;
const { copyFileSync, mkdirSync, mkdtempSync, realpathSync, rmSync } = NodeFS;
const { tmpdir } = NodeOS;
const { join, resolve } = NodePath;
const { fileURLToPath } = NodeURL;

const home = realpathSync.native(mkdtempSync(join(tmpdir(), "th2-approval-")));
const profile = join(home, "profile");
const project = join(home, "offline-project");
async function prepare() {
  mkdirSync(project);
  for (const file of ["index.html", "ui.js", "ui.css", "preload.cjs"])
    copyFileSync(resolve(".audit/production/dist", file), join(home, file));

  // Keep production IPC, persistence and execution. Replace only the provider registry.
  const result = await build({
    entryPoints: ["host/main.ts"],
    platform: "node",
    bundle: true,
    external: ["electron"],
    format: "cjs",
    outfile: join(home, "main.cjs"),
    define: { "import.meta.dirname": "__dirname", TEST_PROJECT: JSON.stringify(project) },
    metafile: true,
    plugins: [
      {
        name: "offline-provider",
        setup(b) {
          b.onResolve({ filter: /^\.\/providers\.ts$/ }, () => ({
            path: resolve("web-port/approval-provider.mjs"),
          }));
        },
      },
    ],
  });
  assert(result.metafile.inputs["web-port/approval-provider.mjs"]);
  assert(!result.metafile.inputs["host/providers.ts"]);
}

async function exercise(page) {
  page.setDefaultTimeout(15000);
  const index = join(home, "index.html");
  await page.waitForURL(
    (url) => url.protocol === "file:" && !/[?#]/.test(url.href) && fileURLToPath(url) === index,
    { waitUntil: "domcontentloaded" },
  );
  const state = () => page.evaluate(() => window.th2.send({ type: "state" }));
  const models = await page.evaluate(
    async () =>
      (
        await window.th2.send({
          type: "probe",
          provider: "codex",
          connectionId: "codex",
        })
      ).models.codex,
  );
  assert.deepEqual(models, ["codex-local"]);
  await page.reload();
  await page.getByRole("button", { name: "New thread in offline-project", exact: true }).click();
  const editor = page.locator('[contenteditable="true"]:visible').first();
  await editor.click();
  await page.keyboard.insertText(task);
  await editor.press("Enter");
  const dialog = page.getByRole("alertdialog");
  const summary = await dialog.innerText();
  assert(summary.includes(project) && summary.includes("codex-local"), summary);
  assert.deepEqual((await state()).sessions, []);
  await dialog.getByRole("button", { name: "Confirm", exact: true }).click();

  const prompt = page.getByRole("region", { name: "承認待ち" });
  await prompt.getByText(question, { exact: true }).waitFor();
  await prompt.getByText(task, { exact: true }).waitFor();
  const pending = await state();
  assert.equal(pending.sessions.length, 1);
  const [session] = pending.sessions;
  assert.equal(session.task, task);
  assert.equal(session.status, "running");
  assert.equal(session.members.length, 1);
  assert.equal(session.members[0].role, "lead");
  assert.equal(pending.asks.length, 1);
  assert.equal(pending.asks[0].sessionId, session.id);
  assert.equal(pending.asks[0].agent, 0);
  assert.equal(pending.asks[0].text, question);
  assert.equal(await page.getByText(answer).count(), 0);
  await prompt.getByRole("button", { name: "Allow once", exact: true }).click();
  await prompt.waitFor({ state: "detached" });
  await page.getByText(answer, { exact: true }).waitFor();
  const done = await state();
  assert.deepEqual(done.asks, []);
  assert.deepEqual(
    done.sessions.map((s) => [s.id, s.status]),
    [[session.id, "succeeded"]],
  );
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
    args: ["--user-data-dir=" + profile, "--lang=en-US", join(home, "main.cjs")],
    env,
  });
  const errors = [];
  app.process().stderr.on("data", (chunk) => {
    if (chunk.toString().includes("DENIED_NETWORK")) errors.push("DENIED_NETWORK");
  });
  app.context().on("weberror", (e) => errors.push(e.error().message));
  app.context().on("request", (r) => {
    if (!/^(file|blob|data):/.test(r.url())) errors.push(r.resourceType());
  });
  const page = await app.firstWindow();
  page.on("websocket", () => errors.push("WebSocket"));
  assert.equal(await app.evaluate(({ app }) => app.getPath("userData")), profile);
  await exercise(page);
  assert.deepEqual(errors, []);
  console.log("PASS production web-port single-agent send, pending approval and resolution");
} finally {
  try {
    await app?.close();
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
}
