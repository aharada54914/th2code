import type { EnvironmentId, ThreadId } from "@t3tools/contracts";
import * as DateTime from "effect/DateTime";
import * as Option from "effect/Option";
import { AsyncResult, Atom } from "effect/reactivity";
import { environmentShell } from "~/state/shell";
import type { Bridge } from "../contract";

const storageKey = "th2code.archive.v1";

function loadArchive() {
  const entries = new Map<string, number>();
  const raw = localStorage.getItem(storageKey);
  if (!raw) return entries;
  for (const [id, time] of Object.entries(JSON.parse(raw))) {
    if (typeof time === "number" && Number.isFinite(new Date(time).getTime()))
      entries.set(id, time);
  }
  return entries;
}

export function readArchive() {
  try {
    return loadArchive();
  } catch {
    // Keep sessions visible if the profile is unreadable. Mutations must still fail.
    return new Map<string, number>();
  }
}

export function archiveDate(time: number | undefined) {
  return time === undefined ? null : DateTime.makeUnsafe(time);
}

export const archivedSnapshotAtom = Atom.family((environmentId: EnvironmentId) =>
  Atom.make((get) => {
    const state = get(environmentShell.stateValueAtom(environmentId));
    if (Option.isNone(state.snapshot)) return AsyncResult.initial();
    const { schemaVersion, snapshotSequence, projects, archivedThreads } = state.snapshot.value;
    return AsyncResult.success({
      schemaVersion,
      snapshotSequence,
      projects,
      threads: archivedThreads,
    });
  }),
);

export async function setArchived(
  target: { environmentId: EnvironmentId; input: { threadId: ThreadId } },
  archived: boolean,
) {
  const bridge = (window as Window & { th2?: Bridge }).th2;
  if (!bridge || target.environmentId !== "th2-local")
    throw Error("ローカル環境に接続できません。");
  const state = await bridge.send({ type: "state" });
  const id = target.input.threadId;
  const session = state.sessions.find((row) => row.id === id);
  if (!session) throw Error("セッションが見つかりません。");
  if (
    archived &&
    (!["succeeded", "failed", "cancelled", "interrupted"].includes(session.status) ||
      state.asks.some((ask) => ask.sessionId === id))
  )
    throw Error("実行中または承認待ちのセッションはアーカイブできません。");

  const entries = loadArchive();
  if (archived) entries.set(id, entries.get(id) ?? Date.now());
  else entries.delete(id);
  localStorage.setItem(storageKey, JSON.stringify(Object.fromEntries(entries)));
  window.dispatchEvent(new CustomEvent("th2:state", { detail: state }));
}
