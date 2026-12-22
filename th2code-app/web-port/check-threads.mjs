import * as NodeAssert from "node:assert/strict";
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import { DatabaseSync } from "node:sqlite";
import { pathToFileURL } from "node:url";
import { _electron as electron } from "playwright";
import { Store } from "../host/store.ts";

const assert = NodeAssert.default;
const { accessSync, constants, mkdirSync, mkdtempSync, realpathSync, rmSync } = NodeFS;
const { tmpdir } = NodeOS;
const { join, resolve } = NodePath;

assert(
  process.argv.length === 3 && process.argv[2],
  "Usage: node web-port/check-threads.mjs <--staged | packaged executable>",
);
const staged = process.argv[2] === "--staged";
const executablePath = staged ? undefined : realpathSync.native(process.argv[2]);
if (executablePath) accessSync(executablePath, constants.X_OK);
const home = realpathSync.native(mkdtempSync(join(tmpdir(), "th2-thread-")));
const profile = join(home, "profile");
const project = join(home, "fixture-project");
const id = "d5c79282-22c3-4e38-a682-ab1210139b0a";
const original = "Offline sidebar fixture";
const renamed = "Renamed offline fixture";
const failures = new Set();

const env = {
  HOME: home,
  TMPDIR: home,
  TMP: home,
  TEMP: home,
  LANG: "en_US.UTF-8",
};
if (staged) env.TH2_NODE = process.execPath;
if (process.platform === "win32") {
  env.USERPROFILE = home;
  env.APPDATA = join(home, "AppData", "Roaming");
  env.LOCALAPPDATA = join(home, "AppData", "Local");
}
for (const key of [
  "PATH",
  "DISPLAY",
  "XAUTHORITY",
  "WAYLAND_DISPLAY",
  "SystemRoot",
  "WINDIR",
  "ComSpec",
  "PATHEXT",
]) {
  if (process.env[key]) env[key] = process.env[key];
}

async function launch(check) {
  const app = await electron.launch({
    executablePath,
    chromiumSandbox: true,
    timeout: 18000,
    args: [
      "--user-data-dir=" + profile,
      "--lang=en-US",
      "--disable-background-networking",
      "--host-resolver-rules=MAP * ~NOTFOUND",
      ...(staged ? [resolve(".audit/production")] : []),
    ],
    env,
  });
  try {
    const context = app.context();
    context.on("weberror", (event) => failures.add(event.error().message));
    context.on("request", (request) => {
      if (!/^(file|data|blob):/.test(request.url()))
        failures.add("External " + request.resourceType());
    });
    app.process().stderr.on("data", (chunk) => {
      if (chunk.toString().includes("DENIED_NETWORK")) failures.add("DENIED_NETWORK");
    });
    const page = await app.firstWindow({ timeout: 12000 });
    page.setDefaultTimeout(8000);
    page.on("websocket", () => failures.add("WebSocket"));
    assert.equal(await app.evaluate(({ app }) => app.getPath("userData")), profile);
    // The initial bundle load belongs to startup, not the per-action deadline.
    const appPath = await app.evaluate(({ app }) => app.getAppPath());
    const entry = pathToFileURL(join(appPath, "dist", "index.html")).href;
    await page.waitForURL((url) => url.href === entry, {
      waitUntil: "domcontentloaded",
      timeout: 18000,
    });
    assert.equal(page.url(), entry);
    const saved = await page.evaluate(async () => {
      const state = await window.th2.send({ type: "state" });
      return state.sessions.map(({ id, task, status }) => ({ id, task, status }));
    });
    assert.deepEqual(saved, [{ id, task: original, status: "succeeded" }]);
    await check(page);
  } finally {
    await app.close();
  }
  assert.deepEqual([...failures], []);
}

async function row(page, section, title = renamed) {
  if (section === "snoozed") {
    const toggle = page.getByTestId("sidebar-snoozed-shelf-toggle");
    if ((await toggle.getAttribute("aria-expanded")) === "false") await toggle.click();
  }
  const item = page
    .locator('[data-thread-item][data-sidebar-section="' + section + '"]')
    .filter({ has: page.getByText(title, { exact: true }) });
  await item.waitFor({ state: "visible" });
  return item.locator("[data-sidebar-row]");
}

async function menu(page, thread, label) {
  await thread.click({ button: "right" });
  return page.getByRole("menuitem").filter({ has: page.getByText(label, { exact: true }) });
}

