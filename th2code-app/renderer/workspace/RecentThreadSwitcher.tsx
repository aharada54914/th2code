// Adapted from T3 Code RecentThreadSwitcher and recentThreadSwitcher.logic (MIT).
import { useEffect, useEffectEvent, useRef, useState } from "react";
import { MessageSquareIcon } from "lucide-react";
import { projectName } from "./Sidebar";
import type { WorkspaceProps } from "./Workspace";

type View = { order: string[]; highlight: number; shown: boolean };
export function RecentThreadSwitcher({
  sessions,
  selectedId,
  onSelect,
}: Pick<WorkspaceProps, "sessions" | "selectedId" | "onSelect">) {
  const recent = useRef<string[]>([]);
  const [view, setView] = useState<View | null>(null);
  const current = useRef<View | null>(null);
  const timer = useRef<number | undefined>(undefined);
  useEffect(() => {
    const ids = new Set(sessions.map((s) => s.id));
    recent.current = recent.current.filter((id) => ids.has(id) && id !== selectedId);
    if (selectedId && ids.has(selectedId)) recent.current.unshift(selectedId);
  }, [selectedId, sessions]);
  function update(next: View | null) {
    current.current = next;
    setView(next);
  }
  function finish(id?: string) {
    window.clearTimeout(timer.current);
    update(null);
    if (id && id !== selectedId && sessions.some((s) => s.id === id)) onSelect(id);
  }
  const handleKey = useEffectEvent((e: KeyboardEvent) => {
    const state = current.current;
    if (!state && (e.type !== "keydown" || !e.ctrlKey || e.key !== "Tab")) return;
    if (
      e.defaultPrevented ||
      e.isComposing ||
      e.keyCode === 229 ||
      document.querySelector(
        'dialog[open],[aria-modal="true"],[role="dialog"],[role="alertdialog"],[role="menu"]',
      )
    ) {
      if (state) finish();
      return;
    }
    if (e.type === "keyup") {
      if (state && e.key === "Control") finish(state.order[state.highlight]);
      return;
    }
    if (state && (e.key === "Escape" || e.key === "Enter")) {
      e.preventDefault();
      finish(e.key === "Enter" ? state.order[state.highlight] : undefined);
      return;
    }
    if (state && !e.ctrlKey) {
      finish(state.order[state.highlight]);
      return;
    }
    if (e.altKey || e.metaKey || !e.ctrlKey || e.key !== "Tab") return;
    e.preventDefault();
    const order =
      state?.order ?? Array.from(new Set([...recent.current, ...sessions.map((s) => s.id)]));
    if (!order.length || (order.length === 1 && order[0] === selectedId)) return;
    const start = state?.highlight ?? (order[0] === selectedId ? 0 : e.shiftKey ? 1 : -1);
    update({
      order,
      highlight: (start + (e.shiftKey ? -1 : 1) + order.length) % order.length,
      shown: !!state,
    });
    if (!state)
      timer.current = window.setTimeout(() => {
        if (current.current) update({ ...current.current, shown: true });
      }, 200);
  });
  const cancel = useEffectEvent(() => finish());
  useEffect(() => {
    const key = (e: KeyboardEvent) => handleKey(e);
    const blur = () => cancel();
    window.addEventListener("keydown", key, true);
    window.addEventListener("keyup", key, true);
    window.addEventListener("blur", blur);
    return () => {
      window.clearTimeout(timer.current);
      window.removeEventListener("keydown", key, true);
      window.removeEventListener("keyup", key, true);
      window.removeEventListener("blur", blur);
    };
  }, []);
  const byId = new Map(view?.shown ? sessions.map((s) => [s.id, s] as const) : []);
  return (
    <>
      <div aria-live="polite" aria-atomic="true" className="sr-only">
        {view?.shown && byId.get(view.order[view.highlight])?.task}
      </div>
      {view?.shown && (
        <div
          className="fixed inset-0 z-[130] [-webkit-app-region:no-drag]"
          onPointerDown={(e) => {
            e.preventDefault();
            finish();
          }}
        >
          <div className="pointer-events-none fixed inset-0 flex flex-col items-center px-4 pt-[max(1rem,4vh)] pb-[max(1rem,4vh)] sm:pt-[max(min(25vh,calc(90vh-26.25rem)),10vh)] sm:pb-[10vh]">
            <div
              className="dialog-glass relative flex min-h-0 w-full min-w-0 flex-col rounded-2xl border outline-none pointer-events-auto max-h-105 max-w-xl text-foreground overflow-hidden"
              onPointerDown={(e) => {
                e.preventDefault();
                e.stopPropagation();
              }}
            >
              <div className="flex min-h-0 flex-col p-2">
                <div
                  id="recent-heading"
                  className="px-2 py-1.5 text-xs font-medium text-muted-foreground"
                >
                  最近のスレッド
                </div>
                <div
                  role="listbox"
                  aria-labelledby="recent-heading"
                  className="min-h-0 overflow-y-auto overscroll-contain"
                >
                  {view.order.map((id, index) => {
                    const s = byId.get(id);
                    if (!s) return null;
                    return (
                      <button
                        key={id}
                        type="button"
                        role="option"
                        tabIndex={-1}
                        aria-selected={index === view.highlight}
                        ref={
                          index === view.highlight
                            ? (node) => node?.scrollIntoView({ block: "nearest" })
                            : null
                        }
                        onClick={() => finish(id)}
                        className="flex w-full cursor-pointer items-center gap-2 rounded-lg px-2 py-1.5 text-left text-sm hover:bg-accent aria-selected:bg-(--contrast-command-highlight)"
                      >
                        <MessageSquareIcon className="size-4 shrink-0 text-icon-muted" />
                        <span className="min-w-0 flex-1 truncate" dir="auto">
                          {s.task}
                        </span>
                        <span className="max-w-1/3 truncate text-xs text-muted-foreground">
                          {projectName(s.project)}
                        </span>
                      </button>
                    );
                  })}
                </div>
              </div>
              <div className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1.5 border-t border-foreground/[0.07] bg-foreground/[0.025] px-[var(--command-content-inset)] py-2.5 font-medium text-sm text-muted-foreground">
                <span>Ctrl を離して開く</span>
                <span>Esc キャンセル</span>
              </div>
            </div>
          </div>
        </div>
      )}
    </>
  );
}
