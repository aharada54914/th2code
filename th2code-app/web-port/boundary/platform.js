import { ConnectionBlockedError, Connectivity, Wakeups } from "@t3tools/client-runtime/connection";
import {
  ClientCapabilities,
  Persistence,
  PlatformConnectionSource,
} from "@t3tools/client-runtime/platform";
import { clearIssueCommentDraftsEnvironment } from "@t3tools/client-runtime/state/issues";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Stream from "effect/Stream";
import { APP_VERSION } from "~/branding";
import { clearComposerDraftsEnvironment } from "~/composerDraftStore";
import { clientPresentationMetadata } from "~/connection/clientMetadata";
import * as ConnectionStorage from "~/connection/storage";
import { browserThreadTriageOutboxStore } from "~/connection/threadTriageOutboxStore";
import { appAtomRegistry } from "~/rpc/atomRegistry";

export function currentClientMetadata() {
  return clientPresentationMetadata({
    appVersion: APP_VERSION,
    hosted: false,
    identity: navigator,
    desktopBridge: window.desktopBridge,
  });
}

const unsupported = () =>
  Effect.fail(
    new ConnectionBlockedError({
      reason: "unsupported",
      detail: "TH2code では外部環境に接続できません。",
    }),
  );

// Local session atoms are supplied by the IPC bridge. Never poll the upstream host catalog.
export const layer = Layer.mergeAll(
  ConnectionStorage.layer,
  Connectivity.layer({
    status: Effect.succeed("offline"),
    changes: Stream.never,
  }),
  Wakeups.layer({ changes: Stream.never }),
  Layer.succeed(PlatformConnectionSource.PlatformConnectionSource, {
    registrations: Stream.make([]).pipe(Stream.concat(Stream.never)),
  }),
  Layer.succeed(ClientCapabilities.CloudSession, {
    identity: Effect.succeedNone,
    clerkToken: unsupported(),
  }),
  Layer.succeed(ClientCapabilities.AnalyticsDevice, { id: Effect.succeedNone }),
  Layer.succeed(ClientCapabilities.RelayDeviceIdentity, {
    deviceId: Effect.succeedNone,
  }),
  Layer.succeed(ClientCapabilities.PrimaryEnvironmentAuth, {
    bearerToken: unsupported(),
  }),
  Layer.sync(ClientCapabilities.ClientPresentation, () => ({
    metadata: currentClientMetadata(),
  })),
  Layer.succeed(ClientCapabilities.SshEnvironmentGateway, {
    provision: unsupported,
    prepare: unsupported,
    disconnect: unsupported,
  }),
  Layer.succeed(Persistence.EnvironmentOwnedDataCleanup, {
    clear: (environmentId) =>
      Effect.sync(() => {
        clearComposerDraftsEnvironment(environmentId);
        clearIssueCommentDraftsEnvironment(appAtomRegistry, environmentId);
      }).pipe(
        Effect.andThen(
          Effect.ignore(browserThreadTriageOutboxStore.clearEnvironment(environmentId)),
        ),
      ),
  }),
);
