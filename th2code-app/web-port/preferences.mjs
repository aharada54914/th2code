import * as NodeURL from "node:url";

const { fileURLToPath } = NodeURL;

const adapter = JSON.stringify(fileURLToPath(new URL("./preferences.ts", import.meta.url)));

export function preferencesSource(path, source) {
  const file = path.replaceAll("\\", "/").split("/apps/web/src/")[1];
  function replace(before, after) {
    if (source.split(before).length !== 2)
      throw Error(`Unexpected preferences source in ${path}: ${before}`);
    source = source.replace(before, () => after);
  }
  switch (file) {
    case "state/server.ts":
      replace(
        "export const serverEnvironment = createServerEnvironmentAtoms",
        "const upstreamEnvironment = createServerEnvironmentAtoms",
      );
      replace(
        "export const environmentUpdateStatesAtom =",
        `
import { saveLocalPreferences } from ${adapter};
import * as Effect from "effect/Effect";
export const serverEnvironment = {
  ...upstreamEnvironment,
  updateSettings: {
    ...upstreamEnvironment.updateSettings,
    run(registry, { environmentId, input }) {
      const session = registry.get(environmentSession.sessionStateAtom(environmentId));
      if (session._tag !== "Success" || !session.value.authenticated)
        return Effect.fail(Error("Local session unavailable"));
      return saveLocalPreferences(environmentId, input);
    },
  },
};
export const environmentUpdateStatesAtom =`,
      );
      return source;
    case "components/settings/settingsLayout.tsx": {
      const start = source.indexOf("  const primaryEnvironment = usePrimaryEnvironment();");
      const end = source.indexOf("  const serverConfigs =", start);
      const reason = source.indexOf("  const lackingPermissionMessage =", end);
      const lock = source.indexOf("  const reason =", reason);
      if (start < 0 || end < 0 || reason < 0 || lock < 0)
        throw Error("Unexpected settings permission controls");
      source =
        source.slice(0, start) +
        `  const canWriteSettings = context
    ? context.connectedEnvironments.length > 0 &&
      context.connectedEnvironments.every((target) => localPreferenceKeys(target.environmentId, settingKeys))
    : localPreferenceKeys(primaryEnvironmentId, settingKeys);
` +
        source.slice(end, reason) +
        source.slice(lock);
      replace(
        "lackingPermissionMessage()",
        'settingKeys.includes("defaultRuntimeMode") ? gt`Approval is required in th2code.` : gt`Not supported by th2code.`',
      );
      replace(
        "const renderedStatus = status;",
        "const renderedStatus = serverScoped && settingKeys.length > 0 && !canWriteSettings ? inertReason : status;",
      );
      return `import { localPreferenceKeys } from ${adapter};\n${source}`;
    }
    case "components/settings/useScopedSettings.ts":
      replace(
        "!readEnvironmentScope(request.environmentId, scope)",
        "!localPreferencePatch(request.environmentId, request.input.patch) && !readEnvironmentScope(request.environmentId, scope)",
      );
      return `import { localPreferencePatch } from ${adapter};\n${source}`;
    case "hooks/useSettings.ts":
      replace(
        "requiredScopesForServerSettingsPatch(serverPatch).every(",
        "localPreferencePatch(environmentId, serverPatch) || requiredScopesForServerSettingsPatch(serverPatch).every(",
      );
      return `import { localPreferencePatch } from ${adapter};\n${source}`;
    case "components/settings/ProjectDefaultsSettings.tsx": {
      replace(
        "disabled={managedReason !== undefined}",
        'disabled={mode !== "approval-required" || managedReason !== undefined}',
      );
      replace(
        "Default permissions for new threads. Projects can override them.",
        "New threads require approval in th2code.",
      );
      const start = source.indexOf("  const workspaceRow = (");
      const end = source.indexOf("  const fallbackRow =", start);
      if (start < 0 || end < 0) throw Error("Unexpected workspace settings");
      return (
        source.slice(0, start) +
        `  const workspaceRow = (
    <SettingsRow
      id={searchableSetting("new-threads").id}
      title={gt\`Workspace\`}
      description={gt\`New threads run locally. Worktrees are unavailable in th2code.\`}
      control={<span>{resolveEnvModeLabel("local", m)}</span>}
    />
  );
` +
        source.slice(end)
      );
    }
    default:
      return source;
  }
}
