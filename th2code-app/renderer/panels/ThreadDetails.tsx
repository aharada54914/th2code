// Adapted from T3 Code ThreadDetailsCard, ThreadDetailsPanel and ThreadRelationshipsControl (MIT).
import { Popover } from "@base-ui/react/popover";
import {
  ActivityIcon,
  BotIcon,
  CheckIcon,
  CornerLeftUpIcon,
  FolderIcon,
  FileDiffIcon,
  ChevronRightIcon,
  PinIcon,
  PinOffIcon,
  MessagesSquareIcon,
  SquareMenuIcon,
} from "lucide-react";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { parseDiff } from "./diff";
import { cn } from "~/lib/utils";
import type { Role, Session } from "../../contract";
import { Button } from "../ui/button";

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

const roleLabels: Record<Role, string> = {
  lead: "統括",
  implement: "実装",
  test: "テスト",
  review: "レビュー",
  custom: "任意",
};

const rowClass =
  "flex h-8 min-w-0 w-full items-center justify-start gap-2.5 rounded-lg border-transparent px-2.5 text-left text-[13px] font-medium text-foreground/80";
const iconClass = "size-4 shrink-0 text-muted-foreground";

function Changes({ session }: { session: Session }) {
  const [files, setFiles] = useState<ReturnType<typeof parseDiff> | null>();
  const { id, status } = session;

  // The header receives no events. Read the local snapshot on open and run transitions.
  useEffect(() => {
    let active = true;
    const bridge = window.th2;
    if (!bridge) return;
    bridge.send({ type: "state" }).then(
      ({ events }) => {
        if (!active) return;
        const diff = events.findLast((event) => event.sessionId === id && event.kind === "diff");
        setFiles(diff ? parseDiff(diff.text) : null);
      },
      () => {
        if (active) setFiles([]);
      },
    );
    return () => {
      active = false;
    };
  }, [id, status]);

  if (files === undefined || files === null) return null;
  const added = files.reduce((sum, file) => sum + file.added, 0);
  const removed = files.reduce((sum, file) => sum + file.removed, 0);
  return (
    <section data-thread-details-unit className="border-t border-border/65 px-2 pt-2 pb-2.5">
      {files.length ? (
        <details className="group/changes">
          <summary
            className={cn(
              rowClass,
              "cursor-pointer list-none hover:bg-muted [&::-webkit-details-marker]:hidden",
            )}
          >
            <FileDiffIcon aria-hidden className={iconClass} />
            <span className="flex-1">直近の変更</span>
            <span className="font-mono text-2xs text-muted-foreground">
              +{added} −{removed}
            </span>
            <ChevronRightIcon className="size-3.5 group-open/changes:rotate-90" />
          </summary>
          {files.map((file) => (
            <div key={file.path} className={cn(rowClass, "h-auto min-h-8 text-xs")}>
              <span className="min-w-0 flex-1 [overflow-wrap:anywhere]">{file.path}</span>
              <span className="font-mono text-2xs text-muted-foreground">
                +{file.added} −{file.removed}
              </span>
            </div>
          ))}
        </details>
      ) : (
        <div className={rowClass}>変更の詳細を取得できません</div>
      )}
    </section>
  );
}

