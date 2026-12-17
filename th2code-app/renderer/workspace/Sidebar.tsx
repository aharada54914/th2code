// Adapted from T3 Code SidebarThreadHeader, SidebarProjectFolderHeader and SidebarThreadRow (MIT).
import { ThreadRow, projectName, useActivityTimes } from "./ThreadRow";
export { projectName };
import { canArchive, type EditThread, type Thread } from "./threads";
import {
  ArchiveIcon,
  ArchiveRestoreIcon,
  ListFilterIcon,
  ChevronDownIcon,
  FolderIcon,
  FolderPlusIcon,
  SearchIcon,
  SquarePenIcon,
  XIcon,
} from "lucide-react";
import { useLayoutEffect, useRef, useState } from "react";
import { cn } from "~/lib/utils";
import { Button } from "../ui/button";
import type { WorkspaceProps } from "./Workspace";

export function useSearch(count: number) {
  const [index, setIndex] = useState(0);
  const current = Math.min(index, count - 1);
  const highlighted = useRef<HTMLButtonElement>(null);
  useLayoutEffect(() => {
    highlighted.current?.scrollIntoView({ block: "nearest" });
  }, [current]);
  function navigate(e: React.KeyboardEvent, select: (index: number) => void, clear: () => void) {
    if (e.nativeEvent.isComposing || e.keyCode === 229) return;
    if (e.key === "Escape") clear();
    else if (count && e.key === "Enter") select(current);
    else if (count && (e.key === "ArrowUp" || e.key === "ArrowDown"))
      setIndex((current + (e.key === "ArrowUp" ? -1 : 1) + count) % count);
    else return;
    e.preventDefault();
    e.stopPropagation();
  }
  return { current, setIndex, highlighted, navigate };
}

type SidebarProps = Pick<
  WorkspaceProps,
  "project" | "selectedId" | "onSelect" | "onNew" | "onProject"
