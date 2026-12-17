// Adapted from T3 Code SidebarThreadRow (MIT).
import { ContextMenu } from "@base-ui/react/context-menu";
import {
  ArchiveIcon,
  ArchiveRestoreIcon,
  PinIcon,
  PinOffIcon,
  PencilIcon,
  FolderIcon,
  CircleCheckIcon,
  Orbit,
  Sun,
  Sparkles,
  Terminal,
} from "lucide-react";
import { useEffect, useState, useRef } from "react";
import { cn } from "~/lib/utils";
import { canArchive, type EditThread, type Thread } from "./threads";
export function projectName(path: string) {
  return path.split(/[\\/]/).filter(Boolean).at(-1) || path || "プロジェクトを選択";
}

const statusLabels: Record<string, string> = {
  queued: "待機中",
  running: "実行中",
  waiting_approval: "承認待ち",
  waiting_children: "子の完了待ち",
  succeeded: "完了",
  failed: "失敗",
  interrupted: "中断",
  cancelling: "停止中",
  cancelled: "停止済み",
};

// Adapted from threadActionMenu.logic, contextMenuFallback and SidebarThreadRow.
function ThreadMenu({
  session,
  edit,
  children,
}: {
  session: Thread;
  edit: EditThread;
  children: React.ReactElement;
}) {
  const [renaming, setRenaming] = useState(false);
  const { id, pinned, archived } = session;
  if (renaming)
    return (
      <ThreadRenameInput
        title={session.task}
        finish={(title) => {
          setRenaming(false);
          if (title !== undefined && title !== session.task)
            edit(id, { title: title || undefined });
        }}
      />
    );
  const item =
    "flex w-full cursor-default select-none items-center gap-2 rounded-sm px-2 py-1 text-left outline-none transition-colors sm:min-h-7 sm:text-sm min-h-8 text-base text-foreground data-highlighted:bg-accent data-highlighted:text-accent-foreground data-disabled:opacity-64 [&_svg]:size-4";
  return (
    <ContextMenu.Root>
      <ContextMenu.Trigger render={children} />
      <ContextMenu.Portal>
        <ContextMenu.Positioner className="z-[10000]" collisionPadding={4}>
          <ContextMenu.Popup
            finalFocus={false}
            aria-label="スレッドの操作"
            className="dropdown-glass min-w-32 max-w-sm overflow-hidden rounded-lg bg-clip-padding text-popover-foreground outline-none [-webkit-app-region:no-drag]"
          >
            <div className="max-h-[calc(100vh-0.5rem)] min-w-0 max-w-sm overflow-y-auto overflow-x-hidden p-1">
              <ContextMenu.Item className={item} onClick={() => edit(id, { pinned: !pinned })}>
                {pinned ? <PinOffIcon /> : <PinIcon />}
                {pinned ? "ピン留めを解除" : "ピン留め"}
              </ContextMenu.Item>
              <ContextMenu.Item className={item} onClick={() => setRenaming(true)}>
                <PencilIcon />
                名前を変更
              </ContextMenu.Item>
              <ContextMenu.Separator className="mx-2 my-1 h-px bg-border" />
              <ContextMenu.Item
                className={item}
                disabled={!canArchive(session)}
                onClick={() => edit(id, { archived: !archived })}
              >
                {archived ? <ArchiveRestoreIcon /> : <ArchiveIcon />}
                {archived ? "アーカイブから復元" : "アーカイブ"}
              </ContextMenu.Item>
            </div>
          </ContextMenu.Popup>
        </ContextMenu.Positioner>
      </ContextMenu.Portal>
    </ContextMenu.Root>
  );
}

function ThreadRenameInput({ title, finish }: { title: string; finish: (value?: string) => void }) {
  const settled = useRef(false);
  const initial = title.replace(/[\r\n]/g, "");
  function commit(input: HTMLInputElement) {
    finish(input.value === initial ? undefined : input.value.trim());
  }
  return (
    <div className="flex h-9 items-center px-2.5">
      <input
        autoFocus
        defaultValue={initial}
        dir="auto"
        aria-label="スレッドのタイトル"
        onFocus={(e) => e.currentTarget.select()}
        onKeyDown={(e) => {
          e.stopPropagation();
          if (e.nativeEvent.isComposing || e.keyCode === 229) return;
          if (e.key === "Enter" || e.key === "Escape") {
            e.preventDefault();
            settled.current = true;
            if (e.key === "Enter") commit(e.currentTarget);
            else finish();
          }
        }}
        onBlur={(e) => {
          if (!settled.current) commit(e.currentTarget);
        }}
        className="min-w-0 flex-1 rounded-sm bg-card px-1 text-sm font-medium text-card-foreground outline-none ring-1 ring-inset ring-input focus:ring-foreground"
      />
    </div>
  );
}

// Session snapshots contain no timestamps. Track when active work appears or its status changes.
export function useActivityTimes(sessions: Thread[]) {
  const previous = useRef(new Map<string, string>());
  const [times, setTimes] = useState(new Map<string, number>());
  useEffect(() => {
    const changed = sessions.filter((s) =>
      previous.current.has(s.id) ? previous.current.get(s.id) !== s.status : !canArchive(s),
    );
    previous.current = new Map(sessions.map((s) => [s.id, s.status]));
    if (changed.length) {
      const now = Date.now();
      setTimes((old) => {
        const next = new Map(old);
        for (const s of changed) next.set(s.id, now);
        return next;
      });
    }
  }, [sessions]);
  const [now, setNow] = useState(Date.now);
  const ticking = times.size > 0;
  useEffect(() => {
    if (!ticking) return;
    const timer = setInterval(() => setNow(Date.now()), 60000);
    return () => clearInterval(timer);
  }, [ticking]);
  return { times, now };
}

