import * as NodeURL from "node:url";

const { fileURLToPath } = NodeURL;

const adapter = fileURLToPath(new URL("./models.ts", import.meta.url));

export function modelSource(path, source) {
  const file = path.split("/apps/web/src/")[1];
  function replace(start, end, value = "") {
    const i = source.indexOf(start);
    const j = end ? source.indexOf(end, i + start.length) : i + start.length;
    if (i < 0 || j < 0 || source.indexOf(start, i + 1) !== -1) {
      throw Error(`Unexpected upstream model source in ${file}: ${start}`);
    }
    source = source.slice(0, i) + value + source.slice(j);
  }

  switch (file) {
    case "components/settings/ProviderSettingsPanel.tsx":
      source = `import { refreshLocalProviders } from ${JSON.stringify(adapter)};\n` + source;
      replace("  readOnly = false,", null, "  readOnly: environmentReadOnly = false,");
      replace(
        "  // A policy that allows no provider",
        "  const canRefreshProviders =",
        `  const canWriteSettings = useEnvironmentScope(environmentId, AuthSettingsWriteScope);
  const canManageProviders = useEnvironmentScope(environmentId, AuthProvidersManageScope);
  const readOnly = environmentReadOnly || !canManageProviders || !canWriteSettings;
  const canAddProvider =
    !readOnly && managedPolicy?.limits?.providers?.allowedDrivers?.length !== 0;
`,
      );
      replace("const refreshServerProviders =", "const updateProvider =");
      replace("const visibleProviderSettings =", "const resolvedBackgroundActivity =");
      replace(
        "const result = await refreshServerProviders(",
        "const serverCheckedAt =",
        `try {
        await refreshLocalProviders();
        `,
      );
      replace(
        '} else if (!isAtomCommandInterrupted(result)) {\n        console.warn("Failed to refresh providers"',
        "    })();",
        `} catch {
        toastManager.add({ type: "error", title: gt\`Failed to refresh providers\` });
      } finally {
        refreshingRef.current = false;
        setIsRefreshingProviders(false);
      }
`,
      );
      replace(
        "const instancesByDriver =",
        "const targetInstanceMissing =",
        `const rows: InstanceRow[] = serverProviders.map(
    ({ instanceId, driver, displayName, enabled }) => ({
      instanceId, driver, isDefault: instanceId === defaultInstanceIdForDriver(driver),
      explicitInstance: { driver, displayName, enabled },
    }),
  );

  `,
      );
      break;
    case "components/settings/ProviderInstanceCard.tsx":
      source =
        `import { runLocalProviderAction } from ${JSON.stringify(adapter)};
import { requestConfirmDialog } from "~/confirmDialog";
import { AuthOrchestrationOperateScope } from "@t3tools/contracts";
import { useEnvironmentScope } from "../../state/session";
` + source;
      replace(
        "  const summary = enabled",
        "const authEmail =",
        `  const canOperate = useEnvironmentScope(environmentId ?? null, AuthOrchestrationOperateScope);
  const [pending, setPending] = useState<"probe" | "disconnect" | null>(null);
  async function runAction(type: "probe" | "disconnect") {
    if (!canOperate || pending || !liveProvider) return;
    setPending(type);
    try {
      if (type === "disconnect" && !(await requestConfirmDialog(
        instanceId + " を切断しますか？ この接続を使う実行中のセッションも停止します。",
        { initialFocus: "cancel" },
      ))) return;
      await runLocalProviderAction(type, instanceId);
    } catch {
      toastManager.add({ type: "error", title: instanceId + (type === "probe" ? " の接続確認に失敗しました。" : " の切断に失敗しました。") });
    } finally {
      setPending(null);
    }
  }
  const summary = liveProvider?.message
    ? { headline: liveProvider.message, detail: null }
    : getProviderSummary(effectiveProvider, m);
  `,
      );
      replace(
        "icon={titleIconNode}",
        null,
        'icon={<span aria-hidden="true" className="inline-flex shrink-0">{titleIconNode}</span>}',
      );
      replace(
        "        <SettingsRow title={gt`Status`} status={statusContent} />",
        null,
        `        <SettingsRow title={gt\`Status\`} status={statusContent}
          control={liveProvider && canOperate ? (
            <div className="flex flex-wrap gap-2">
              <Button type="button" size="sm" variant="outline" disabled={pending !== null}
                onClick={() => void runAction("probe")}>
                {pending === "probe" ? "確認中…" : "接続確認"}
              </Button>
              <Button type="button" size="sm" variant="outline" disabled={pending !== null}
                onClick={() => void runAction("disconnect")}>
                {pending === "disconnect" ? "切断中…" : "切断"}
              </Button>
            </div>
          ) : undefined}
        />`,
      );
      // The host can supply a catalog even without a T3 driver settings form.
      replace(
        "    <SettingsRow\n      title={gt`Driver`}",
        "  );\n\n  return (",
        "    <SettingsRow title={gt`Driver`} description={instance.driver} />\n",
      );
      replace(
        "{driverOption !== undefined ? (\n        <SettingsSection",
        null,
        "{liveProvider !== undefined ? (\n        <SettingsSection",
      );
      replace(
        '<p className="mb-3 text-xs text-muted-foreground">\n              <T>\n                Model preferences',
        "<ProviderModelsSection",
      );
      break;
    case "providerInstances.ts":
      replace(
        "entry.models[0]?.slug ??\n    DEFAULT_MODEL_BY_PROVIDER[entry.driverKind]",
        null,
        "entry.models[0]?.slug",
      );
      // Default driver settings cannot enable an unprobed or non-runnable connection.
      replace(
        "const enabled = resolveProjectProviderInstanceEnabled(",
        "  });\n}",
        "return applyProviderInstanceBranding(entry, settings);\n",
      );
      break;
    case "modelSelection.ts":
      replace(
        "const options: AppModelOption[] = entry.models",
        "export function resolveAppModelSelection(",
        `return entry.enabled ? entry.models.map((model) => toAppModelOption(model, entry.driverKind)) : [];
}

`,
      );
      break;
    case "components/chat/ProviderModelPicker.tsx":
      replace("const registry = useContext(RegistryContext);", "const gt = useGT();");
      break;
    case "components/chat/useProviderWorkspaceSnapshotRefresh.ts":
      replace(
        "const providerWorkspaceSnapshotRefresh =",
        "export function useProviderWorkspaceSnapshotRefresh(",
      );
      replace(
        "  const { environmentId, gitCwd, instanceId } = input;",
        "\n}",
        "  return { refresh: () => {}, scanning: false };",
      );
      break;
  }
  return source;
}