> & {
  prefix: string;
  sessions: Thread[];
  edit: EditThread;
  showArchived: boolean;
  toggleArchived: () => void;
};
export function Sidebar({
  sessions,
  project,
  selectedId,
  onSelect,
  onNew,
  onProject,
  prefix,
  edit,
  showArchived,
  toggleArchived,
}: SidebarProps) {
  const [query, setQuery] = useState("");
  const [folded, setFolded] = useState(new Set<string>());
  const input = useRef<HTMLInputElement>(null);
  const term = query.trim().toLowerCase();
  const [grouped, setGrouped] = useState(false);
  const [workingOpen, setWorkingOpen] = useState(true);
  const { times, now } = useActivityTimes(sessions);
  const folders = grouped && !term;
  const groups = new Map<string, Thread[]>();
  const main: Thread[] = [];
  const working: Thread[] = [];
  if (folders && project) groups.set(project, []);
  for (const session of sessions) {
    if (term && !(session.task + " " + session.project).toLowerCase().includes(term)) continue;
    if (folders) {
      const rows = groups.get(session.project);
      if (rows) rows.push(session);
      else groups.set(session.project, [session]);
    } else if (!term && !session.pinned && !canArchive(session)) working.push(session);
    else main.push(session);
  }
  const visible = folders
    ? Array.from(groups).flatMap(([path, rows]) => (folded.has(path) ? [] : rows))
    : workingOpen
      ? main.concat(working)
      : main;
  const { current, setIndex, highlighted, navigate } = useSearch(term ? visible.length : 0);
  const list = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    list.current?.querySelector('[aria-selected="true"]')?.scrollIntoView({ block: "nearest" });
  }, [selectedId, grouped]);
  function change(value: string) {
    setQuery(value);
    setIndex(0);
  }
  function select(id: string) {
    change("");
    if (sessions.some((s) => s.id === id && !canArchive(s))) setWorkingOpen(true);
    setFolded((prev) => {
      const next = new Set(prev);
      next.delete(sessions.find((s) => s.id === id)?.project ?? "");
      return next;
    });
    onSelect(id);
  }
  function row(session: Thread) {
    return (
      <ThreadRow
        key={session.id}
        session={session}
        edit={edit}
        compact={folders}
        active={selectedId === session.id}
        highlight={term && visible[current] === session ? highlighted : null}
        visible={visible}
        select={select}
        activity={times.get(session.id)}
        now={now}
      />
    );
  }
  return (
    <>
      <div className="relative z-[1] flex w-full min-w-0 flex-col p-[var(--sidebar-content-inset)]">
        <div className="isolate flex items-center gap-1">
          <div className="flex h-8 min-w-0 flex-1 items-center gap-1 rounded-md px-1 py-1.5 text-sm font-medium text-sidebar-muted-foreground hover:bg-sidebar-row-hover hover:text-sidebar-foreground focus-within:bg-sidebar-row-hover focus-within:text-sidebar-foreground focus-within:ring-1 focus-within:ring-inset focus-within:ring-ring/70">
            <SearchIcon className="size-4 shrink-0 text-(--sidebar-icon-color)" />
            <input
              ref={input}
              className="min-w-0 flex-1 outline-none"
              placeholder="検索"
              aria-label="スレッドを検索"
              role="combobox"
              aria-controls="threads"
              aria-expanded="true"
              aria-activedescendant={
                term && visible[current] ? "thread-" + visible[current].id : undefined
              }
              value={query}
              onChange={(e) => change(e.target.value)}
              onKeyDown={(e) =>
                navigate(
                  e,
                  (i) => select(visible[i].id),
                  () => {
                    change("");
                    input.current?.blur();
                  },
                )
              }
            />
            {query && (
              <Button
                variant="ghost"
                size="icon-micro"
                aria-label="検索をクリア"
                onClick={() => {
                  change("");
                  input.current?.focus();
                }}
              >
                <XIcon />
              </Button>
            )}
          </div>
          <div className="flex shrink-0 items-center">
            <Button
              variant="ghost"
              size="icon-sm"
              aria-pressed={grouped}
              aria-label="プロジェクト別に表示"
              title={grouped ? "スレッド一覧に切り替え" : "プロジェクト別に表示"}
              onClick={() => setGrouped(!grouped)}
            >
              <ListFilterIcon />
            </Button>
            <Button
              variant="ghost"
              size="icon-sm"
              aria-pressed={showArchived}
              aria-label={showArchived ? "アーカイブを隠す" : "アーカイブを表示"}
              title={showArchived ? "アーカイブを隠す" : "アーカイブを表示"}
              onClick={toggleArchived}
            >
              {showArchived ? <ArchiveRestoreIcon /> : <ArchiveIcon />}
            </Button>
            <Button
              variant="ghost"
              size="icon-sm"
              aria-label="プロジェクトを追加"
              title="プロジェクトを追加"
              onClick={onProject}
            >
              <FolderPlusIcon />
            </Button>
            <Button
              variant="ghost"
              size="icon-sm"
              aria-label="新しいスレッド"
              title={"新しいスレッド (" + prefix + "N)"}
              onClick={onNew}
            >
              <SquarePenIcon />
            </Button>
          </div>
        </div>
      </div>
      <div className="min-h-0 flex-1 overflow-y-auto">
        <div
          ref={list}
          id="threads"
          className="session-list relative flex min-h-full w-full min-w-0 flex-col gap-px overflow-x-clip p-[var(--sidebar-content-inset)] pt-0 [overflow-anchor:none]"
          role="listbox"
          aria-label="セッション"
        >
          {main.map(row)}
          {working.length > 0 && (
            <>
              <button
                type="button"
                aria-expanded={workingOpen}
                onClick={() => setWorkingOpen(!workingOpen)}
                className="mt-auto flex h-8 shrink-0 items-center gap-1 rounded-md px-(--sidebar-row-content-inset) text-xs text-secondary-label hover:bg-sidebar-row-hover focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
              >
                実行中
                <span className="ml-auto tabular-nums">{working.length}</span>
                <ChevronDownIcon className={cn("size-3.5", !workingOpen && "-rotate-90")} />
              </button>
              {workingOpen && working.map(row)}
            </>
          )}
          {Array.from(groups, ([path, rows]) => {
            const expanded = !folded.has(path);
            return (
              <div
                key={path}
                role="group"
                aria-label={path}
                className="group/project-folder relative mt-2 flex flex-col gap-px first:mt-0"
              >
                <button
                  type="button"
                  aria-expanded={expanded}
                  title={path}
                  onClick={() => {
                    const next = new Set(folded);
                    if (expanded) next.add(path);
                    else next.delete(path);
                    setFolded(next);
                  }}
                  className="flex h-8 w-full cursor-pointer items-center gap-2.5 rounded-(--control-radius) px-(--sidebar-row-content-inset) text-left outline-none hover:bg-sidebar-row-hover focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
                >
                  <FolderIcon className="size-4 shrink-0 text-(--sidebar-icon-color)" />
                  <span className="min-w-0 flex-1 truncate text-sm font-medium text-sidebar-foreground/90">
                    {projectName(path)}
                  </span>
                  <span className="text-xs tabular-nums text-sidebar-muted-foreground">
                    {rows.length}
                  </span>
                  <ChevronDownIcon
                    className={cn(
                      "size-3.5 text-sidebar-muted-foreground",
                      !expanded && "-rotate-90",
                    )}
                  />
                </button>
                {expanded && rows.map(row)}
              </div>
            );
          })}
          {!visible.length && (term || !sessions.length) && (
            <div className="px-2 py-6 text-center text-xs text-sidebar-muted-foreground">
              {term ? "一致するスレッドがありません" : "スレッドはありません"}
            </div>
          )}
        </div>
      </div>
    </>
  );
}