try {
  if (process.platform === "win32") {
    mkdirSync(env.APPDATA, { recursive: true });
    mkdirSync(env.LOCALAPPDATA, { recursive: true });
  }
  mkdirSync(profile);
  mkdirSync(project);
  const store = new Store(join(profile, "sessions.db"));
  try {
    store.open({
      id,
      project,
      task: original,
      status: "succeeded",
      members: [
        {
          role: "lead",
          paths: [],
          seconds: 60,
          target: { provider: "codex", connectionId: "codex", modelId: "offline-fixture" },
        },
      ],
    });
    if (staged) {
      // Keep over 1,024 shared lines across both sides after whitespace normalization.
      const shared = Array.from({ length: 600 }, (_, i) => `shared ${i}`);
      const count = shared.length + 1;
      const patch = [
        "diff --git a/sample.txt b/sample.txt",
        "--- a/sample.txt",
        "+++ b/sample.txt",
        `@@ -1,${count} +1,${count} @@`,
        "-before",
        ...shared.map((line) => "-" + line),
        "+after",
        ...shared.map((line) => "+  " + line),
        "",
      ].join("\n");
      store.event(id, 0, "user", original);
      store.event(id, 0, "diff", patch);
      store.event(id, 0, "succeeded", "Change ready.");
    }
  } finally {
    store.db.close();
  }

  if (staged) {
    mkdirSync(join(project, ".agents/skills/example"), { recursive: true });
    NodeFS.writeFileSync(
      join(project, ".agents/skills/example/SKILL.md"),
      "---\nname: example\n---\nUse local fixtures.",
    );
    NodeFS.writeFileSync(join(project, "notes.md"), "Local file contents.");
    await launch(async (page) => {
      await page.getByRole("button", { name: "開発ツール" }).first().click();
      const panel = page.getByRole("dialog").filter({ hasText: "開発チャット" });
      const click = async (name) =>
        panel.getByRole("button", { name, exact: true }).first().click();
      await click("スキル");
      await click("example");
      await click("本文を挿入");
      assert.equal(await panel.locator("textarea").inputValue(), "Use local fixtures.");
      await click("ファイル");
      await click("ルート");
      await click("notes.md");
      await page.waitForFunction(
        () =>
          document.querySelector('[role="dialog"] textarea[aria-label="ファイル本文"]')?.value ===
          "Local file contents.",
      );
      assert.equal(await panel.locator("textarea").inputValue(), "Local file contents.");
      await click("履歴検索");
      await panel.getByPlaceholder("このプロジェクトの会話と実行結果を検索").fill("offline");
      await panel.locator("mark").first().waitFor();
      await click("キー設定");
      const key = panel.getByPlaceholder("mod+b", { exact: true }).first();
      await key.fill("mod+shift+9");
      await click("保存");
      await panel.getByText("端末に保存しました").waitFor();
      await click("既定に戻す");
      for (const tab of [
        "ターミナル",
        "Git",
        "MCP・ACP",
        "ワークフロー",
        "ブラウザー",
        "開発チャット",
      ])
        await click(tab);
      await page.keyboard.press("Escape");
      await panel.waitFor({ state: "hidden" });
      console.log("Development tools: skills, files, history, shortcuts, navigation PASS");

      await (await row(page, "active", original)).click();
      await page.getByText("Change ready.", { exact: true }).waitFor();
      const button = (name) => page.getByRole("button", { name, exact: true });
      const changed = button("Changed 1 file");
      const work = page.getByRole("button", { name: /^Worked for / });
      await changed.or(work).first().waitFor();
      if (!(await changed.isVisible())) await work.click();
      await changed.click();
      await button("Open diff").click();
      await button("Collapse sample.txt").waitFor();
      const deleted = page.locator('diffs-container [data-line][data-line-type="change-deletion"]');
      const added = page.locator('diffs-container [data-line][data-line-type="change-addition"]');
      await deleted.filter({ hasText: "before" }).waitFor();
      await added.filter({ hasText: "after" }).waitFor();
      const indentation = deleted.filter({ hasText: "shared 0" });
      assert.equal(await indentation.count(), 0);
      await button("Show whitespace changes").click();
      await indentation.waitFor();
      await button("Hide whitespace changes").click();
      await indentation.waitFor({ state: "hidden" });
      await added.filter({ hasText: "after" }).waitFor();

      using db = new DatabaseSync(join(profile, "sessions.db"));
      const diff = db
        .prepare(
          "DELETE FROM events WHERE sessionId=? AND seq=2 AND kind='diff' RETURNING rowid, *",
        )
        .get(id);
      assert(diff);
      try {
        await page.getByText("No patch available for this selection.", { exact: true }).waitFor();
        assert.equal(await deleted.or(added).count(), 0);
        assert.equal(await button("Collapse sample.txt").count(), 0);
      } finally {
        // Store.events() reads in rowid order across restarts.
        db.prepare(
          "INSERT INTO events(rowid,eventId,sessionId,agent,seq,kind,text) VALUES ($rowid,$eventId,$sessionId,$agent,$seq,$kind,$text)",
        ).run(diff);
      }
      console.log("Tool call diff: rendered changes, whitespace toggle and missing patch PASS");
    });
  }
  await launch(async (page) => {
    const thread = await row(page, "active", original);
    await (await menu(page, thread, "Rename…")).click();
    const input = page.locator("[data-thread-item] input:visible");
    assert.equal(await input.inputValue(), original);
    await input.fill(renamed);
    await input.press("Enter");
    await row(page, "active");
  });
  for (const [action, before, after] of [
    ["Pin", "active", "pinned"],
    ["Unpin", "pinned", "active"],
    ["Snooze", "active", "snoozed"],
  ]) {
    await launch(async (page) => {
      const thread = await row(page, before);
      console.log("Restart verified:", renamed, before);
      const choice = await menu(page, thread, action);
      if (action === "Snooze") {
        await choice.hover();
        await page
          .locator('[data-context-menu][data-level="1"] [role="menuitem"][aria-label]')
          .first()
          .click();
      } else {
        await choice.click();
      }
      await row(page, after);
    });
  }
  await launch(async (page) => {
    const thread = await row(page, "snoozed");
    const wake = await menu(page, thread, "Wake");
    await wake.waitFor({ state: "visible" });
    assert(await wake.isEnabled());
    await wake.click();
    await row(page, "active");
  });
  await launch(async (page) => {
    await row(page, "active");
    console.log("Restart verified:", renamed, "active after Wake");
  });
  console.log("PASS rename, pin, unpin, snooze and wake survived separate Electron restarts");
} finally {
  rmSync(home, { recursive: true, force: true });
}