export function ThreadDetails({
  session,
  selectedAgent,
  onSelectAgent,
}: {
  session: Session;
  selectedAgent: number | null;
  onSelectAgent: (agent: number | null) => void;
}) {
  const current = useRef<HTMLButtonElement>(null);

  const trigger = useRef<HTMLButtonElement>(null);
  const [wideMain, setWideMain] = useState<HTMLElement | null>(null);
  const [pinned, setPinned] = useState(false);
  const restoreFocus = useRef(false);
  const inline = pinned && wideMain !== null;

  useLayoutEffect(() => {
    const main = trigger.current?.closest("main");
    if (!main) return;
    const observer = new ResizeObserver(([entry]) => {
      setWideMain(entry.contentRect.width >= 840 ? main : null);
    });
    observer.observe(main);
    return () => observer.disconnect();
  }, []);

  function togglePin() {
    restoreFocus.current = true;
    setPinned(!inline);
  }

  useLayoutEffect(() => {
    if (restoreFocus.current) {
      trigger.current?.focus();
      restoreFocus.current = false;
    }
    if (!inline) return;
    function escape(event: KeyboardEvent) {
      if (event.key !== "Escape" || event.defaultPrevented || event.isComposing) return;
      restoreFocus.current = true;
      setPinned(false);
    }
    window.addEventListener("keydown", escape);
    return () => window.removeEventListener("keydown", escape);
  }, [inline]);

  function relationship(agent: number | null) {
    const member = agent === null ? undefined : session.members[agent];
    const Icon = agent === null ? MessagesSquareIcon : agent === 0 ? CornerLeftUpIcon : BotIcon;
    const selected = selectedAgent === agent;
    const label = member
      ? `#${agent} ${agent === 0 ? "親" : "子"}（${roleLabels[member.role]}）`
      : "すべて";
    const target = member?.target;
    const Select = inline ? "button" : Popover.Close;
    return (
      <li key={agent ?? "all"} className="group relative flex h-8 items-center rounded-lg">
        <Select
          type="button"
          ref={selected ? current : undefined}
          aria-current={selected ? "true" : undefined}
          title={
            target
              ? `${label} · ${target.provider} / ${target.connectionId} / ${target.modelId}`
              : label
          }
          onClick={() => onSelectAgent(agent)}
          className={cn(
            rowClass,
            "cursor-pointer bg-transparent shadow-none outline-none hover:bg-black/[0.035] focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring/70 dark:hover:bg-white/[0.08]",
            selected && "bg-black/[0.035] dark:bg-white/[0.08]",
          )}
        >
          <Icon aria-hidden className={iconClass} />
          <span className="min-w-0 flex-1">
            <span className="block truncate text-left text-sm font-medium leading-4 text-foreground/85">
              {label}
            </span>
          </span>
          {target && (
            <span className="max-w-1/2 shrink-0 truncate text-2xs text-muted-foreground">
              {target.modelId}
            </span>
          )}
          {selected && <CheckIcon aria-hidden className="size-3.5 shrink-0" />}
        </Select>
      </li>
    );
  }

  const project = session.project.split(/[\\/]/).filter(Boolean).at(-1) ?? session.project;
  const card = (
    <div
      data-thread-details-card
      className={cn(
        "dropdown-glass isolate contain-paint grid grid-rows-[minmax(0,1fr)] overflow-hidden rounded-2xl",
        inline ? "max-h-full" : "max-h-[min(calc(100dvh-1rem),var(--available-height,100dvh))]",
      )}
    >
      <div className="min-h-0 overflow-y-auto overscroll-contain">
        <section data-thread-details-unit aria-label="セッション" className="px-2 pt-2 pb-2.5">
          <div data-thread-details-block className="flex flex-col">
            <div className={rowClass}>
              <FolderIcon aria-hidden className={iconClass} />
              <span className="min-w-0 flex-1 truncate" title={session.project}>
                {project}
              </span>
              {wideMain && (
                <Button
                  variant="ghost-muted"
                  size="icon-xs"
                  aria-label={inline ? "固定を解除" : "スレッドの詳細を固定"}
                  title={inline ? "固定を解除" : "スレッドの詳細を固定"}
                  onClick={togglePin}
                >
                  {inline ? <PinOffIcon /> : <PinIcon />}
                </Button>
              )}
            </div>
            <div className={rowClass}>
              <ActivityIcon aria-hidden className={iconClass} />
              <span className="min-w-0 flex-1 truncate" title={session.task}>
                {session.task}
              </span>
              <span className="max-w-1/2 truncate text-xs text-muted-foreground">
                {statusLabels[session.status] ?? session.status}
              </span>
            </div>
          </div>
        </section>
        <Changes key={session.id} session={session} />
        <section
          data-thread-details-unit
          data-thread-relationships-panel
          aria-label="エージェント"
          className="border-t border-border/65 px-2 pt-2 pb-2.5"
        >
          <h3 className="mb-1 flex min-h-8 items-center px-2.5 text-2xs font-medium text-muted-foreground">
            エージェント · {session.members.length}件
          </h3>
          <ul data-lineage-subagents className="m-0 list-none p-0">
            {relationship(null)}
            {session.members.map((_, index) => relationship(index))}
          </ul>
        </section>
      </div>
    </div>
  );

  if (inline) {
    return (
      <>
        <Button
          ref={trigger}
          variant="ghost"
          size="icon-sm"
          aria-label="スレッドの詳細"
          title="固定を解除"
          aria-expanded
          className="shrink-0 bg-muted [-webkit-app-region:no-drag]"
          onClick={togglePin}
        >
          <SquareMenuIcon aria-hidden className="size-4" />
        </Button>
        {createPortal(
          <aside
            aria-label="スレッドの詳細"
            data-density="compact"
            data-thread-details-panel="inline"
            className="absolute right-3 bottom-3 top-[calc(var(--workspace-topbar-height)+0.75rem)] w-(--thread-details-panel-width) text-popover-foreground [-webkit-app-region:no-drag]"
          >
            <style>{`
              main:has(> [data-thread-details-panel="inline"]) > header + div {
                margin-right: calc(var(--thread-details-panel-width) + 1.5rem);
              }
            `}</style>
            {card}
          </aside>,
          wideMain,
        )}
      </>
    );
  }

  return (
    <Popover.Root key={session.id}>
      <Popover.Trigger
        ref={trigger}
        render={<Button variant="ghost" size="icon-sm" />}
        aria-label="スレッドの詳細"
        title="スレッドの詳細"
        className="relative shrink-0 [-webkit-app-region:no-drag]"
      >
        <SquareMenuIcon aria-hidden className="size-4" />
      </Popover.Trigger>
      <Popover.Portal>
        <Popover.Positioner
          align="end"
          side="bottom"
          sideOffset={8}
          collisionPadding={8}
          collisionAvoidance={{ side: "shift", align: "shift", fallbackAxisSide: "none" }}
          className="z-50 w-[min(var(--thread-details-panel-width,17.5rem),calc(100dvw-1rem))]"
        >
          <Popover.Popup
            role="dialog"
            aria-label="スレッドの詳細"
            initialFocus={current}
            className="relative w-full text-popover-foreground outline-none [-webkit-app-region:no-drag]"
            data-density="compact"
            data-thread-details-panel="popover"
          >
            {card}
          </Popover.Popup>
        </Popover.Positioner>
      </Popover.Portal>
    </Popover.Root>
  );
}
