export const reason = "th2code では外部認証とリモート接続 を利用できません。";
export function blocked() {
  throw new Error(reason);
}
const disabled = () => false;
const absent = () => null;
const unavailable = () => reason;
export {
  disabled as hasCloudPublicConfig,
  disabled as connectCliAuthRoutesEnabled,
  disabled as isHostedStaticApp,
  disabled as hasHostedPairingRequest,
  disabled as isManagedTunnelActive,
  disabled as relayTelemetryEnabled,
  absent as readHostedPairingRequest,
  absent as readCachedCloudLinkState,
  absent as t3ConnectMcpUrl,
  blocked as buildHostedPairingUrl,
  blocked as buildHostedChannelSelectionUrl,
  blocked as retryClerkLoad,
};
export const resolveCloudPublicConfig = () => ({
  clerkPublishableKey: null,
  relayUrl: null,
});
// A non-opaque reserved origin keeps link parsing distinct from file: and data: URLs.
export const DEFAULT_HOSTED_APP_URL = "https://th2code.invalid";
export const configuredHostedAppUrl = () => DEFAULT_HOSTED_APP_URL;
export const providerAuthReturnUrl = () => undefined;
export function setServerRelayTelemetry() {}
export async function configureClientTracing() {}

export default function LocalShell({ children }) {
  return children;
}
export {
  LocalShell as DesktopSignInStep,
  unavailable as ApproveAgentSurface,
  unavailable as ConnectCliAuthorizeSurface,
  unavailable as HostedPairingRouteSurface,
  unavailable as PairingRouteSurface,
  unavailable as PairingPendingSurface,
  unavailable as HostedEmptyState,
  unavailable as CloudEnvironmentConnectRows,
  unavailable as TunnelLimitAlert,
  unavailable as RemoveT3ConnectEnvironmentDialog,
  absent as TunnelUsageMeter,
  absent as TunnelUsageMeterSkeleton,
  absent as T3ConnectSidebarSignIn,
  absent as T3ConnectSidebarAvatar,
  absent as ConnectOnboardingDialog,
  absent as RelayClientInstallDialog,
  absent as useHostedPromptLinkLanding,
};
export const useAuth = () => ({
  isLoaded: true,
  isSignedIn: false,
  userId: null,
});
export const useClerkLoadFailed = () => true;
export const useT3ConnectAuthPrompt = () => ({ openAuthPrompt: blocked });
export const useT3ConnectAccountPage = () => ({ open: null, portals: null });
export const useT3ConnectTurnOn = () => ({ kind: "policy", reason });
export const useManagedTunnelUsage = () => ({
  used: null,
  limit: null,
  upgrade: null,
  loading: false,
});
const disconnected = Object.freeze({
  data: null,
  error: reason,
  target: null,
  isPending: false,
  refresh: () => disconnected,
});
export const useCloudLinkState = () => disconnected;
export const usePrimaryCloudLinkState = useCloudLinkState;
export const useCloudLinkController = () => ({
  isSignedIn: false,
  linkState: disconnected,
  linked: false,
  linkRevoked: false,
  managedTunnelActive: false,
  managedTunnelOutOfSync: false,
  publishAgentActivity: false,
  holdWebhooksWhileOffline: false,
  operationError: reason,
  tunnelLimit: null,
  needsRelayConfiguration: true,
  reconcileCloudState: blocked,
});
