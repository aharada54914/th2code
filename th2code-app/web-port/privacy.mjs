import * as NodeFS from "node:fs";
import * as NodePath from "node:path";
import { createCatalogMapper } from "./brand-catalogs.mjs";

const { readFileSync, readdirSync } = NodeFS;
const { dirname, join } = NodePath;

// GT bundles every locale, including messages from excluded screens. Match by
// English message ID so a translated command cannot survive in another locale.
function localCatalogs(path) {
  const dir = join(dirname(path), "translations");
  const read = (file) => JSON.parse(readFileSync(join(dir, file), "utf8"));
  const english = read("en.json");
  const excluded =
    /\bt3(?: connect|\.chat|\.codes|@| (?:auth|pair|update|triage|browser|command|cli)\b)|(?:install|remove) t3\b|download the desktop app|t3 code (?:on your phone|app for iphone|collects pseudonymous)|app store google play|update (?:t3 code|the (?:t3 code )?desktop app|the server to|this environment's t3 code server)|t3 code's cli|update and restart t3 code|apple silicon build|t3 code updates|t3 code will download|release notes|update track|\b(?:relay|tunnels?|t3 chat)\b/i;
  const launcher = /"c":"t3"|restart t3 with|another t3 at|add t3 to PATH|to run `t3`/i;
  const upstreamFeedback =
    /\b(?:t3 team|t3 feedback|agent feedback|use t3 desktop for automatic return|report t3 code problems they hit)\b/i;
  const ids = new Set(
    Object.entries(english)
      .filter(([, value]) => {
        const text = JSON.stringify(value);
        return (
          (excluded.test(text) || upstreamFeedback.test(text) || launcher.test(text)) &&
          !/SSH-managed tunnel|local SSH config, agent, and tunnels/i.test(text)
        );
      })
      .map(([id]) => id),
  );
  // Retire upstream Hermes setup and the server update prompt before GT keys change.
  ids.add("b1452506ac0b94fd");
  ids.add("42134b796d771b20");
  ids.add("7b70b87449bbc2ac");
  const mapCatalog = createCatalogMapper(english, ids);
  const catalogs = [];
  for (const file of readdirSync(dir)) {
    if (!file.endsWith(".json") || file === "en.json") continue;
    const locale = file.slice(0, -5);
    const messages = mapCatalog(read(file), locale);
    catalogs.push(JSON.stringify(locale) + ": () => (" + JSON.stringify(messages) + ")");
  }
  return "{" + catalogs.join(",") + "}";
}

// Desktop sessions use local IPC. Keep the Effect service contracts for upstream consumers.
const blockedConnection = `
const unavailable = () => Effect.fail(new ConnectionBlockedError({
  reason: "unsupported", detail: "Remote connections are unavailable.",
}));
`;

export function privacySource(path, source) {
  const file = path
    .replaceAll("\\", "/")
    .match(/\/(apps\/web|packages\/(?:shared|contracts|client-runtime))\/src\/(.+)$/);
  if (!file) return source;
  // Contract declarations retain upstream JSDoc in development bundles.
  if (source.includes("T3 Connect"))
    source = source.replace(
      /^ *\/\/[^\n]*T3 Connect[^\n]*\n|^ *\/\*\*(?=(?:(?!\*\/)[^])*?T3 Connect)[^]*?\*\/[ \t]*\n/gim,
      "",
    );
  function cut(start, end, replacement = "") {
    const i = source.indexOf(start);
    const j = end === null ? source.length : source.indexOf(end, i + start.length);
    if (i < 0 || j < 0 || source.indexOf(start, i + 1) >= 0) {
      throw Error(`Unexpected privacy source in ${path}: ${start} … ${end}`);
    }
    source = source.slice(0, i) + replacement + source.slice(j);
  }

  switch (file[1] + "/" + file[2]) {
    case "apps/web/components/settings/CodexSetupSection.tsx":
      // Only the upstream desktop app can receive this custom-scheme redirect.
      // Leave provider sign-in and manual callback handling intact.
      cut("import { codexAuthHandoffUrl }", "import { ChevronRightIcon, ExternalLinkIcon }");
      cut("  const handoffUrl =", "  const waitingControl =");
      cut("        {handoffUrl ? (", "      </div>\n    ) : null;\n  const callbackHelpContent");
      break;
    case "apps/web/i18n/initializeI18n.ts":
      cut(
        "async function loadTranslations",
        "initializeGT({",
        `const catalogs = ${localCatalogs(path)};\nasync function loadTranslations(locale) { return catalogs[locale]?.() ?? {}; }\n`,
      );
      break;
    case "packages/client-runtime/authorization/remote.ts":
      source = source.replace('import { hashTelemetryId } from "@t3tools/shared/telemetryId";', "");
      cut(
        "const clientMetadataTokenExchangeFields =",
        "export const issueWebSocketTicketWithFallback",
      );
      cut("export const issueRemoteWebSocketTicket =", null);
      break;
    case "packages/client-runtime/connection/driver.ts":
      cut(
        "const connectOverRoutes =",
        null,
        `
import { ConnectionBlockedError } from "./model.ts";
${blockedConnection}
export const make = Effect.succeed(ConnectionDriver.of({
  connect: unavailable, preflight: () => Effect.succeed("refused"),
  checkHost: () => Effect.succeed("unchecked"),
}));
export const layer = Layer.effect(ConnectionDriver, make);`,
      );
      break;
    case "packages/client-runtime/connection/supervisor.ts":
      cut("  const annotateAttemptOutcome =", "  const traceEstablishment =");
      cut("    if (usesRelay) {", "    return effect.pipe(");
      break;
    case "packages/client-runtime/connection/resolver.ts":
      cut(
        "const isBearerProfile =",
        null,
        blockedConnection +
          `
export const make = Effect.succeed(ConnectionResolver.of({
  prepare: unavailable, prepareForUpdate: unavailable,
}));
export const layer = Layer.effect(ConnectionResolver, make);`,
      );
      break;
    case "packages/client-runtime/authorization/service.ts":
      cut(
        "const CACHED_ENDPOINT_SOCKET_TIMEOUT_MS",
        null,
        blockedConnection +
          `
export const layerWithOptions = () => Layer.succeed(RemoteEnvironmentAuthorization, {
  authorizeBearer: unavailable, authorizeDpop: unavailable, authorizeDirectDpop: unavailable,
  authorizeDirectDpopHttp: unavailable, authorizeDpopHttp: unavailable,
  rememberCheckedDescriptor: () => Effect.void, renewDpopBeforeExpiry: unavailable,
});`,
      );
      break;
    case "packages/client-runtime/connection/layer.ts":
      cut("const watchDiscoveredCompatibility =", "export type ConnectionLayerOptions");
      cut(
        "      yield* watchDiscoveredCompatibility()",
        "    }).pipe(Effect.withSpan",
        `
      yield* registry.start;
      yield* platformSource.registrations.pipe(
        Stream.runForEach((registrations) => registry.reconcilePlatform(registrations)),
        Effect.forkScoped,
      );
`,
      );
      break;
    case "apps/web/state/server.ts":
      cut("export const updateOutdatedServer =", "\n");
      break;
    case "packages/client-runtime/connection/outdatedHostUpdate.ts":
      cut("const OUTDATED_HOST_RESTART_TIMEOUT", "export class OutdatedHostUpdateError");
      cut("export type OutdatedHostUpdateStage", null);
      break;
    case "packages/client-runtime/state/server.ts":
      cut("export function resolveServerUpdateProgressResult", "const cachedConfigSnapshotEvent");
      cut(
        "export class ServerUpdateResumeTimeoutError",
        "function serverUpdateStateForServerVersion",
      );
      cut("  const updateServer = createRuntimeCommand", "  const settingsValueAtom =");
      cut("    updateServer,\n    stageServerUpdate:", "    upsertKeybinding:");
      break;
    case "apps/web/state/desktopUpdate.ts":
      return "export const useDesktopUpdateState = () => null;";
    case "apps/web/components/chat/useAutoBalanceUpdateBanner.tsx":
      return "export const useAutoBalanceUpdateBanner = () => null;";
    case "apps/web/components/settings/ProviderSettingsPanel.tsx":
    case "apps/web/components/settings/scopedSettings.ts":
      return source.replace(" Update T3 Code on it.", "");
    case "apps/web/components/settings/RenameEnvironmentDialog.tsx":
      return source.replace(
        "Update T3 Code on this environment to rename it.",
        "Renaming is unavailable here.",
      );
    case "apps/web/components/settings/SnapShotSettings.logic.ts":
      return source.replace(
        "Update the desktop app to use snapshots.",
        "Snapshots are unavailable here.",
      );
    case "apps/web/components/settings/SecretsSettings.tsx":
      return source.replace(
        "Update T3 Code on <Var>{environment.label}</Var> to manage its secret providers.",
        "Secret providers are unavailable on <Var>{environment.label}</Var>.",
      );
    case "apps/web/components/ChatView.tsx":
    case "apps/web/components/issue/IssuesPage.tsx":
    case "apps/web/components/chat/RightPanelSurfaceContent.tsx":
      return source.replaceAll(
        "Update this environment's T3 Code server to ",
        "This environment cannot ",
      );
    case "apps/web/components/promptLinks/NewThreadLinkView.tsx":
      return source.replace("Update T3 Code on it, or clone", "Clone");
    case "apps/web/hooks/useThreadActions.ts":
    case "apps/web/components/chat/McpAppFrame.tsx":
      return source.replace(/ Update the server to [^.]+\./g, "");
    case "packages/client-runtime/connection/compatibility.ts":
      return source.replace(
        "This client requires a newer server. Update T3 Code on ${{ host: descriptor.label }} to connect.",
        "This client is incompatible with ${{ host: descriptor.label }}.",
      );
    case "packages/client-runtime/connection/onboarding.ts":
      cut(
        "const resolvePairingTarget =",
        null,
        blockedConnection +
          `
export const supportsDirectPairing = () => false;
export const prepareBearerConnectionUpdate = unavailable;
export const make = Effect.succeed(ConnectionOnboarding.of({
  registerPairing: unavailable, registerSsh: unavailable, pairDirectly: unavailable,
  updateBearer: unavailable, reaches: () => Effect.succeed(false),
}));
export const layer = Layer.effect(ConnectionOnboarding, make);`,
      );
      break;
    case "packages/client-runtime/connection/diagnosis.ts":
      cut(
        "const NOT_ANSWERING:",
        "const HOP_MARK =",
        `
export function presentConnectionDiagnosis(input, resolve = mSource) {
  const failure = input.state.lastFailure;
  if (!failure) return null;
  return {
    headline: failure.detail || resolve(msg("Connection failed")),
    hops: [], steps: [], moreInfoUrl: null,
    facts: [[resolve(msg("Error")), failure.reason]],
  };
}
`,
      );
      break;
    case "packages/client-runtime/relay/errorPresentation.ts":
      cut(
        "export function relayProtectedErrorText",
        null,
        `
export const relayProtectedErrorText = () => [msg("Remote connections are unavailable.")];
export const relayRequestFailureText = () => null;
export const relayRequestFailureDetail = () => null;
export const relayOfflineReasonMessage = () => null;`,
      );
      break;
    case "packages/client-runtime/errors/network.ts":
      cut(
        "export const NETWORK_BLOCKING_HINT",
        "export const UNRESPONSIVE_HOST_HINT",
        'export const NETWORK_BLOCKING_HINT = msg("Check your network connection.");\n',
      );
      break;
    case "packages/client-runtime/connection/routes.ts":
      cut("const T3_CONNECT_NAME =", "export function connectionRouteLabelText");
      return source.replace("return T3_CONNECT_NAME;", 'return resolve(msg("Unavailable"));');
    case "packages/client-runtime/contractLabels.ts":
      cut('    case "connect":', '    case "webhookTasks":');
      return source.replace(
        '    case "remoteClients":',
        '    case "connect":\n    case "remoteClients":',
      );
    case "packages/client-runtime/webhookAddress.ts":
      cut("  if (endpoint.url !== null)", "  if (httpBaseUrl === null)");
      return source
        .replace('resolve(msg("Link this environment to T3 Connect for a public URL."))', "null")
        .replaceAll(" Link T3 Connect for a public URL.", "");
    case "packages/shared/authScopeOptions.ts":
      cut("  {\n    scope: AuthRelayReadScope,", "];");
      break;
    case "packages/contracts/guestShare.ts":
      return source.replace(
        "Guest links need a running T3 Connect tunnel.",
        "Guest links are unavailable.",
      );
    case "packages/contracts/managedPolicy.ts":
      return source.replace('connect: "T3 Connect"', 'connect: "remote access"');
    case "packages/contracts/relay.ts":
      cut("export class RelayClientPrincipal", "export const RelayClientEnvironmentRecord");
      break;
    case "packages/contracts/orchestratorMcp.ts":
      return source.replace(
        " Creation may omit it without T3 Connect remote access or run permission.",
        "",
      );
    case "packages/contracts/environment.ts":
      return source.replace("as the install script and `t3 update` leave", "from the launcher");
    case "packages/contracts/peerLink.ts":
      return source.replace(
        "(`t3 pair` there, or its Connections settings)",
        "from Connections settings",
      );
    case "packages/client-runtime/preview/serverBrowserStream.ts":
      cut("const decodeHostSetup =", "export const previewStreamHostSetupMessage");
      source = source
        .replace("hostSetup = decodeHostSetup(event.data);", "return;")
        .replace(
          "events.onHostSetup?.(hostSetup ?? decodeHostSetup(event.reason));",
          'events.onUnavailable?.("Browser setup is unavailable.");',
        );
      break;
    case "packages/client-runtime/threadRowPreviewThreads.ts":
      source = source
        .replaceAll("https://github.com/pingdotgg/t3code/", "#")
        .replaceAll('"pingdotgg/t3code"', '"local/preview"');
      break;
    case "packages/shared/cliRelease.ts":
      cut("const CLI_RELEASE_REPOSITORY", "export type CliReleaseChannel");
      cut("export function desktopDownloadPage", "export function acceptsTrackSwitchRelease");
      cut("/** Page until the channel matches", "export function npmReleaseDatabaseMigration");
      break;
    case "packages/shared/projectScripts.ts":
      cut("  const env: Record<string, string> =", "  if (input.extraEnv)", "  const env = {};\n");
      break;
    case "packages/contracts/resourceTelemetry.ts":
      source = source.replace(
        /^  T3CODE_(?:TELEMETRY_ENABLED|FEATURE_FLAGS|RELEASE_BASE_URL): .*\n/gm,
        "",
      );
      break;
    case "packages/contracts/environmentHttp.ts":
      cut(
        "export function t3ConnectTroubleshootingUrl",
        "const REACHABILITY_SECTION",
        'export function t3ConnectTroubleshootingUrl() { return ""; }\n',
      );
      break;
    case "packages/contracts/t3ProjectFile.ts":
      source = source
        .replace("https://t3.codes/schema/t3.json", "urn:th2code:project")
        .replace(" See https://t3.codes for documentation.", "");
      break;
    case "apps/web/components/settings/MultipleAccountsNote.tsx":
      cut("const MULTIPLE_ACCOUNTS_FAQ_URL", "const PROVIDER_NAMES");
      cut("            <a\n              href={MULTIPLE_ACCOUNTS_FAQ_URL}", "          </T>");
      break;
    case "apps/web/components/workflows/WorkflowInbox.tsx":
      cut("const WORKFLOWS_GUIDE_URL", "\n");
      cut("              <a\n                href={WORKFLOWS_GUIDE_URL}", "            </T>");
      break;
    case "apps/web/components/settings/LinkedEnvironmentsSettings.tsx":
      source = source.replace(
        "From Sharing & access there, or t3 pair",
        "From Sharing & access there",
      );
      break;
    case "apps/web/components/settings/AddEnvironmentDialog.tsx":
      cut(" or with \\`t3 auth pairing create", ", and enter it here.");
      break;
    case "apps/web/components/onboarding/WelcomePage.tsx":
      cut("  // The same access Settings", "  const [storedSelection");
      cut("function TelemetryNotice(", "function WelcomeSection(");
      cut("function PhoneSection(", "function TerminalAction(");
      cut("/** The desktop app links", null);
      source = source
        .replace(
          "{projectsOpen && showPhone ? <PhoneSection environmentId={environmentId} /> : null}",
          "",
        )
        .replace("<TelemetryNotice environmentId={environmentId} />", "")
        .replace("{isPrimary ? <CliPathSetup /> : null}", "");
      break;
    case "apps/web/components/auth/ConnectAgentSurface.tsx":
      cut("Get one from Use T3 Code", "</T>", "Get one from Settings → Sharing & access.");
      break;
    case "apps/web/components/settings/AuthorizedClientsSettings.tsx":
      cut(
        '      <Button\n        size="xs-multiline"\n        className="max-w-full"\n        variant="outline"\n        onClick={() => openUseInAnotherApp',
        "      <Button",
      );
      break;
    case "apps/web/components/CommandPalette.tsx":
      cut(
        '  actionItems.push({\n    kind: "action",\n    value: "action:use-in-another-app"',
        "  if (workflowsReachable)",
      );
      source = source.replace("Update the server to enable it.", "Unavailable on this server.");
      cut("  const startTriage =", "\n");
      cut("  const supportsTriage =", "  const currentProject =");
      source = source.replace(
        /  if \(triageEnvironmentId !== null && canTriage\) \{[^]*?\n  \}/,
        "",
      );
      break;
    case "apps/web/components/chat/TriageDraftHero.tsx":
      return "export function TriageDraftHero() { return null; }";
    case "apps/web/components/mcp/UseInAnotherAppDialog.tsx":
      return "export function UseInAnotherAppDialog() { return null; }";
    case "apps/web/components/sidebar/SidebarChrome.tsx":
      source = source
        .replace("<SidebarUpdatePill />", "")
        .replace("<SidebarUpdateArchitectureWarning />", "");
      break;
    case "apps/web/components/ServerUpdateAction.tsx":
      return `
        export const canUpdateServer = () => false;
        export const serverUpdateStageLabel = () => "";
        export const ServerUpdateAction = () => null;
        export const ServerUpdatesAction = ServerUpdateAction;
        export const ServerUpdateProgress = ServerUpdateAction;
        export const OutdatedServerUpdateAction = ServerUpdateAction;
      `;
    case "apps/web/versionSkew.ts":
      cut(
        "export function manualServerUpdateCommand",
        "export function buildVersionMismatchDismissalKey",
      );
      break;
    case "apps/web/components/desktopUpdate.logic.ts":
      return "export const getDesktopUpdateDownloadedVersion = () => null; export const resolveDesktopUpdateButtonAction = () => 'none';";
  }
  return source;
}
