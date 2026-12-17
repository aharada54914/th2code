import type { AtomCommand } from "@t3tools/client-runtime/state/runtime";
import type { EnvironmentId, ThreadId } from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import type { Bridge, Event as LocalEvent } from "../contract";

type Placement = {
  pinnedAt: number | null;
  pinOrderKey: string | null;
  snoozedAt: number | null;
  snoozedUntil: number | null;
  sequence: number;
};

const empty: Placement = {
  pinnedAt: null,
  pinOrderKey: null,
  snoozedAt: null,
  snoozedUntil: null,
  sequence: 0,
};
const key = (id: string) => "th2code.thread-placement.v1:" + id;
const timestamp = (value: unknown) =>
  typeof value === "number" && Number.isFinite(new Date(value).getTime()) ? value : null;

function load(id: string): Placement {
  const raw = localStorage.getItem(key(id));
  if (!raw) return empty;
  const value = JSON.parse(raw);
  const pinnedAt = timestamp(value.pinnedAt);
  const snoozedAt = timestamp(value.snoozedAt);
  const snoozedUntil = timestamp(value.snoozedUntil);
  if (
    value.pinnedAt !== pinnedAt ||
    value.snoozedAt !== snoozedAt ||
    value.snoozedUntil !== snoozedUntil ||
    (snoozedAt === null) !== (snoozedUntil === null) ||
    !Number.isSafeInteger(value.sequence) ||
    !(value.pinOrderKey === null || typeof value.pinOrderKey === "string")
  )
    throw Error("Invalid thread placement");
  return {
    pinnedAt,
    pinOrderKey: value.pinOrderKey,
    snoozedAt,
    snoozedUntil,
    sequence: value.sequence,
  };
}

function wake(value: Placement): Placement {
  return { ...value, snoozedAt: null, snoozedUntil: null, sequence: 0 };
}

export function readPlacement(id: string, events: LocalEvent[], approval: boolean) {
  try {
    const value = load(id);
    if (
      value.snoozedAt !== null &&
      (approval ||
        events.some(
          (event) =>
            event.seq > value.sequence &&
            ["follow", "user", "failed", "error", "waiting_approval"].includes(event.kind),
        ))
    )
      return wake(value);
    return value;
  } catch {
    return empty;
  }
}

function command<Input extends { threadId: ThreadId }>(
  label: string,
  update: (value: Placement, input: Input, sequence: number) => Placement,
): AtomCommand<{ environmentId: EnvironmentId; input: Input }, void, never> {
  return {
    label: "th2code:thread:" + label,
    run: (_, { environmentId, input }) =>
      Effect.promise(async () => {
        const bridge = (window as Window & { th2?: Bridge }).th2;
        if (!bridge || environmentId !== "th2-local") throw Error("Invalid local environment");
        const state = await bridge.send({ type: "state" });
        const id = input.threadId;
        if (!state.sessions.some((row) => row.id === id)) throw Error("Unknown local thread");
        if (label === "snooze" && state.asks.some((ask) => ask.sessionId === id))
          throw Error("Thread awaiting approval");
        const sequence = state.events.findLast((event) => event.sessionId === id)?.seq ?? 0;
        const next = update(load(id), input, sequence);
        localStorage.setItem(key(id), JSON.stringify(next));
        window.dispatchEvent(new CustomEvent("th2:state", { detail: state }));
      }),
  };
}

export const localThreadCommands = {
  pin: command<{ threadId: ThreadId; orderKey?: string }>("pin", (value, input) => ({
    ...wake(value),
    pinnedAt: value.pinnedAt ?? Date.now(),
    pinOrderKey: value.pinnedAt === null ? (input.orderKey ?? null) : value.pinOrderKey,
  })),
  unpin: command("unpin", (value) => ({
    ...value,
    pinnedAt: null,
    pinOrderKey: null,
  })),
  reorderPin: command<{ threadId: ThreadId; orderKey: string }>("reorderPin", (value, input) => {
    if (value.pinnedAt === null || !input.orderKey.trim()) throw Error("Invalid pin order");
    return { ...value, pinOrderKey: input.orderKey };
  }),
  snooze: command<{ threadId: ThreadId; snoozedUntil: string }>(
    "snooze",
    (value, input, sequence) => {
      const snoozedAt = Date.now();
      const snoozedUntil = Date.parse(input.snoozedUntil);
      if (!(snoozedUntil > snoozedAt)) throw Error("Invalid snooze time");
      return { ...value, snoozedAt, snoozedUntil, sequence };
    },
  ),
  unsnooze: command<{ threadId: ThreadId; reason?: string }>("unsnooze", wake),
};
