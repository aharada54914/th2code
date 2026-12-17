import type { Bridge, Connection } from "../contract";

const connections = [
  "codex",
  "claude-code",
  "antigravity",
  "gemini-api",
  "gemini-secondary",
] as const satisfies readonly Connection[];

function localBridge() {
  const bridge = (window as Window & { th2?: Bridge }).th2;
  if (!bridge) throw Error("デスクトップブリッジに接続できません。");
  return bridge;
}

export async function refreshLocalProviders() {
  const detail = await localBridge().send({ type: "state" });
  window.dispatchEvent(new CustomEvent("th2:state", { detail }));
}

export async function runLocalProviderAction(type: "probe" | "disconnect", instanceId: string) {
  const connectionId = connections.find((id) => id === instanceId);
  if (!connectionId) throw Error("不明な接続です。");
  const detail = await localBridge().send({
    type,
    provider: connectionId === "gemini-secondary" ? "gemini-api" : connectionId,
    connectionId,
  });
  window.dispatchEvent(new CustomEvent("th2:state", { detail }));
}
