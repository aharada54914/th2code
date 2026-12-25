import { chromiumNetwork, checkChromium } from "../scripts/chromium-network.mjs";
import * as NodeAssert from "node:assert/strict";
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import { _electron as electron } from "playwright";

const assert = NodeAssert.default;
const {
  accessSync,
  constants,
  cpSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  statSync,
  writeFileSync,
} = NodeFS;
const { tmpdir } = NodeOS;
const { dirname, join, resolve } = NodePath;

const select = '[data-slot="select-trigger"]';
const toggle = '[role="switch"]';
const pages = {
  general: ["#language", select],
  appearance: ["text=Create theme", 'button:has-text("Add theme")'],
  chat: ["#tool-call-visibility", select],
  diffs: ["#hide-whitespace-changes", toggle],
  keybindings: ["#keybindings", 'input[role="searchbox"]'],
  voice: ["#read-aloud", select],
  "snap-shot": ["#snap-shot-enabled", toggle],
  providers: ["#providers", 'button[aria-label="Add provider"]'],
  tools: ["#mcp-servers", 'button:has-text("Add server")'],
  threads: ["#default-permissions", select],
  browser: ["#agent-browser-access", toggle],
  devices: ["#agent-device-access", toggle],
  "scheduled-tasks": ["#scheduled-tasks", 'button:has-text("New task")'],
  projects: ['h2:text-is("Choose a project")', 'button:has-text("Add project")'],
  "source-control": ["#automatic-pull", toggle],
  worktrees: ["#start-from-origin", toggle],
  connections: ["#remote-environments", 'button[aria-label="Add environment"]'],
  access: ["#connections-environment", 'button[aria-label="More actions for this machine"]'],
  secrets: ["#secret-providers", 'button:has-text("Add provider")'],
  maintenance: ["#diagnostics", 'a:has-text("View diagnostics")'],
  diagnostics: [
    "Local session diagnostics",
    'button[aria-label="Refresh local diagnostics"]',
    "maintenance",
  ],
  labs: ["#workflows-beta", toggle],
  about: ["#app-version", '#open-source-licenses a:has-text("View licenses")'],
  "open-source-licenses": [
    "text=Third-party notices",
    'button[aria-label="Search open-source licenses"]',
    "about",
  ],
  archived: ["#archive", null],
};
const locked = new Set(["browser", "devices", "source-control", "worktrees", "threads", "labs"]);
const gated = new Set(["tools", "secrets"]);

// Supplemental UI coverage only. Never use this projection for production assertions.
function fixtureSource(source, feature) {
  function replaceOnce(from, to) {
    if (source.match(from)?.length !== 1) throw Error(`Unexpected desktop fixture input: ${from}`);
    source = source.replace(from, to);
  }
  replaceOnce(
    /permissions: \[AuthOrchestrationReadScope, AuthOrchestrationOperateScope\]/g,
    'permissions: [AuthOrchestrationReadScope, AuthOrchestrationOperateScope, "providers:manage", "settings:write", "diagnostics:read"]',
  );
  // Simulate writable rows in the disposable fixture so their controls are exercised.
  if (feature === "tools") {
    replaceOnce(
      /"projectSettingsOverrides",\s*"favorites",\s*"providerModelPreferences"\s*\]/g,
      '"projectSettingsOverrides", "favorites", "providerModelPreferences", "defaultRuntimeMode", "enableAgentBrowserAccess", "enableAgentDeviceAccess", "defaultAutoPull", "newWorktreesStartFromOrigin", "workflowsEnabled"]',
    );
    replaceOnce(
      /localDefaults\d* = \{\s*\.\.\.DEFAULT_SERVER_SETTINGS,/g,
      "$& mcpGatewayEnabled: true,",
    );
  } else {
    replaceOnce(
      /settings: localDefaults\d*,/g,
      "$& featureFlags: { secretProviders: true }, secretProviderSettings: true,",
    );
  }
  return source;
}

