// Adapted from T3 Code ui/command and CommandPaletteContent (MIT).
import { Dialog } from "@base-ui/react/dialog";
import { ArchiveIcon, PinIcon, MessageSquareIcon, SearchIcon, type LucideIcon } from "lucide-react";
import { useRef, useState } from "react";
import { projectName, useSearch } from "./Sidebar";
import type { Thread } from "./threads";
import type { WorkspaceProps } from "./Workspace";

type Command = {
  label: string;
  icon: LucideIcon;
  run: () => void;
  key?: string;
  path?: string;
};
type Props = Pick<WorkspaceProps, "onSelect"> & {
  sessions: Thread[];
  commands: Command[];
  prefix: string;
  close: () => void;
};
export function CommandPalette({ sessions, onSelect, commands, prefix, close }: Props) {
  const input = useRef<HTMLInputElement>(null);
  const [query, setQuery] = useState("");
  const term = query.trim().toLowerCase();
  const items: Command[] = [
    ...commands.filter((c) => c.label.includes(term)),
    ...sessions
      .filter((s) => (s.task + " " + s.project).toLowerCase().includes(term))
      .map((s) => ({
        label: s.task,
        icon: s.archived ? ArchiveIcon : s.pinned ? PinIcon : MessageSquareIcon,
        path: s.project,
        run: () => onSelect(s.id),
      })),
  ];
  const { current, setIndex, navigate, highlighted } = useSearch(items.length);
  function execute(index: number) {
    close();
    items[index].run();
  }
  return (
    <Dialog.Root
      open
      onOpenChange={(open) => {
        if (!open) close();
      }}
    >
      <Dialog.Portal>
        <Dialog.Backdrop className="dialog-backdrop fixed inset-0 z-50" />
        <Dialog.Viewport className="pointer-events-none fixed inset-0 z-50 flex flex-col items-center px-4 [-webkit-app-region:no-drag] pt-[max(1rem,4vh)] pb-[max(1rem,4vh)] sm:pt-[max(min(25vh,calc(90vh-26.25rem)),10vh)] sm:pb-[10vh]">
          <Dialog.Popup
            aria-label="コマンドパレット"
            initialFocus={input}
            className="dialog-glass relative flex min-h-0 w-full min-w-0 flex-col rounded-2xl border outline-none pointer-events-auto max-h-105 max-w-xl text-foreground"
          >
            <div className="px-[var(--command-shell-inset)] py-1.5">
              <div className="flex h-10 items-center gap-2 px-2">
                <SearchIcon className="size-4 translate-x-0.5 text-icon-muted" />
                <input
                  ref={input}
                  role="combobox"
                  aria-label="コマンドやスレッドを検索"
                  placeholder="コマンドやスレッドを検索…"
                  aria-expanded="true"
                  aria-controls="commands"
                  aria-activedescendant={current >= 0 ? "command-" + current : undefined}
                  className="min-w-0 flex-1 bg-transparent text-sm outline-none placeholder:text-placeholder"
                  value={query}
                  onChange={(e) => {
                    setQuery(e.target.value);
                    setIndex(0);
                  }}
                  onKeyDown={(e) => navigate(e, execute, close)}
                />
              </div>
            </div>
            <div
              className="relative min-h-0 overflow-y-auto rounded-t-xl bg-transparent scroll-py-2 p-2"
              role="listbox"
              id="commands"
              aria-label="検索結果"
            >
              {items.map(({ icon: Icon, label, key, path }, i) => (
                <button
                  type="button"
                  key={i}
                  id={"command-" + i}
                  role="option"
                  tabIndex={-1}
                  aria-selected={i === current}
                  data-highlighted={i === current ? "" : undefined}
                  ref={i === current ? highlighted : null}
                  onMouseMove={() => setIndex(i)}
                  onMouseDown={(e) => e.preventDefault()}
                  onClick={() => execute(i)}
                  title={path}
                  className="flex w-full cursor-pointer items-center gap-2 rounded-lg px-2 py-1.5 text-left text-sm data-highlighted:bg-(--contrast-command-highlight) data-highlighted:text-foreground"
                >
                  <Icon className="size-4 shrink-0 text-icon-muted" />
                  <span className="min-w-0 flex-1 truncate">{label}</span>
                  {path && (
                    <span className="max-w-1/3 truncate text-xs text-muted-foreground">
                      {projectName(path)}
                    </span>
                  )}
                  {key && (
                    <kbd className="ms-auto text-xs text-muted-foreground">
                      {prefix + key.toUpperCase()}
                    </kbd>
                  )}
                </button>
              ))}
              {!items.length && (
                <p className="py-6 text-center text-sm text-muted-foreground">
                  該当する項目がありません
                </p>
              )}
            </div>
            <div className="relative flex items-center justify-between gap-2 rounded-b-[calc(var(--radius-2xl)-1px)] border-t border-foreground/[0.07] bg-foreground/[0.025] px-[var(--command-content-inset)] py-2.5 font-medium text-sm text-muted-foreground">
              <span>↑ ↓ 選択</span>
              <span>Enter 決定　Esc 閉じる</span>
            </div>
          </Dialog.Popup>
        </Dialog.Viewport>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
