import { layerRemoteHttpClient } from "@t3tools/client-runtime/rpc";
import * as Layer from "effect/Layer";
import * as ManagedRuntime from "effect/ManagedRuntime";
import * as Socket from "effect/socket/Socket";
import { blocked } from "./offline.js";
import { deny, ManagedRelayClient, ManagedRelayDpopSigner } from "./relay.js";

export const runPrimaryHttp = async () => blocked();
const offline = Layer.mergeAll(
  layerRemoteHttpClient(runPrimaryHttp),
  Layer.succeed(Socket.WebSocketConstructor, blocked),
  Layer.succeed(ManagedRelayClient, { connectEnvironment: deny }),
  Layer.succeed(ManagedRelayDpopSigner, {
    thumbprint: deny(),
    createProof: deny,
  }),
);
export const runtime = ManagedRuntime.make(offline);
export const layer = Layer.effectContext(runtime.contextEffect);