assert(
  process.argv.length === 2 || (process.argv.length === 3 && process.argv[2]),
  "Usage: node web-port/check.mjs [packaged executable]",
);
const executablePath = process.argv[2] && realpathSync(process.argv[2]);
let archive;
if (executablePath) {
  assert(statSync(executablePath).isFile(), "Expected a packaged executable");
  accessSync(executablePath, constants.X_OK);
  const resources = process.platform === "darwin" ? "../Resources" : "resources";
  archive = realpathSync(join(dirname(executablePath), resources, "app.asar"));
  assert(statSync(archive).isFile(), "Expected a packaged app.asar");
}
const staged = resolve(".audit/production");
async function checkBlockedButton(button) {
  assert.equal(await button.count(), 1);
  assert(await button.isVisible());
  assert(await button.isDisabled());
  assert(
    await button.evaluate((node) => {
      let clicked = false;
      const observe = () => {
        clicked = true;
      };
      node.addEventListener("click", observe);
      node.focus();
      node.click();
      node.removeEventListener("click", observe);
      return !clicked && document.activeElement !== node;
    }),
  );
}

async function checkKeybindings(panel, content, search) {
  await panel
    .getByText("Customize keyboard shortcuts on this device.", {
      exact: true,
    })
    .waitFor();
  const editor = panel.getByText("キー設定を編集", { exact: true });
  await editor.click();
  await panel.getByPlaceholder("コマンド名を検索").waitFor();
  await editor.click();
  for (const name of ["Add keybinding", "Open keybindings.json"])
    await checkBlockedButton(content.getByRole("button", { name, exact: true }));
  const groups = panel.locator('section[id^="keybindings-"]');
  await groups.locator("kbd").first().waitFor();
  assert.equal(
    await groups.locator('button, input, [contenteditable="true"], [role="button"]').count(),
    0,
  );
  await search.click();
  await search.fill("th2code-no-such-keybinding-12345");
  await panel.getByText("No keybindings match your search.", { exact: true }).waitFor();
  assert.equal(await groups.count(), 0);
  await search.press("Escape");
  assert.equal(await search.inputValue(), "");
  await groups.locator("kbd").first().waitFor();
}

async function checkDiagnostics(page, content, refresh) {
  await content
    .getByText("Process metrics, traces and server logs are unavailable in TH2code.", {
      exact: true,
    })
    .waitFor();
  assert.equal(await content.getByRole("button").count(), 1);
  async function verifyCounts() {
    const counts = await page.evaluate(async () => {
      const state = await window.th2.send({ type: "state" });
      return ["sessions", "events", "asks", "retries"].map((key) => {
        if (!Array.isArray(state[key])) throw Error(`Invalid local ${key}`);
        return state[key].length;
      });
    });
    const labels = ["Sessions", "Events", "Pending questions", "Pending retries"];
    for (const [index, label] of labels.entries()) {
      const value = content
        .getByText(label, { exact: true })
        .locator("xpath=../following-sibling::div[1]");
      await value.waitFor();
      assert.equal(await value.textContent(), counts[index].toLocaleString("en-US"), label);
    }
  }
  await verifyCounts();
  // Local IPC can finish between Playwright polls. Record the pending transition before clicking.
  const pending = await refresh.evaluateHandle((button) => {
    const state = { seen: false };
    const observer = new MutationObserver(() => {
      state.seen = true;
      observer.disconnect();
    });
    observer.observe(button, { attributeFilter: ["disabled"] });
    return state;
  });
  await refresh.click();
  await page.waitForFunction((state) => state.seen, pending);
  await pending.dispose();
  await refresh.click({ trial: true });
  await verifyCounts();
}

