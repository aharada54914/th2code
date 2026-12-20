import { fileURLToPath } from "node:url";
// Keep the upstream route tree and panels. Fail the build if upstream moves a cut point.
export function settingsSource(path, source) {
  const file = path.match(
    /\/apps\/web\/src\/(?:components\/settings\/([^/]+)|state\/(peerLinks\.ts))$/,
  );
  if (!file) return source;
  const name = file[1] ?? file[2];
  function replace(start, end = "", value = "", includeEnd = false) {
    const i = source.indexOf(start);
    const j = end ? source.indexOf(end, i + start.length) : i + start.length;
    if (i < 0 || j < 0 || source.indexOf(start, i + 1) !== -1) {
      throw new Error(`Unexpected upstream settings source in ${name}: ${start} … ${end}`);
    }
    source = source.slice(0, i) + value + source.slice(includeEnd ? j + end.length : j);
  }

  switch (name) {
    case "SettingsSidebarNav.tsx":
      replace("const T3ConnectSidebarSignIn =", "const SETTINGS_SECTION_ICONS");
      replace("<SidebarFooter className=", "</nav>");
      break;
    case "LabsSettingsPanel.tsx":
      replace("{/* Clerk is only mounted", "<WorkflowsRow");
      replace("/** Signed out of T3 Connect", "function WorkflowsRow");
      replace("        <AgentFeedbackRow />");
      replace(
        "/** Shows only when every machine in scope honors it;",
        "function AgentFeedbackRow()",
      );
      replace("function AgentFeedbackRow()", "\n}", "", true);
      break;
    case "SettingsPanels.tsx":
      replace(
        "description={\n            isEnvironmentScope\n              ? gt`Inspect processes",
        "          control={",
        "description={gt`Inspect local sessions, events, pending questions and retries.`}\n",
      );
      // Use the upstream version-only branch without the T3 updater or CLI installer.
      replace("function AboutVersionSection()", "export function useSettingsRestore");
      replace("managedTelemetryOffMessage, ");
      replace("  const telemetryOff =", "  return (");
      replace(
        "{isElectron || HOSTED_APP_CHANNEL ?",
        '<SettingsRow\n              id={setting("app-version")',
      );
      replace("</>\n        )}\n        <MobileAppSettingsRow />");
      replace(
        '<SettingsRow\n          {...setting("privacy-policy")',
        '<SettingsRow\n          {...setting("open-source-licenses")',
      );
      break;
    case "DiagnosticsSettings.tsx":
      replace("// Wait for initial tables", "const signalProcess =");
      replace("<ResourceTelemetryDiagnostics environmentId={environmentId} />");
      replace("{exportFormEnvironmentId === environmentId && <TelemetryExportSettings />}");
      break;
    case "ScheduledTasksSettings.tsx":
    case "ConnectionsSettings.tsx": {
      // Do not mount upstream queries, deep-link editors or pairing dialogs on a local session.
      const scheduled = name === "ScheduledTasksSettings.tsx";
      const component = scheduled ? "ScheduledTasksSettings" : "ConnectionsSettings";
      if (!source.includes("export function " + component + "("))
        throw Error("Unexpected settings panel: " + name);
      return `
import { useGT } from "gt-react";
import { EllipsisIcon, PlusIcon } from "lucide-react";
import { Button } from "../ui/button";
import { SettingsPageContainer, SettingsRow, SettingsSection } from "./settingsLayout";
import { useSearchableSetting } from "./settingsSearch";

export function ${component}(${scheduled ? "" : "{ view }"}) {
  const gt = useGT();
  const setting = useSearchableSetting();
  const access = ${scheduled ? "false" : 'view === "access"'};
  const scheduled = ${scheduled};
  return (
    <SettingsPageContainer>
      <SettingsSection
        {...setting(scheduled ? "scheduled-tasks" : access ? "connections-environment" : "remote-environments")}
        headerAction={
          <Button type="button" disabled size="xs" variant="ghost-muted"
            aria-label={access ? gt\`More actions for this machine\` : scheduled ? gt\`New task\` : gt\`Add environment\`}>
            {access ? <EllipsisIcon /> : <PlusIcon />}
            {scheduled ? gt\`New task\` : null}
          </Button>
        }
      >
        <SettingsRow
          title={scheduled ? gt\`Scheduling unavailable\` : gt\`This machine only\`}
          description={scheduled
            ? gt\`Read-only. TH2code cannot schedule tasks or receive webhooks.\`
            : access
              ? gt\`Read-only. TH2code does not support pairing devices or granting remote access.\`
              : gt\`Read-only. TH2code runs locally and cannot add remote environments.\`}
        />
      </SettingsSection>
    </SettingsPageContainer>
  );
}`;
    }
    case "KeybindingsSettings.tsx":
      source =
        "import {KeyEditor} from " +
        JSON.stringify(fileURLToPath(new URL("./development.tsx", import.meta.url))) +
        ";\n" +
        source;
      replace("type BooleanOperator =", "function isBareEscape(");
      replace("function useKeybindingRowEditor(", "function KeybindingSourceBadge(");
      replace("function KeybindingRowWhen(", "function KeybindingsGroups(");
      replace(
        "  const { environment: primaryEnvironment, connectedEnvironments }",
        "  const [query, setQuery]",
      );
      replace("  const [savingCommand,", "  const searchTargetId =");
      replace(
        "  const whenVariables = buildWhenVariableOptions();",
        "  const rows = filterKeybindingRows",
        "  const { allRows } = useKeybindingCatalog();\n",
      );
      replace("  const openKeybindingsFile =", "    <SettingsPageContainer>", "  return (\n");
      replace("disabled={isAddingBinding || !canWriteSettings}", "          >", "disabled\n");
      replace(
        "disabled={!keybindingsConfigPath || !canOpenKeybindingsFile}",
        "                aria-label=",
        "disabled\n",
      );
      replace(
        "      {!canWriteSettings ? (",
        "        {shownGroups === null ?",
        `
      <p className="text-xs text-muted-foreground">
        <T>Customize keyboard shortcuts on this device.</T>
      </p>
      <details className="mb-3"><summary className="cursor-pointer mb-3">キー設定を編集</summary><KeyEditor /></details>
      <div className="flex flex-col gap-8">
`,
      );
      replace(
        "<KeybindingsGroups groups={shownGroups}",
        "/>",
        "<KeybindingsGroups groups={shownGroups} ",
      );
      replace(
        "  const { groups, savingCommand, ...rowActions } = props;",
        "",
        "  const { groups } = props;",
      );
      replace(
        "        <KeybindingSettingsRow",
        "        />",
        `
        <SettingsRow
          key={row.id}
          id={anchorIds.get(row.id)}
          title={<KeybindingRowTitle row={row} />}
          description={row.when || undefined}
          control={<kbd>{row.previewLabels.join(" / ") || row.key || <T>Unassigned</T>}</kbd>}
`,
      );
      break;
    case "useAvailableSettingsSearchItems.ts":
      replace("const cloudLinkState =", "const localEnvironmentDisabled =");
      replace("const cloudPublicConfig =", "const wslSettingsRowVisible =");
      replace("hasCloudPublicConfig: cloudPublicConfig,", "", "hasCloudPublicConfig: false,");
      replace("    managedTunnelActive,", "", "    managedTunnelActive: false,");
      break;
    case "settingsSearch.ts":
      for (const id of [
        "agent-feedback",
        "guest-links",
        "update-track",
        "cli-command",
        "mobile-app",
        "privacy-policy",
        "telemetry-export",
        "t3-connect",
        "connect-device-approval",
        "hold-webhooks-while-offline",
        "publish-agent-activity",
      ]) {
        replace(`  {\n    id: "${id}",`, "\n  },", "", true);
      }
      replace(
        'msg("logs traces processes resource history failures spans cpu memory")',
        "    ],",
        'msg("local sessions events pending questions retries"),\n',
      );
      replace("agent tunnel saved t3 connect", "", "agent tunnel saved");
      replace("about check for updates download install upgrade release", "", "about version");
      break;
    case "peerLinks.ts":
      // Opening a machine picker otherwise refreshes the account even without a cloud UI.
      replace("  const refreshDiscovery =", "  const links = useEnvironmentQuery(");
      source = source
        .replaceAll(
          "  const discovery = useAtomValue(relayEnvironmentDiscovery.stateValueAtom);",
          "",
        )
        .replaceAll("connect: discovery.environments,", "connect: new Map(),");
      break;
    case "EnvironmentRow.tsx":
    case "ProviderSettingsPanel.tsx":
      replace('const T3_CONNECT_NAME = "T3 Connect";');
      replace("if (environment.relayManaged) return T3_CONNECT_NAME;");
      break;
    case "LinkMachineSelect.tsx":
      replace('const T3_CONNECT_NAME = "T3 Connect";');
      replace("machine.connectOnly ? T3_CONNECT_NAME : ");
      break;
    case "EnvironmentRoutesList.tsx":
      replace('import { pairRouteDirectly } from "~/connection/onboarding";');
      replace("const pairDirectly =", "const sensors =");
      replace("const pairRouteAndReport =", "const confirmRemove =");
      replace("pairingRouteId={pairingRouteId}", "\n              />");
      replace("  pairingRouteId,\n  onPairDirectly,");
      replace("  readonly pairingRouteId:", "}) {");
      replace("{isPairedOverConnect(route) ?", "\n          </p>");
      replace("{onPairDirectly !== null ?", "<button");
      break;
    case "EnvironmentsMapDetails.tsx":
      replace("/** Why the account's T3 Connect", "\n", "", true);
      replace("  readonly connectProblem:", "\n", "", true);
      replace("  readonly renderConnectMachine:", "\n", "", true);
      replace(", connectProblem } = props;", "", " } = props;");
      replace("  renderConnectMachine,\n");
      replace("{connectProblem ? (", "{pair ? (");
      replace('if (node.kind === "connect") {', 'if (node.kind === "target") {');
      break;
    case "EnvironmentsMap.tsx":
      replace('import { relayEnvironmentDiscovery } from "~/state/relay";');
      replace('case "relay":', 'case "loopback":');
      replace(
        "connectMachines: machines",
        "now: DateTime.makeUnsafe(nowMinute)",
        "connectMachines: [],\n    ",
      );
      replace("function connectAvailabilityText(", "function linkSummary(");
      replace('node.kind === "connect"\n              ?', "connectionStateText(");
      replace(
        'if (node.kind === "connect") {',
        "const environment = environmentById.get(node.id);",
      );
      replace("/** Asks T3 Connect", "function useFleetGraph()");
      replace("const { machines: connect, problem: connectProblem } = useConnectMachines();");
      replace(
        "return { graph, environments, connectProblem };",
        "",
        "return { graph, environments };",
      );
      replace("const { graph, environments, connectProblem }", "", "const { graph, environments }");
      replace(' | "renderConnectMachine"');
      replace("connectProblem={connectProblem}");
      replace("    connect,\n  });", "", "    connect: new Map(),\n  });");
      break;
    case "AddEnvironmentDialog.tsx":
      replace("const relayDiscoveryState = useRelayEnvironmentDiscovery();");
      replace("const relayRouteOffer =", "const renderRemoteModeBody =");
      replace("{relayRouteOffer !== null ?", "{renderRemoteFields()}");
      break;
    case "SavedEnvironmentRows.tsx":
      replace("// Discovery empties", "const retryNow =");
      replace("discoveredRelayHttpBaseUrl ?? lastRelayHttpBaseUrl", "", "undefined");
      replace(
        "environment.serverConfig ??\n      (lastDescriptor",
        ",\n  );",
        "environment.serverConfig",
      );
      replace("fromVersion={lastDescriptor?.serverVersion}");
      replace("const cloudLink = usePrimaryCloudLinkState();");
      replace("const tunnelMcpUrl =", "localEnvironmentMcpUrl({ entry });", "const mcpUrl = ");
      replace("const tunnelAvailable =", "const loopback =");
      replace('tunnelReachability?.status === "reachable"', "loopback");
      replace("function CloudLinkSwitch(", "function EmptyRemoteEnvironments(");
      replace(
        "function EmptyRemoteEnvironments(",
        "  return (",
        "export function EmptyRemoteEnvironments() {\n",
      );
      replace("{cloudEnabled", "gt`Click “Add environment” to pair another environment.`", "{");
      replace("export function CloudRemoteEnvironmentRows(", "\n}\n", "", true);
      break;
    case "SessionPermissions.tsx":
      replace(
        "AUTH_SCOPE_OPTIONS.map",
        "",
        'AUTH_SCOPE_OPTIONS.filter(({ scope }) => !scope.startsWith("relay:")).map',
      );
      break;
    case "AuthorizedClientsSettings.tsx":
      replace(", resolveHostedPairingUrl");
      replace("const hostedPairingUrl =", "const endpointPairingUrl =");
      replace("hostedPairingUrl ?? ");
      replace("  delegatableScopes,\n", "", "  delegatableScopes: grantedScopes,\n");
      replace(
        "const selectedScopes =",
        "",
        'const delegatableScopes = grantedScopes.filter(scope => !scope.startsWith("relay:"));\n  const selectedScopes =',
      );
      replace("const relayAdminSelected =", "const [isCreatingPairingLink");
      replace("{relayAdminSelected &&", "\n                      </span>");
      break;
    case "ConnectionsSettings.logic.ts":
      replace(", resolveHostedPairingUrl");
      replace(
        'if (endpoint.compatibility.hostedHttpsApp === "compatible") {',
        "return resolveDesktopPairingUrl(endpoint.httpBaseUrl, credential);",
      );
      break;
    case "pairingUrls.ts":
      replace('import { buildHostedPairingUrl } from "../../hostedPairing";');
      replace("export function resolveHostedPairingUrl(", "\n}\n", "", true);
      break;
    default:
      return source;
  }
  return source.replace(
    /^import [^\n]* from "(?:[^"]*\/(?:cloud|clerk)\/[^"]+|@clerk\/react|\.\/relay|\.\.\/legalLinks|\.\/(?:ConnectDeviceApprovalSettings|ResourceTelemetryDiagnostics|TelemetryExportSettings|MobileAppSettingsRow|UpdateTrackSwitchDialog|CliCommandSettingsRow))";\n/gm,
    "",
  );
}
