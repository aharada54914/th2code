import {
  AuthSettingsWriteScope,
  ClientServerSettingsPatch,
  DEFAULT_SERVER_SETTINGS,
  encodeSparseServerSettings,
  isManagedSettingPath,
  requiredScopesForServerSettingsPatch,
  type ServerConfig,
  ServerSettings,
  type ServerSettingsPatch,
} from "@t3tools/contracts";
import {
  applyServerSettingsPatch,
  deriveLegacyProjectOverrides,
} from "@t3tools/shared/serverSettings";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";

const storageKey = "th2code.preferences.v1";
const localId = "th2-local";
export const localRuntimeMode = "approval-required";

// Only preferences consumed by the local draft and model pickers.
const fields = new Set<string>([
  "defaultModelSelection",
  "fallbackModelSelection",
  "projectSettingsOverrides",
  "favorites",
  "providerModelPreferences",
] satisfies (keyof ServerSettings)[]);
const operations = new Set([
  "migrateModelPreferences",
  "setModelFavorites",
  "setModelsHidden",
  "setProviderModelOrder",
]);
const strict = { onExcessProperty: "error" } as const;
const codec = Schema.toCodecJson(ServerSettings);

const decode = Schema.decodeUnknownSync(codec, strict);
const validatePatch = Schema.encodeSync(ClientServerSettingsPatch, strict);

export function localPreferenceKeys(id: string | null, keys: readonly string[]) {
  return id === localId && keys.length > 0 && keys.every((key) => fields.has(key));
}

export function localPreferencePatch(id: string, patch: ServerSettingsPatch) {
  return (
    id === localId &&
    Object.keys(patch).length > 0 &&
    Object.keys(patch).every((key) => fields.has(key) || operations.has(key)) &&
    Object.values(patch.projectSettingsOverrides ?? {}).every(
      (entry) =>
        entry === null || Object.keys(entry).every((key) => key === "defaultModelSelection"),
    ) &&
    requiredScopesForServerSettingsPatch(patch).every((scope) => scope === AuthSettingsWriteScope)
  );
}

export const localDefaults = {
  ...DEFAULT_SERVER_SETTINGS,
  defaultRuntimeMode: localRuntimeMode,
  defaultThreadEnvMode: "local",
} as const;

function readPreferences() {
  const raw = localStorage.getItem(storageKey);
  if (raw === null) return localDefaults;
  return parsePreferences(raw);
}

function parsePreferences(raw: string) {
  const data = JSON.parse(raw, (key, value) => {
    if (key === "__proto__" || key === "prototype" || key === "constructor")
      throw Error("Invalid key");
    return value;
  });
  if (!data || typeof data !== "object" || Array.isArray(data))
    throw Error("Invalid local preferences");

  // Older v1 records can mix valid model choices with unsupported worktree defaults.
  const kept = Object.fromEntries(Object.entries(data).filter(([key]) => fields.has(key)));
  if (kept.projectSettingsOverrides !== undefined) {
    const overrides = kept.projectSettingsOverrides;
    if (!overrides || typeof overrides !== "object" || Array.isArray(overrides))
      throw Error("Invalid project preferences");
    kept.projectSettingsOverrides = Object.fromEntries(
      Object.entries(overrides).flatMap(([id, entry]) => {
        if (!entry || typeof entry !== "object" || Array.isArray(entry))
          throw Error("Invalid project preference");
        return "defaultModelSelection" in entry
          ? [[id, { defaultModelSelection: entry.defaultModelSelection }]]
          : [];
      }),
    );
  }
  const settings = decode({
    ...kept,
    defaultRuntimeMode: localDefaults.defaultRuntimeMode,
    defaultThreadEnvMode: localDefaults.defaultThreadEnvMode,
  });
  return { ...settings, ...deriveLegacyProjectOverrides(settings) };
}

let config: ServerConfig | undefined;
let publish: (config: ServerConfig) => void;

// Wrap the session's existing publisher so host model refreshes keep the saved preferences.
export function bindLocalPreferences(setConfig: (config: ServerConfig) => void) {
  publish = setConfig;
  config = undefined;
  return (next: ServerConfig) => {
    if (next.environment.environmentId !== localId) throw Error("Unsupported environment");
    let settings: ServerSettings = localDefaults;
    try {
      settings = readPreferences();
    } catch {
      // Keep corrupt data intact. A save must reread it successfully before replacing it.
      console.warn("Cannot load local preferences");
    }
    config = { ...next, settings };
    publish(config);
  };
}

export function saveLocalPreferences(id: string, input: { patch: ServerSettingsPatch }) {
  return Effect.try({
    try: () => {
      const { patch } = input;
      if (
        !config ||
        Object.keys(input).some((key) => key !== "patch") ||
        !localPreferencePatch(id, patch) ||
        (config.managedPolicy !== undefined &&
          Object.keys(patch).some(
            (key) =>
              key === "projectSettingsOverrides" ||
              operations.has(key) ||
              isManagedSettingPath(config?.managedPolicy, key),
          ))
      )
        throw Error("Unsupported local preference");
      validatePatch(patch);
      const next = applyServerSettingsPatch(readPreferences(), patch);
      const data = Object.fromEntries(
        Object.entries(encodeSparseServerSettings(next)).filter(([key]) => fields.has(key)),
      );
      const raw = JSON.stringify(data);
      const settings = parsePreferences(raw);
      localStorage.setItem(storageKey, raw);
      config = { ...config, settings };
      publish(config);
      return settings;
    },
    catch: () => Error("Could not save local preferences"),
  });
}
