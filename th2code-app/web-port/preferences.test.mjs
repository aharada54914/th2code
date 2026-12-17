import * as NodeAssert from "node:assert/strict";
import * as NodeFS from "node:fs";
import * as NodeModule from "node:module";
import * as NodePath from "node:path";
import * as NodeTest from "node:test";
import * as NodeURL from "node:url";
import { buildSync, transformSync } from "esbuild";
import { diagnosticsSource } from "./diagnostics.mjs";
import { preferencesSource } from "./preferences.mjs";
import { settingsSource } from "./settings.mjs";

const assert = NodeAssert.default;
const { readFileSync } = NodeFS;
const { createRequire } = NodeModule;
const { dirname, resolve } = NodePath;
const test = NodeTest.default;
const { fileURLToPath } = NodeURL;

const port = dirname(fileURLToPath(import.meta.url));
const web = resolve(port, "../../apps/web");
const module = {};
const { outputFiles } = buildSync({
  stdin: {
    contents: `export * from "./preferences";
      export * from "./diagnostics";
      export { runSync } from "effect/Effect";`,
    resolveDir: port,
  },
  nodePaths: [resolve(web, "node_modules")],
  bundle: true,
  platform: "node",
  format: "cjs",
  write: false,
});
new Function("module", "require", outputFiles[0].text)(module, createRequire(import.meta.url));
const {
  bindLocalPreferences,
  saveLocalPreferences,
  localPreferenceKeys,
  readLocalDiagnostics,
  runSync,
} = module.exports;
const id = "th2-local";

test("legacy worktree defaults cannot reach new threads or survive a model save", (t) => {
  const model = { instanceId: "codex", model: "example" };
  let raw = JSON.stringify({
    defaultThreadEnvMode: "worktree",
    defaultModelSelection: model,
    projectSettingsOverrides: {
      p: { defaultThreadEnvMode: "worktree", defaultModelSelection: model },
    },
  });
  const original = Object.getOwnPropertyDescriptor(globalThis, "localStorage");
  Object.defineProperty(globalThis, "localStorage", {
    configurable: true,
    value: {
      getItem: () => raw,
      setItem: (_, value) => {
        raw = value;
      },
    },
  });
  t.after(() => {
    if (original) Object.defineProperty(globalThis, "localStorage", original);
    else delete globalThis.localStorage;
  });
  let settings;
  const load = () =>
    bindLocalPreferences((config) => {
      settings = config.settings;
    })({ environment: { environmentId: id } });
  load();
  assert.equal(settings.defaultThreadEnvMode, "local");
  assert.equal(settings.defaultRuntimeMode, "approval-required");
  assert.deepEqual(settings.projectSettingsOverrides.p, { defaultModelSelection: model });
  assert.deepEqual(settings.defaultModelSelection, model);
  const before = raw;
  for (const patch of [
    { defaultThreadEnvMode: "worktree" },
    { defaultRuntimeMode: "full-access" },
    { projectSettingsOverrides: { p: { defaultThreadEnvMode: "worktree" } } },
    { workflowsEnabled: true },
    { keepAwakeWhileAgentsWork: true },
    { defaultAutoPull: true, defaultModelSelection: null },
  ]) {
    assert.throws(() => runSync(saveLocalPreferences(id, { patch })));
    assert.equal(raw, before);
  }
  assert.equal(localPreferenceKeys(id, ["defaultAutoPull"]), false);
  assert.equal(localPreferenceKeys(id, ["defaultModelSelection"]), true);
  assert.equal(localPreferenceKeys("other", ["defaultModelSelection"]), false);
  runSync(saveLocalPreferences(id, { patch: { fallbackModelSelection: model } }));
  load();
  assert.deepEqual(settings.fallbackModelSelection, model);
  assert.equal(settings.defaultThreadEnvMode, "local");
  assert.doesNotMatch(raw, /worktree/);
});

test("local diagnostics report only counts and reject missing state", async () => {
  const bridge = {
    send: async (cmd) => {
      assert.deepEqual(cmd, { type: "state" });
      return { sessions: [{}], events: [{}, {}], asks: [], retries: [{}] };
    },
  };
  const { checkedAt, ...counts } = await readLocalDiagnostics(bridge);
  assert.ok(checkedAt);
  assert.deepEqual(counts, { sessions: 1, events: 2, asks: 0, retries: 1 });
  await assert.rejects(readLocalDiagnostics({ send: async () => ({ sessions: [] }) }));
});

test("upstream settings retain the local controls without trace RPC or worktree selection", () => {
  function panel(name) {
    const path = resolve(web, "src/components/settings", name);
    const source = diagnosticsSource(
      path,
      preferencesSource(path, settingsSource(path, readFileSync(path, "utf8"))),
    );
    transformSync(source, { loader: "tsx" });
    return source;
  }
  assert.match(panel("settingsLayout.tsx"), /Not supported by th2code/);
  assert.doesNotMatch(panel("ProjectDefaultsSettings.tsx"), /SelectItem value="worktree"/);
  const diagnostics = panel("DiagnosticsSettings.tsx");
  assert.match(diagnostics, /useLocalDiagnostics\(environmentId\)/);
  assert.doesNotMatch(
    diagnostics,
    /canReadDiagnostics|serverEnvironment\.|Refresh trace diagnostics/,
  );
  assert.match(panel("SettingsPanels.tsx"), /Inspect local sessions/);
  assert.match(panel("settingsSearch.ts"), /local sessions events/);
});