async function checkProviders(page, content) {
  assert.equal(await content.getByRole("button", { name: "Add provider", exact: true }).count(), 0);
  const refresh = content.getByRole("button", {
    name: /Refresh provider status/,
  });
  const refreshed = await page.evaluateHandle(() => {
    const state = { seen: false };
    window.addEventListener(
      "th2:state",
      () => {
        state.seen = true;
      },
      { once: true },
    );
    return state;
  });
  await refresh.click();
  await page.waitForFunction((state) => state.seen, refreshed);
  await refreshed.dispose();
  const providers = await page.evaluate(async () => {
    const { models, agyRunnable } = await window.th2.send({ type: "state" });
    return Object.entries(models).map(([id, list]) => ({
      id,
      enabled: list.length > 0 && (id !== "antigravity" || agyRunnable === true),
    }));
  });
  for (const id of ["codex", "claude-code", "gemini-api", "antigravity"])
    assert(
      providers.some((p) => p.id === id),
      `Missing local provider ${id}`,
    );
  assert.equal(
    await content.locator('button[aria-label^="Select "][aria-pressed]').count(),
    providers.length,
  );
  const detail = content.locator("[data-provider-detail]");
  for (const { id, enabled } of providers) {
    const row = content.getByRole("button", {
      name: `Select ${id}`,
      exact: true,
    });
    await row.click();
    await row.and(page.locator('[aria-pressed="true"]')).waitFor();
    const toggle = content.getByRole("switch", {
      name: `Enable ${id}`,
      exact: true,
    });
    assert(await toggle.isDisabled(), id);
    assert.equal(await toggle.getAttribute("aria-checked"), String(enabled), id);
    await detail.getByRole("heading", { name: id, exact: true }).waitFor();
    await detail.getByRole("heading", { name: "Models", exact: true }).waitFor();
    // Probing can contact a provider. Exercise the confirmation path without disconnecting.
    const probe = detail.getByRole("button", { name: "接続確認", exact: true });
    await probe.click({ trial: true });
    await detail.getByRole("button", { name: "切断", exact: true }).click();
    const dialog = page.getByRole("alertdialog", {
      name: `${id} を切断しますか？`,
      exact: true,
    });
    await dialog
      .getByText("この接続を使う実行中のセッションも停止します。", {
        exact: true,
      })
      .waitFor();
    await dialog.getByRole("button", { name: "Cancel", exact: true }).click();
    await dialog.waitFor({ state: "hidden" });
    await probe.click({ trial: true });
  }
}

async function checkHostSwitch(page, panel) {
  const optIn = panel.getByRole("switch", {
    name: "Freefall を有効にする",
    exact: true,
  });
  async function verify(enabled) {
    await optIn.and(page.locator(`[aria-checked="${enabled}"]`)).waitFor();
    assert.equal(
      await page.evaluate(
        async () => (await window.th2.send({ type: "state" })).desktopOptIn.freefall,
      ),
      enabled,
    );
  }
  await verify(false);
  await optIn.click();
  await verify(true);
  await optIn.click();
  await verify(false);
}

