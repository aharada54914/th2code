import { useEffect, useRef, useState } from "react";
import type { Session } from "../../contract";

export type Overrides = {
  title?: string;
  pinned?: boolean;
  archived?: boolean;
};
export type Thread = Session & { pinned: boolean; archived: boolean };
export type EditThread = (id: string, changes: Overrides) => void;
const key = "th2code.workspace.threads";

export function canArchive(session: Session) {
  return ["succeeded", "failed", "cancelled", "interrupted"].includes(session.status);
}

function readOverrides() {
  const result = new Map<string, Overrides>();
  try {
    for (const [id, value] of Object.entries<Overrides>(
      JSON.parse(localStorage.getItem(key) ?? "{}"),
    )) {
      if (!value) continue;
      result.set(id, {
        title: typeof value.title === "string" ? value.title : undefined,
        pinned: value.pinned === true,
        archived: value.archived === true,
      });
    }
  } catch {
    /* Invalid or disabled storage. */
  }
  return result;
}

export function useThreads(sessions: Session[]) {
  const [saved, setSaved] = useState(readOverrides);
  const persisted = useRef<typeof saved | null>(null);
  const [showArchived, setShowArchived] = useState(false);
  // The initial state before the first host snapshot also has an empty list.
  useEffect(() => {
    if (!sessions.length && persisted.current === null) return;
    if (!saved.size && persisted.current === saved) return;
    const next = new Map<string, Overrides>();
    let changed = false;
    for (const session of sessions) {
      const value = saved.get(session.id);
      if (!value) continue;
      const archived = value.archived && canArchive(session);
      if (!value.title && !value.pinned && !archived) continue;
      if (value.archived && !archived) {
        changed = true;
        next.set(session.id, { ...value, archived: false });
      } else next.set(session.id, value);
    }
    if (changed || next.size !== saved.size) {
      setSaved(next);
      return;
    }
    if (persisted.current === saved) return;
    try {
      if (saved.size) localStorage.setItem(key, JSON.stringify(Object.fromEntries(saved)));
      else localStorage.removeItem(key);
      persisted.current = saved;
    } catch {
      /* Keep changes in memory. */
    }
  }, [sessions, saved]);
  const edit: EditThread = (id, changes) => {
    const session = sessions.find((s) => s.id === id);
    if (!session || (changes.archived && !canArchive(session))) return;
    setSaved((prev) => {
      const value = { ...prev.get(id), ...changes };
      if (value.title === session.task) delete value.title;
      return new Map(prev).set(id, value);
    });
  };
  const threads: Thread[] = sessions.map((session) => {
    const value = saved.get(session.id);
    return {
      ...session,
      task: value?.title || session.task,
      pinned: !!value?.pinned,
      archived: !!value?.archived && canArchive(session),
    };
  });
  const visible = threads
    .filter((t) => showArchived || !t.archived)
    .sort((a, b) => Number(b.pinned) - Number(a.pinned));
  return {
    threads,
    visible,
    edit,
    showArchived,
    toggleArchived: () => setShowArchived((v) => !v),
  };
}
