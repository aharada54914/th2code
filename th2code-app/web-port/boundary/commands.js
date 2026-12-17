import { createRuntimeCommand } from "@t3tools/client-runtime/state/runtime";
import * as Effect from "effect/Effect";
import { connectionAtomRuntime } from "~/connection/runtime";
import { reason } from "./offline.js";

const deny = (label) =>
  createRuntimeCommand(connectionAtomRuntime, {
    label,
    execute: () => Effect.fail(new Error(reason)),
  });
export const checkReachability = deny("offline:check-reachability");
export const readLinkState = deny("offline:read-link-state");