async function run(feature, names, dir, saved, restart = false) {
  const mode = feature ? `${feature}-fixture` : restart ? "production-restart" : "production";
  const networkLog = join(dir, mode + ".netlog");
  let app;
  const failures = new Set();
  let section = "startup";
  function fail(msg) {
    failures.add(`${mode}/${section} ${msg}`);
  }
  let completed = 0;
  let actionable = 0;
  try {
    const profile = join(dir, "profile");
    mkdirSync(profile, { recursive: true });
    const target = feature ? join(dir, "fixture") : (archive ?? staged);
    const env = {
      HOME: dir,
      TMPDIR: dir,
      TMP: dir,
      TEMP: dir,
      LANG: "en_US.UTF-8",
    };
    if (!executablePath) env.TH2_NODE = process.execPath;
    if (process.platform === "win32") {
      env.USERPROFILE = dir;
      env.APPDATA = join(dir, "AppData", "Roaming");
      env.LOCALAPPDATA = join(dir, "AppData", "Local");
      mkdirSync(env.APPDATA, { recursive: true });
      mkdirSync(env.LOCALAPPDATA, { recursive: true });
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

    if (feature) {
      cpSync(staged, target, { recursive: true });
      const js = join(target, "dist/ui.js");
      writeFileSync(js, fixtureSource(readFileSync(js, "utf8"), feature));
    }
    app = await electron.launch({
      executablePath,
      chromiumSandbox: true,
      args: [
        `--user-data-dir=${profile}`,
        "--lang=en-US",
        "--log-net-log=" + networkLog,
        "--disable-background-networking",
        "--host-resolver-rules=MAP * ~NOTFOUND",
        ...(executablePath ? [] : [target]),
      ],
      env,
      timeout: 18000,
    });
    const context = app.context();
    context.setDefaultTimeout(5000);
    context.on("weberror", (e) => fail(`page error: ${e.error().message.slice(0, 180)}`));
    context.on("console", (msg) => {
      if (msg.type() === "error") fail(msg.text().slice(0, 180));
    });
    context.on("request", (req) => {
      if (!/^(file|blob|data):/.test(req.url())) fail(`external ${req.resourceType()}`);
    });
    context.on("requestfailed", (req) =>
      fail(`failed ${req.resourceType()} ${req.failure()?.errorText}`),
    );
    app.process().stderr.on("data", (chunk) => {
      if (chunk.toString().includes("DENIED_NETWORK")) fail("DENIED_NETWORK");
    });
    await context.addInitScript(() => {
      document.addEventListener("securitypolicyviolation", (e) =>
        console.error(`CSP violation ${e.violatedDirective}`),
      );
    });
    const page = await app.firstWindow({ timeout: 12000 });
    page.on("websocket", () => fail("WebSocket opened"));
    page.on("crash", () => fail("renderer crashed"));
    const sidebar = page.getByRole("button", { name: "Settings", exact: true });
    const modal = page.locator("[data-app-modal]");
    const panel = modal.locator('[data-workspace-area="settings"]');
    async function checkBrand(container) {
      assert.match(await container.innerText(), /\bTH2code\b/);
      const logo = container.locator('img[src^="data:image/svg+xml"]');
      await logo.waitFor();
      await logo.evaluate((img) => img.decode());
      assert.deepEqual(
        await logo.evaluate((img) => [img.naturalWidth, img.naturalHeight]),
        [1024, 1024],
      );
    }
    async function checkPrivacy() {
      const oldLabel = await page.evaluate(() => {
        const attrs = ["title", "aria-label", "alt", "placeholder"];
        const labels = [document.title, document.body.innerText];
        for (const node of document.querySelectorAll("[title],[aria-label],[alt],[placeholder]"))
          for (const attr of attrs) labels.push(node.getAttribute(attr) ?? "");
        return labels.some((s) => /\bT3[ \u00a0-]?Code\b|\bTH2code Code\b/i.test(s));
      });
      if (oldLabel) fail("legacy product label in visible text or accessibility metadata");
      if (
        await page.evaluate(() =>
          [localStorage, sessionStorage].some((storage) =>
            Object.keys(storage).some((key) =>
              /backgroundActivity\.clientId|posthog|telemetry|analytics[._-]?device|distinct[._-]?id/i.test(
                key,
              ),
            ),
          ),
        )
      )
        fail("unexpected tracking identifier in browser storage");
      if (
        /T3\s*Connect|telemetry|テレメトリ/i.test(await page.locator("body").innerText()) ||
        (await page
          .locator(
            '#t3-connect,#telemetry-export,[aria-label*="T3 Connect" i],[aria-label*="telemetry" i]',
          )
          .count())
      )
        fail("T3 Connect or telemetry present");
    }
    await page.waitForLoadState("load", { timeout: 12000 });
    await page.getByRole("button", { name: /^(Settings|設定)$/ }).waitFor({ timeout: 12000 });
    if (process.platform === "linux" && mode === "production") {
      const recovered = await page.evaluate(() => {
        const memory = new WebAssembly.Memory({ initial: 1 });
        // Import one page as a.m and export r(i32) to read one unsigned byte at the given offset.
        const mod = new WebAssembly.Module(
          new Uint8Array([
            0, 97, 115, 109, 1, 0, 0, 0, 1, 6, 1, 96, 1, 127, 1, 127, 2, 8, 1, 1, 97, 1, 109, 2, 0,
            1, 3, 2, 1, 0, 7, 5, 1, 1, 114, 0, 0, 10, 9, 1, 7, 0, 32, 0, 45, 0, 0, 11,
          ]),
        );
        const read = new WebAssembly.Instance(mod, { a: { m: memory } }).exports.r;
        try {
          read(memory.buffer.byteLength);
          return false;
        } catch (error) {
          return error instanceof WebAssembly.RuntimeError && read(0) === 0;
        }
      });
      assert(recovered, "Expected a catchable Wasm bounds error followed by a successful read");
    }
    assert.equal(
      realpathSync(await app.evaluate(({ app }) => app.getAppPath())),
      realpathSync(target),
    );
    assert.equal(
      realpathSync(await app.evaluate(({ app }) => app.getPath("userData"))),
      realpathSync(profile),
    );
    if (executablePath) assert(await app.evaluate(({ app }) => app.isPackaged));
    if (!restart) await page.reload({ waitUntil: "load", timeout: 12000 });
    await sidebar.waitFor({ timeout: 12000 });
    assert.equal(await app.evaluate(({ app }) => app.name), "TH2code");
    const home = page.getByRole("link", { name: "TH2code home", exact: true });
    await checkBrand(home);
    await checkPrivacy();
    await sidebar.click();
    await panel.locator("#language").waitFor();
    const nav = modal.locator("[data-settings-section]");
    for (const path of await nav.evaluateAll((nodes) =>
      nodes.map((n) => n.dataset.settingsSection),
    )) {
      if (!Object.keys(pages).some((key) => path === `/settings/${key}` && !pages[key][2]))
        fail(`unexpected section ${path}`);
    }
    for (const name of names) {
      const [target, selector, parent] = pages[name];
      const start = Date.now();
      const previous = failures.size;
      let result = "failed";
      console.log(`Starting ${mode}/${name}`);
      section = name;
      try {
        const item = modal.locator(`[data-settings-section="/settings/${parent ?? name}"]`);
        if (gated.has(name) && feature !== name) {
          if (await item.count()) throw Error("unsupported section present");
          result = "hidden";
          continue;
        }
        if (parent) await panel.locator(pages[parent][1]).click();
        else await item.click();
        await item.and(page.locator('[aria-current="page"]')).waitFor();
        if (name === "labs") {
          const warning = panel.locator('[role="dialog"][aria-labelledby="labs-warning-title"]');
          await warning.getByRole("button", { name: "I understand", exact: true }).click();
          await warning.waitFor({ state: "hidden" });
        }
        const content =
          name === "diagnostics"
            ? panel.locator("section").filter({
                has: page.getByRole("heading", {
                  name: target,
                  level: 2,
                  exact: true,
                }),
              })
            : panel.locator(target);
        await content.waitFor();
        if (!(await content.innerText()).trim()) throw Error(`empty ${target}`);
        if (name === "about") await checkBrand(content);
        if (name === "archived") {
          await content.getByText("No archived threads", { exact: true }).waitFor();
          await content.getByText("Archive a thread", { exact: true }).waitFor();
          await checkPrivacy();
          await panel.getByRole("button", { name: "Close", exact: true }).click();
          await modal.waitFor({ state: "hidden" });
          await sidebar.waitFor();
        } else {
          const scope =
            name === "diagnostics" || (target.startsWith("#") && name !== "about")
              ? content
              : panel;
          const control = scope.locator(selector);
          if (name === "keybindings") {
            await checkKeybindings(panel, content, control);
            result = "searchable, local editor";
            continue;
          }
          if (["scheduled-tasks", "connections", "access"].includes(name)) {
            const reason =
              name === "scheduled-tasks"
                ? "Read-only. TH2code cannot schedule tasks or receive webhooks."
                : name === "access"
                  ? "Read-only. TH2code does not support pairing devices or granting remote access."
                  : "Read-only. TH2code runs locally and cannot add remote environments.";
            await content.getByText(reason, { exact: true }).waitFor();
            await checkBlockedButton(control);
            assert.equal(
              await content.locator("button:enabled, input, a[href], [role=switch]").count(),
              0,
            );
            result = "read-only";
            continue;
          }
          if (name === "diagnostics") {
            await checkDiagnostics(page, content, control);
            result = "checked";
            continue;
          }
          if (!feature && name === "providers") {
            await checkProviders(page, content);
            result = "checked";
            continue;
          }
          if (!feature && locked.has(name)) {
            if (name === "labs") await checkHostSwitch(page, panel);
            const reason =
              name === "threads" ? "Approval is required in TH2code." : "Not supported by TH2code.";
            await content.getByText(reason, { exact: true }).waitFor();
            if (name === "threads") {
              await panel
                .locator("#new-threads")
                .getByText("New threads run locally. Worktrees are unavailable in TH2code.", {
                  exact: true,
                })
                .waitFor();
              for (const id of ["default-model", "fallback-model"]) {
                const row = panel.locator(`#${id}`);
                await row.waitFor();
                assert.equal(await row.locator('[role="group"][aria-disabled="true"]').count(), 0);
              }
            }
            await control
              .and(
                content.locator(
                  `[role="group"][aria-disabled="true"][aria-description="${reason}"] [inert] :is([role="switch"],[role="combobox"])`,
                ),
              )
              .waitFor();
            if (selector === select && !(await control.innerText()).trim())
              throw Error("missing selection");
            if (
              selector === toggle &&
              !["true", "false"].includes(await control.getAttribute("aria-checked"))
            )
              throw Error("missing switch state");
            result = "read-only";
            continue;
          }
          if (name === "snap-shot" || name === "devices") {
            await control
              .and(page.locator('[aria-disabled="true"][aria-checked="false"]'))
              .waitFor();
            result = "disabled";
            continue;
          }
          if (name === "maintenance") {
            await content
              .getByText("Inspect local sessions, events, pending questions and retries.", {
                exact: true,
              })
              .waitFor();
          }
          await control.click({ trial: true });
          if (gated.has(name)) {
            await control.click();
            const dialog = page.getByRole("dialog", {
              name: name === "tools" ? "Add an MCP server" : "Add a 1Password provider",
              exact: true,
            });
            await dialog.waitFor();
            await page.keyboard.press("Escape");
            await dialog.waitFor({ state: "hidden" });
            await control.waitFor();
          } else if (selector === select) {
            await control.click();
            await page.locator('[data-slot="select-item"]:visible').first().waitFor();
            if (name === "chat" && !restart) {
              const initial = (await control.innerText()).trim();
              assert(["Show all", "Hide successful", "Hide all", "Zen"].includes(initial));
              saved.chat = initial === "Hide all" ? "Show all" : "Hide all";
              await page
                .locator('[data-slot="select-item"]:visible')
                .filter({ hasText: saved.chat })
                .click();
            } else if (name === "threads") {
              await page
                .locator('[data-slot="select-item"]:visible[aria-disabled="true"]')
                .first()
                .waitFor();
              await page
                .locator('[data-slot="select-item"]:visible:not([aria-disabled="true"])')
                .click({ trial: true });
            }
            if (name !== "chat" || restart) await page.keyboard.press("Escape");
            await page.locator('[data-slot="select-popup"]').waitFor({ state: "hidden" });
            if (name === "chat") {
              assert(saved.chat);
              await control.filter({ hasText: saved.chat }).waitFor();
            }
            if (name === "threads") {
              result = "fixed permissions";
              continue;
            }
          } else if (name === "diffs") {
            const original = await control.getAttribute("aria-checked");
            if (!["true", "false"].includes(original)) throw Error("missing switch state");
            const value = String(original === "false");
            if (restart) assert.equal(original, saved.diffs);
            else saved.diffs = value;
            await control.click();
            await control.and(page.locator(`[aria-checked="${value}"]`)).waitFor();
          } else if (name === "open-source-licenses") {
            await control.click();
            const search = panel.locator('input[type="search"]');
            await search.fill("th2code-no-such-license-12345");
            await panel.getByText("No licenses match that search.").waitFor();
            await search.clear();
          }
        }
        result = "checked";
      } catch (error) {
        const lines = error.message.split("\n");
        fail([...lines.slice(0, 4), ...lines.slice(4).slice(-4)].join(" "));
      } finally {
        await checkPrivacy();
        if (failures.size !== previous) result = "failed";
        if (result !== "failed") completed++;
        if (result === "checked") actionable++;
        console.log(`${mode}/${name} ${result} ${Date.now() - start}ms`);
      }
    }
  } finally {
    await app?.close();
    if (app) {
      const report = chromiumNetwork(readFileSync(networkLog, "utf8"), null);
      checkChromium(report, false);
      assert.equal(report.externalURLs, 0, "Unexpected external traffic in offline UI");
      console.log(
        mode,
        "Chromium network events",
        report.events,
        "external URLs",
        report.externalURLs,
      );
    }
    console.log(
      `${mode} assertions completed ${completed}/${names.length}, actionable ${actionable}`,
    );
    if (failures.size || completed !== names.length) {
      console.error([...failures].join("\n"));
      process.exitCode = 1;
    }
  }
}
async function check(feature, names) {
  try {
    const dir = realpathSync(mkdtempSync(join(tmpdir(), "th2-settings-")));
    try {
      const saved = {};
      await run(feature, names, dir, saved);
      if (!feature) await run(null, ["chat", "diffs"], dir, saved, true);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  } catch (error) {
    console.error(feature ?? "production", error.message);
    process.exitCode = 1;
  }
}

await check(null, Object.keys(pages));

if (!executablePath) {
  for (const [feature, names] of [
    [
      "tools",
      [
        "tools",
        "secrets",
        "providers",
        "threads",
        "browser",
        "devices",
        "source-control",
        "worktrees",
        "labs",
        "maintenance",
        "diagnostics",
      ],
    ],
    ["secrets", ["tools", "secrets"]],
  ]) {
    await check(feature, names);
  }
}
