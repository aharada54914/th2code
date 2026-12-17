import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Stream from "effect/Stream";
import * as SubscriptionRef from "effect/SubscriptionRef";
import { Atom } from "effect/reactivity";
import { reason } from "./offline.js";

export const managedRelaySessionAtom = Atom.make(() => null);
export const managedRelayAccountChanges = () => Stream.empty;
export const withRelayClientTracing = (effect) => effect;

export const ManagedRelayClient = Context.Service("th2code/disabled/relay");
export const ManagedRelayDpopSigner = Context.Service("th2code/disabled/signer");
export const RelayEnvironmentDiscovery = Context.Service("th2code/disabled/discovery");
export const EMPTY_RELAY_ENVIRONMENT_DISCOVERY_STATE = {
  environments: new Map(),
  listed: false,
  refreshing: false,
  offline: true,
  error: Option.none(),
};
export const deny = () => Effect.fail(new Error(reason));
export const layer = Layer.effect(
  RelayEnvironmentDiscovery,
  SubscriptionRef.make(EMPTY_RELAY_ENVIRONMENT_DISCOVERY_STATE).pipe(
    Effect.map((state) => ({ state, refresh: deny() })),
  ),
);
