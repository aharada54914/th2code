import * as Layer from "effect/Layer";

// The RPC observer already defaults to a no-op. No client ID, activity timer or reporting layer.
export const layerObserver = Layer.empty;
export const layer = Layer.empty;
