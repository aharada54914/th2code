// Run after privacySource, on the desktop bundle's in-memory copies only.
export function contractSource(path, source) {
  const file = ("/" + path.replaceAll("\\", "/")).split("/packages/")[1];
  function cut(start, end, replacement = "") {
    const i = source.indexOf(start);
    const j = source.indexOf(end, i + start.length);
    if (i < 0 || j < 0 || source.lastIndexOf(start) !== i) {
      throw Error(`Unexpected contract source in ${path}: ${start} … ${end}`);
    }
    source = source.slice(0, i) + replacement + source.slice(j);
  }

  // The wire types remain available to consumers, but no remote value can decode.
  const disabled = (type) => `Schema.declare((value: unknown): value is ${type} => false)`;

  switch (file) {
    case "contracts/src/relay.ts": {
      // Keep interleaved response schemas and named exports without constructing any endpoint.
      const endpoints = [
        ...source.matchAll(/^export const (Relay\w+Endpoint) = HttpApiEndpoint\./gm),
      ];
      if (endpoints.length !== 7) throw Error(`Unexpected relay endpoints in ${path}`);
      cut("const RelayHealthGroup =", "export const RelayAgentActivitySnapshotResponse");
      cut(
        "export const RelayAgentActivitySnapshotEndpoint =",
        "export const RelayEnvironmentLinkPreferencesRequest",
      );
      cut("const RelayServerGroup =", "export const RelayHostRequestLinkRequest");
      cut("const RelayHostEnrollmentGroup =", "export const RelayMobileTelemetrySignal");
      cut(
        "// expo-observe",
        "export type RelayApi =",
        [
          ...endpoints.map(([, name]) => `export const ${name} = undefined;`),
          'export const RelayApi = HttpApi.make("RelayApi");',
          "",
        ].join("\n"),
      );
      cut(
        "export const RelayManagedEndpointProviderKind =",
        "export type RelayManagedEndpointProviderKind",
        `export const RelayManagedEndpointProviderKind = ${disabled('"manual" | "cloudflare_tunnel" | "t3_relay"')};\n`,
      );
      cut(
        "export const RelayPublicClientId =",
        "export const RelayDpopAccessTokenRequest",
        `
export const RelayPublicClientId = ${disabled('"t3-mobile" | "t3-web"')};
export type RelayPublicClientId = typeof RelayPublicClientId.Type;
export const RelayMobileClientId = undefined;
export const RelayWebClientId = undefined;
`,
      );
      return source.replace(/^\/\*\* Verify x-t3-relay-delivery.*$/m, "");
    }
    case "contracts/src/environmentHttp.ts": {
      const sections = source.match(
        /const T3_CONNECT_TROUBLESHOOTING_SECTIONS = \[([^\]]+)\] as const;/,
      );
      if (!sections) throw Error(`Unexpected troubleshooting sections in ${path}`);
      cut(
        "/** Sections of docs/user/",
        "export const EnvironmentCloudLinkStateResult",
        `
export type T3ConnectTroubleshootingSection = (readonly [${sections[1]}])[number];
export function t3ConnectTroubleshootingUrl(section: T3ConnectTroubleshootingSection): string { return ""; }
export function connectReachabilityHelpUrl(cause: EnvironmentConnectReachabilityCause): string { return ""; }
`,
      );
      cut(
        '    HttpApiEndpoint.post("approveConnectDevice"',
        '    HttpApiEndpoint.post("revokeOtherClients"',
      );
      cut("class EnvironmentConnectHttpApi extends", "class EnvironmentPeerLinkHttpApi extends");
      return source.replace("  .add(EnvironmentConnectHttpApi)\n", "");
    }
    case "client-runtime/src/connection/catalog.ts":
      return source
        .replaceAll(
          'Schema.optionalKey(Schema.Literal("t3-connect"))',
          `Schema.optionalKey(${disabled('"t3-connect"')})`,
        )
        .replace(
          '    case "PrimaryConnectionRegistration":\n    case "RelayConnectionRegistration":',
          `    case "RelayConnectionRegistration":
      return { target: registration.target, profile: Option.none(), enabled: false };
    case "PrimaryConnectionRegistration":`,
        );

    case "client-runtime/src/connection/routes.ts":
      cut(
        "  return [entry.target,",
        "export function mergeLearnedRoutes",
        "  return false;\n}\n\n",
      );
      cut("  const { entry } = input;", "function tokenAllowsPlainHttp", "  return null;\n}\n\n");
      cut("function withNetwork(", "export function credentialConnectionId");
      cut(
        "export function isRelayLearnedRoute",
        "export function routesAfterRemoving",
        `
export function isRelayLearnedRoute(route: ConnectionRoute): boolean { return false; }
export function signsInThroughConnect(route: ConnectionRoute | undefined): boolean { return false; }
export function isPairedOverConnect(route: ConnectionRoute): boolean { return false; }
export function routesAfterSignOut(routes: ReadonlyArray<ConnectionRoute>): ReadonlyArray<ConnectionRoute> {
  return routes.filter(isLocalRoute);
}
`,
      );
      cut("    if (isRelayLearnedRoute(route))", "    return credentialConnectionId");
      return source
        .replace(' || profile.authorization === "t3-connect"', "")
        .replace(
          "export function connectionRoutes(",
          `function isLocalRoute(route: ConnectionRoute): boolean {
  const profile = Option.getOrNull(route.profile);
  const address = route.target._tag === "PrimaryConnectionTarget" ? route.target
    : route.target._tag === "BearerConnectionTarget" && profile?._tag === "BearerConnectionProfile"
      && profile.authorization === undefined && profile.pairedOver === undefined ? profile : null;
  if (!address) return false;
  if (route.target._tag === "PrimaryConnectionTarget" &&
      address.httpBaseUrl === "th2://local" && address.wsBaseUrl === "th2://local") return true;
  try {
    const http = new URL(address.httpBaseUrl);
    const ws = new URL(address.wsBaseUrl);
    return (http.protocol === "http:" || http.protocol === "https:") && isLocalLoopbackHost(http.hostname)
      && (ws.protocol === "ws:" || ws.protocol === "wss:") && isLocalLoopbackHost(ws.hostname);
  } catch {
    return false;
  }
}

export function connectionRoutes(`,
        )
        .replace(
          "...(entry.alternateRoutes ?? [])];",
          "...(entry.alternateRoutes ?? [])].filter(isLocalRoute);",
        )
        .replace(
          'return kind === "loopback" || kind === "tailnet" || kind === "vpn";',
          'return kind === "loopback";',
        )
        .replace(
          "return routesAfterSignOut(connectionRoutes(entry)).length === 0;",
          "return false;",
        );
    default:
      return source;
  }
}