function RelativeTime({ at, now }: { at: number; now: number }) {
  const minutes = Math.max(0, Math.floor((now - at) / 60000));
  return (
    <time dateTime={new Date(at).toISOString()} title={new Date(at).toLocaleString("ja-JP")}>
      {minutes < 1
        ? "たった今"
        : minutes < 60
          ? minutes + "分前"
          : minutes < 1440
            ? Math.floor(minutes / 60) + "時間前"
            : Math.floor(minutes / 1440) + "日前"}
    </time>
  );
}

const providers = {
  codex: ["Codex", Terminal],
  "claude-code": ["Claude Code", Sun],
  "gemini-api": ["Gemini", Sparkles],
  antigravity: ["Antigravity", Orbit],
} as const;

export function ThreadRow({
  session,
  edit,
  active,
  compact,
  highlight,
  visible,
  select,
  activity,
  now,
}: {
  session: Thread;
  edit: EditThread;
  active: boolean;
  compact: boolean;
  highlight: React.RefObject<HTMLButtonElement | null> | null;
  visible: Thread[];
  select: (id: string) => void;
  activity?: number;
  now: number;
}) {
  const { id, task, project, status, members } = session;
  const label = statusLabels[status] ?? status;
  const settled = canArchive(session);
  const flags = (
    <>
      {session.pinned && <PinIcon aria-label="ピン留め済み" className="size-3 shrink-0" />}
      {session.archived && <ArchiveIcon aria-label="アーカイブ済み" className="size-3 shrink-0" />}
    </>
  );
  const state = (
    <span
      className={cn(
        "inline-flex shrink-0 items-center gap-1 text-xs",
        status === "failed"
          ? "text-destructive-foreground"
          : status === "waiting_approval"
            ? "text-warning-foreground"
            : !settled
              ? "text-info-foreground"
              : status === "succeeded"
                ? "text-success-foreground"
                : "text-secondary-label",
      )}
    >
      {!compact && status === "succeeded" && <CircleCheckIcon className="size-3.5" />}
      {label}
    </span>
  );
  const title = (
    <span className={cn("min-w-0 flex-1 truncate text-sm", !settled && "font-medium")} dir="auto">
      {task}
    </span>
  );
  const names = [...new Set(members.map((m) => m.target.provider))];
  const provider = names[0] && providers[names[0]];
  const Icon = provider?.[1];
  return (
    <ThreadMenu session={session} edit={edit}>
      <button
        type="button"
        role="option"
        id={"thread-" + id}
        ref={highlight}
        aria-selected={active}
        title={[task, project, ...names.map((p) => providers[p][0]), label].join(" · ")}
        onClick={() => select(id)}
        onKeyDown={(e) => {
          if (e.nativeEvent.isComposing || !["ArrowUp", "ArrowDown", "Home", "End"].includes(e.key))
            return;
          e.preventDefault();
          const index =
            e.key === "Home"
              ? 0
              : e.key === "End"
                ? visible.length - 1
                : visible.indexOf(session) + (e.key === "ArrowUp" ? -1 : 1);
          if (visible[index]) document.getElementById("thread-" + visible[index].id)?.focus();
        }}
        className={cn(
          "group/sidebar-row relative flex w-full min-w-0 shrink-0 cursor-pointer overflow-hidden rounded-md text-left outline-none select-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring",
          compact
            ? "h-9 items-center gap-2.5 px-2.5 ps-9"
            : "my-0.5 flex-col px-(--sidebar-row-content-inset) py-(--sidebar-content-inset)",
          active
            ? "bg-sidebar-row-active text-sidebar-foreground light:ring-1 light:ring-inset light:ring-sidebar-border/70"
            : "hover:bg-sidebar-row-hover hover:text-sidebar-foreground",
          !active &&
            (compact
              ? "text-sidebar-muted-foreground/75"
              : settled
                ? "text-sidebar-foreground/80"
                : "text-sidebar-foreground"),
          highlight && "ring-2 ring-inset ring-ring",
        )}
      >
        {compact ? (
          <>
            {flags}
            {title}
            {state}
          </>
        ) : (
          <>
            <span className="flex h-5 min-w-0 items-center gap-1.5 text-xs text-secondary-label">
              <FolderIcon className="size-4 shrink-0" />
              {flags}
              <span className="min-w-0 flex-1 truncate" dir="auto">
                {projectName(project)}
              </span>
              <span className="ml-auto flex shrink-0 items-center tabular-nums">
                {activity === undefined ? state : <RelativeTime now={now} at={activity} />}
              </span>
            </span>
            <span className="mt-1 flex h-5 min-w-0 items-center">{title}</span>
            <span className="mt-0.5 flex min-h-4 min-w-0 items-center gap-1.5 overflow-hidden text-xs text-secondary-label">
              <span className="min-w-0 flex-1 truncate">
                {provider?.[0]}
                {names.length > 1 && " +" + (names.length - 1)}
              </span>
              {activity !== undefined && state}
              {Icon && <Icon aria-hidden className="size-3.5 shrink-0" />}
            </span>
          </>
        )}
      </button>
    </ThreadMenu>
  );
}
