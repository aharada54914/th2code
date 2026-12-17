import * as DateTime from "effect/DateTime";
import { useEffect, useState } from "react";
import type { Bridge } from "../contract";

export async function readLocalDiagnostics(bridge: Pick<Bridge, "send"> | undefined) {
  if (!bridge) throw Error("Local bridge unavailable");
  const { sessions, events, asks, retries } = await bridge.send({ type: "state" });
  if (![sessions, events, asks, retries].every(Array.isArray)) throw Error("Invalid local state");
  return {
    sessions: sessions.length,
    events: events.length,
    asks: asks.length,
    retries: retries.length,
    checkedAt: DateTime.makeUnsafe(Date.now()),
  };
}

type Snapshot = Awaited<ReturnType<typeof readLocalDiagnostics>>;

export function useLocalDiagnostics(environmentId: string | null) {
  const [request, setRequest] = useState(0);
  const [result, setResult] = useState<{ request: number; data: Snapshot | null }>();
  const available = environmentId === "th2-local";
  useEffect(() => {
    if (!available) return;
    let active = true;
    const bridge = (window as Window & { th2?: Bridge }).th2;
    readLocalDiagnostics(bridge).then(
      (data) => {
        if (active) setResult({ request, data });
      },
      () => {
        if (active) setResult({ request, data: null });
      },
    );
    return () => {
      active = false;
    };
  }, [available, request]);
  return {
    available,
    data: available ? result?.data : undefined,
    isPending: available && result?.request !== request,
    refresh: () => setRequest((n) => n + 1),
  };
}
