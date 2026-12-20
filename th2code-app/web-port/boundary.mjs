import * as NodePath from "node:path";

const { isAbsolute, resolve } = NodePath;

const local = resolve(import.meta.dirname, "boundary");
const web = resolve(import.meta.dirname, "../../apps/web/src");
const packages = resolve(import.meta.dirname, "../../packages");
const redirects = new Map([
  ["@clerk/react", "offline"],
  [resolve(packages, "client-runtime/src/rpc/backgroundActivity"), "activity"],
  ["@t3tools/shared/cliRelease", "release"],
  ["@t3tools/shared/connectAuth", "offline"],
  ["@t3tools/shared/providerAuthReturnUrl", "offline"],
  [resolve(packages, "shared/src/connectAuth"), "offline"],
  [resolve(packages, "shared/src/providerAuthReturnUrl"), "offline"],
  ["@t3tools/client-runtime/relay", "relay"],
  ["@t3tools/shared/relayTracing", "relay"],
  [resolve(packages, "shared/src/relayTracing"), "relay"],
  [resolve(packages, "client-runtime/src/relay/index"), "relay"],
  [resolve(packages, "client-runtime/src/relay/managedRelay"), "relay"],
  [resolve(packages, "client-runtime/src/relay/discovery"), "relay"],
]);

function redirectWeb(target, ...sources) {
  for (const source of sources) redirects.set(resolve(web, source), target);
}

redirectWeb("activity", "lib/backgroundActivityReporter");
redirectWeb("brand", "components/T3Wordmark", "components/T3AppIcon");
redirectWeb("links", "branding", "legalLinks");
redirectWeb("runtime", "lib/runtime");
redirectWeb("platform", "connection/platform");
redirectWeb("commands", "cloud/linkEnvironmentAtoms");
redirectWeb(
  "offline",
  "hostedPairing",
  "cloud/publicConfig",
  "cloud/connectCliAuth",
  "cloud/cloudLinkState",
  "cloud/t3ConnectState",
  "cloud/managedRelayState",
  "cloud/useCloudLinkController",
  "cloud/useT3ConnectTurnOn",
  "observability/clientTracing",
  "components/auth/ApproveAgentSurface",
  "components/auth/PairingRouteSurface",
  "components/HostedEmptyState",
  "components/clerk/BrowserManagedAuthShell",
  "components/clerk/ElectronManagedAuthShell",
  "components/clerk/T3ConnectSidebarSignIn",
  "components/clerk/T3ConnectAccountPages",
  "components/clerk/RemoveT3ConnectEnvironmentDialog",
  "components/clerk/clerkLoadFailure",
  "components/clerk/useT3ConnectAuthPrompt",
  "components/cloud/CloudEnvironmentConnectList",
  "components/cloud/ConnectCliAuthSurface",
  "components/cloud/ConnectOnboardingDialog",
  "components/cloud/RelayClientInstallDialog",
  "components/cloud/TunnelUsage",
  "components/onboarding/DesktopSignInStep",
  "components/promptLinks/HostedPromptLinkLanding",
);

export default {
  name: "th2code-local-boundary",
  setup(build) {
    // Reject new upstream entry points even when a package export bypasses onResolve.
    build.onLoad({ filter: /[/\\](cloud|clerk|observability|relay|shared)[/\\]/ }, ({ path }) => {
      const file = path.replaceAll("\\", "/");
      if (
        /\/apps\/web\/src\/(?:components\/)?(?:cloud|clerk|observability)\//.test(file) ||
        /\/packages\/client-runtime\/src\/relay\/(?!errorPresentation\.ts$)/.test(file) ||
        /\/packages\/shared\/src\/(?:connectAuth|codexAuthHandoff|providerAuthReturnUrl|relayTracing)\.ts$/.test(
          file,
        )
      ) {
        return {
          errors: [{ text: `Unmapped external service module ${path}` }],
        };
      }
    });
    build.onResolve(
      {
        filter: /^(?:@clerk\/|@t3tools\/|@opentelemetry\/|~\/|\.|\/|[A-Za-z]:)/,
      },
      ({ path, resolveDir }) => {
        const key = path.startsWith("~/")
          ? resolve(web, path.slice(2))
          : path.startsWith(".") || isAbsolute(path)
            ? resolve(resolveDir, path)
            : path;
        const target = redirects.get(key.replace(/\.[jt]sx?$/, ""));
        if (target) return { path: resolve(local, `${target}.js`) };
        if (/^@(clerk|opentelemetry)\//.test(path)) {
          return {
            errors: [{ text: `Unsupported desktop dependency ${path}` }],
          };
        }
      },
    );
  },
};
