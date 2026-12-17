import { useEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import {
  Check,
  Copy,
  FileCode2,
  FolderTree,
  PanelBottomIcon,
  PanelRightIcon,
  TerminalSquare,
  TextWrap,
  X,
} from "lucide-react";
import type { Event } from "../../contract.ts";
import { Button } from "../ui/button";
import { cn } from "~/lib/utils";
import { parseDiff } from "./diff";

type Props = { events: Event[]; sessionId: string; children: React.ReactNode };

export function ReviewPanels({ events, sessionId, children }: Props) {
  const [tools, setTools] = useState<HTMLElement | null>(null);
  const [diff, setDiff] = useState(false);
  const [terminal, setTerminal] = useState(false);
  useEffect(() => {
    setTools(document.getElementById("thread-tools"));
  }, [sessionId]);

  return (
    <div className="@container/thread flex min-h-0 min-w-0 flex-1 flex-col">
      {tools &&
        createPortal(
          <div className="flex shrink-0 items-center gap-0.5 [-webkit-app-region:no-drag]">
            <Button
              variant="ghost-muted"
              size="icon-sm"
              title="ターミナル"
              aria-label="ターミナル"
              aria-pressed={terminal}
              data-pressed={terminal || undefined}
              onClick={() => setTerminal(!terminal)}
            >
              <PanelBottomIcon className="size-4" />
            </Button>
            <Button
              variant="ghost-muted"
              size="icon-sm"
              title="差分"
              aria-label="差分"
              aria-pressed={diff}
              data-pressed={diff || undefined}
              onClick={() => setDiff(!diff)}
            >
              <PanelRightIcon className="size-4" />
            </Button>
          </div>,
          tools,
        )}
      <div className="flex min-h-0 min-w-0 flex-1 flex-col @min-[760px]/thread:flex-row">
        <div className="flex min-h-0 min-w-0 flex-1 flex-col">
          <div className="flex min-h-0 min-w-0 flex-1 flex-col overflow-auto">{children}</div>
          {terminal && (
            <ThreadTerminalDrawer
              key={sessionId}
              events={events.filter((e) => e.sessionId === sessionId && e.kind === "command")}
              close={() => setTerminal(false)}
            />
          )}
        </div>
        {diff && (
          <DiffPanel
            key={sessionId}
            events={events.filter((e) => e.sessionId === sessionId && e.kind === "diff")}
            close={() => setDiff(false)}
          />
        )}
      </div>
    </div>
  );
}

type PanelProps = { events: Event[]; close: () => void };

function Actions({ text, close }: { text?: string; close: () => void }) {
  const [status, setStatus] = useState("");
  async function copy() {
    if (!text) return;
    try {
      await navigator.clipboard.writeText(text);
      setStatus("コピーしました");
    } catch {
      setStatus("コピーできませんでした");
    }
  }
  return (
    <>
      <Button
        variant="ghost-muted"
        size="icon-xs"
        disabled={!text}
        onClick={copy}
        title={status || "コピー"}
        aria-label="コピー"
      >
        {status === "コピーしました" ? <Check /> : <Copy />}
      </Button>
      <span className="sr-only" role="status">
        {status}
      </span>
      <Button
        variant="ghost-muted"
        size="icon-xs"
        onClick={close}
        title="閉じる (Esc)"
        aria-label="閉じる"
      >
        <X />
      </Button>
    </>
  );
}

function ThreadTerminalDrawer({ events, close }: PanelProps) {
  const [selected, select] = useState<number>();
  const active = events.find((e) => e.seq === selected) ?? events.at(-1);
  const [height, setHeight] = useState(35);
  const drag = useRef<{ y: number; height: number; total: number } | null>(null);
  const resize = (value: number) => setHeight(Math.max(20, Math.min(70, Math.round(value))));
  return (
    <aside
      data-thread-terminal-drawer
      data-terminal-owner="drawer"
      aria-label="ターミナル"
      className="relative z-45 flex min-h-0 min-w-0 shrink-0 flex-col overflow-auto border-t border-border/80 bg-background"
      style={{ height: height + "%" }}
      onKeyDown={(e) => {
        if (e.key === "Escape") close();
      }}
    >
      <div
        role="separator"
        tabIndex={0}
        aria-label="ターミナルの高さ"
        aria-orientation="horizontal"
        aria-valuemin={20}
        aria-valuemax={70}
        aria-valuenow={height}
        className="z-20 h-1.5 shrink-0 cursor-row-resize touch-none hover:bg-accent focus-visible:bg-ring"
        onKeyDown={(e) => {
          if (e.key === "ArrowUp" || e.key === "ArrowDown") {
            e.preventDefault();
            resize(height + (e.key === "ArrowUp" ? 5 : -5));
          }
        }}
        onPointerDown={(e) => {
          e.currentTarget.setPointerCapture(e.pointerId);
          drag.current = {
            y: e.clientY,
            height,
            total: e.currentTarget.parentElement!.parentElement!.clientHeight,
          };
        }}
        onLostPointerCapture={() => {
          drag.current = null;
        }}
        onPointerMove={(e) => {
          const start = drag.current;
          if (start?.total) resize(start.height + ((start.y - e.clientY) * 100) / start.total);
        }}
      />
      <div className="flex shrink-0 items-center gap-1 border-b border-border/70 px-2 pb-1 text-xs text-muted-foreground">
        <span className="mr-auto truncate">ターミナル · 読み取り専用</span>
        <Actions key={active?.seq} text={active?.text} close={close} />
      </div>
      <div className="flex min-h-12 flex-1 flex-col-reverse gap-1.5 bg-(--terminal-background) @min-[480px]/thread:flex-row">
        {active ? (
          <pre
            key={active.seq}
            tabIndex={0}
            className="min-h-0 min-w-0 flex-1 overflow-auto p-3 font-mono text-xs leading-5 whitespace-pre-wrap break-all select-text"
          >
            {active.text || "出力はありません"}
          </pre>
        ) : (
          <div className="m-auto text-sm text-muted-foreground">コマンドの実行履歴はありません</div>
        )}
        {events.length > 1 && (
          <aside className="flex shrink-0 overflow-auto border border-border/70 bg-muted/10 p-1 @min-[480px]/thread:w-36 @min-[480px]/thread:flex-col">
            {events
              .slice()
              .reverse()
              .map((event, i) => (
                <button
                  type="button"
                  key={event.seq}
                  aria-pressed={event === active}
                  onClick={() => select(i ? event.seq : undefined)}
                  className={cn(
                    "group/tab flex h-6 shrink-0 cursor-pointer items-center gap-1 rounded-md px-1.5 text-xs whitespace-nowrap",
                    event === active
                      ? "bg-accent text-foreground"
                      : "text-muted-foreground hover:bg-accent/60 hover:text-foreground",
                  )}
                >
                  <TerminalSquare className="size-3 shrink-0" />
                  実行 {events.length - i}
                </button>
              ))}
          </aside>
        )}
      </div>
    </aside>
  );
}

function DiffPanel({ events, close }: PanelProps) {
  const [selected, select] = useState<number>();
  const active = events.find((e) => e.seq === selected) ?? events.at(-1);
  const files = useMemo(() => parseDiff(active?.text ?? ""), [active?.text]);
  const [tree, setTree] = useState(false);
  const [wrap, setWrap] = useState(false);
  const [path, setPath] = useState("");
  const file = files.find((f) => f.path === path) ?? files[0];
  const folders = useMemo(() => {
    const groups = new Map<string, typeof files>();
    for (const entry of files) {
      const folder = entry.path.slice(0, entry.path.lastIndexOf("/") + 1);
      const group = groups.get(folder);
      if (group) group.push(entry);
      else groups.set(folder, [entry]);
    }
    return Array.from(groups);
  }, [files]);
  return (
    <aside
      aria-label="差分"
      data-workspace-area="panel"
      onKeyDown={(e) => {
        if (e.key === "Escape") close();
      }}
      className="flex h-[45%] min-h-0 min-w-0 shrink-0 flex-col overflow-auto border-t border-border bg-background @min-[760px]/thread:h-full @min-[760px]/thread:w-[42cqw] @min-[760px]/thread:min-w-[360px] @min-[760px]/thread:max-w-[560px] @min-[760px]/thread:border-t-0 @min-[760px]/thread:border-l"
    >
      <div
        data-surface-subheader
        className="@container/diff-header flex h-10 min-h-10 shrink-0 items-center justify-between gap-2 border-b border-border/60 bg-background px-2"
      >
        <span className="min-w-0 truncate text-xs font-medium">変更ファイル {files.length}</span>
        <div className="flex items-center gap-0.5">
          <Button
            variant="ghost-muted"
            size="icon-xs"
            aria-pressed={wrap}
            data-pressed={wrap || undefined}
            title="行の折り返し"
            aria-label="行の折り返し"
            onClick={() => setWrap(!wrap)}
          >
            <TextWrap className="size-3.5" />
          </Button>
          <Button
            variant="ghost-muted"
            size="icon-xs"
            aria-pressed={tree}
            data-pressed={tree || undefined}
            title="ファイルツリー"
            aria-label="ファイルツリー"
            onClick={() => setTree(!tree)}
          >
            <FolderTree className="size-3.5" />
          </Button>
          <Actions key={active?.seq} text={active?.text} close={close} />
        </div>
      </div>
      {events.length > 1 && (
        <div className="flex shrink-0 gap-1 overflow-x-auto border-b border-border/60 p-1">
          {events
            .slice()
            .reverse()
            .map((event, i) => (
              <Button
                key={event.seq}
                size="micro"
                variant={event === active ? "secondary" : "ghost-muted"}
                aria-pressed={event === active}
                onClick={() => select(i ? event.seq : undefined)}
              >
                差分 {events.length - i}
              </Button>
            ))}
        </div>
      )}
      {!file ? (
        <div className="flex flex-1 items-center justify-center px-5 text-center text-xs text-muted-foreground/70">
          {active?.text ? "差分を解析できませんでした" : "変更はありません"}
        </div>
      ) : (
        <div className="flex min-h-24 min-w-0 flex-1 flex-col overflow-hidden bg-background">
          {tree && (
            <div className="max-h-[45%] shrink-0 overflow-auto border-b border-border/60 p-1 text-xs">
              {folders.map(([folder, entries]) => (
                <details key={folder} open>
                  <summary className="cursor-pointer truncate px-1 py-1 text-muted-foreground">
                    {folder || "ルート"}
                  </summary>
                  {entries.map((f) => (
                    <button
                      key={f.path}
                      type="button"
                      title={f.path}
                      aria-pressed={f === file}
                      className={cn(
                        "flex h-6 w-full cursor-pointer items-center gap-1 rounded px-2 pl-5 hover:bg-accent/60",
                        f === file && "bg-accent",
                      )}
                      onClick={() => setPath(f.path)}
                    >
                      <FileCode2 className="size-3 shrink-0" />
                      <span className="mr-auto truncate">{f.path.slice(folder.length)}</span>
                      <Counts {...f} />
                    </button>
                  ))}
                </details>
              ))}
            </div>
          )}
          <div className="flex h-8 shrink-0 items-center gap-2 border-b border-border/60 px-2 pr-3 text-xs">
            <select
              aria-label="変更ファイル"
              value={file.path}
              onChange={(e) => setPath(e.target.value)}
              className="min-w-0 flex-1 truncate bg-background"
            >
              {files.map((f) => (
                <option key={f.path}>{f.path}</option>
              ))}
            </select>
            <Counts {...file} />
          </div>
          <div
            key={[active?.seq, file.path].join("/")}
            tabIndex={0}
            className="min-h-0 flex-1 overflow-auto font-mono text-xs leading-5 select-text"
          >
            <div className={wrap ? "w-full" : "w-max min-w-full"}>
              {file.lines.map((line, i) => (
                <div
                  key={i}
                  className={cn(
                    "flex",
                    line.text.startsWith("@@")
                      ? "bg-muted text-muted-foreground"
                      : line.text.startsWith("+")
                        ? "bg-green-500/15"
                        : line.text.startsWith("-") && "bg-red-500/15",
                  )}
                >
                  <span className="w-12 shrink-0 pr-2 text-right text-muted-foreground select-none">
                    {line.before}
                  </span>
                  <span className="w-12 shrink-0 pr-2 text-right text-muted-foreground select-none">
                    {line.after}
                  </span>
                  <span
                    className={wrap ? "min-w-0 whitespace-pre-wrap break-all" : "whitespace-pre"}
                  >
                    {line.text}
                  </span>
                </div>
              ))}
            </div>
          </div>
        </div>
      )}
    </aside>
  );
}

function Counts({ added, removed }: { added: number; removed: number }) {
  return (
    <span className="flex shrink-0 gap-1 tabular-nums">
      <span className="text-green-700 dark:text-green-400">+{added}</span>
      <span className="text-red-700 dark:text-red-400">−{removed}</span>
    </span>
  );
}
