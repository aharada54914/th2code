import { memo, useLayoutEffect, useRef, useState, type KeyboardEvent, type ReactNode } from "react";
import {
  ArrowUp,
  Brain,
  Check,
  ChevronDown,
  ChevronRight,
  CircleAlert,
  Copy,
  FileDiff,
  Folder,
  LockKeyhole,
  Mic,
  Square,
  Terminal,
  X,
} from "lucide-react";
import type { Connection, Event as AgentEvent, Role, Session } from "../../contract.ts";
import { cn } from "~/lib/utils";
import { Button } from "~/ui/button";
import { VoiceInput } from "../voice.tsx";
import { DiffBody, WorkLog, groupWork, useWorkSearch } from "./WorkLog.tsx";
import { ThreadFind } from "./ThreadFind.tsx";
import { ChatMarkdown } from "./ChatMarkdown.tsx";
import { ComposerSurface, composerMainSurfaceClassName } from "./ComposerSurface.tsx";

const PROVIDER_LABEL: Record<Connection, string> = {
  "gemini-secondary": "Gemini API（第2接続）",
  codex: "Codex",
  "claude-code": "Claude Code",
  "gemini-api": "Gemini API",
  antigravity: "Antigravity",
};
const ROLE_LABEL: Record<Role, string> = {
  lead: "親（統括）",
  implement: "実装",
  test: "テスト",
  review: "レビュー",
  custom: "任意",
};
const STATUS_LABEL: Record<string, string> = {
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
const TERMINAL = new Set(["succeeded", "failed", "cancelled", "interrupted"]);
function describeAgent(session: Session | undefined, agent: number): string {
  const m = session?.members[agent];
  if (!m) return `#${agent}`;
  return `#${agent} ${agent === 0 ? "親" : ROLE_LABEL[m.role]}（${PROVIDER_LABEL[m.target.provider]} / ${m.target.connectionId}）`;
}
type SessionProps = {
  session: Session;
  events: AgentEvent[];
  selectedAgent: number | null;
  onSelectAgent: (agent: number | null) => void;
  busy: ReadonlySet<string>;
  onStop: (agent: number) => void;
  followText: string;
  onFollowText: (text: string) => void;
  onFollow: () => void;
  followIme: {
    imeProps: { onCompositionStart: () => void; onCompositionEnd: () => void };
    isSubmit: (event: KeyboardEvent, withModifier: boolean) => boolean;
  };
  children?: ReactNode;
};

function CopyButton({ text }: { text: string }) {
  const [result, setResult] = useState<"ok" | "error" | null>(null);
  const label =
    result === "ok" ? "コピーしました" : result === "error" ? "コピーできませんでした" : "コピー";
  return (
    <Button
      size="icon-xs"
      variant="ghost-muted"
      aria-label={label}
      title={label}
      onMouseLeave={() => setResult(null)}
      onBlur={() => setResult(null)}
      onClick={async () => {
        try {
          await navigator.clipboard.writeText(text);
          setResult("ok");
        } catch {
          setResult("error");
        }
      }}
    >
      {result === "ok" ? <Check /> : result === "error" ? <X /> : <Copy />}
    </Button>
  );
}

function UserMessageRow({ text, recipient }: { text: string; recipient?: string }) {
  return (
    <div className="group @container flex flex-col items-end gap-1">
      <div
        className="relative min-w-0 max-w-[80%] rounded-2xl text-message-foreground bg-message p-3"
        data-user-message-bubble=""
      >
        <h3 className="sr-only select-none">あなた</h3>
        <div
          dir="auto"
          className="event-text whitespace-pre-wrap wrap-anywhere text-sm leading-relaxed select-text"
        >
          {text}
        </div>
      </div>
      <div className="flex w-full max-w-[80%] items-center justify-end gap-2 pe-1 text-xs text-muted-foreground tabular-nums opacity-0 transition-opacity duration-200 pointer-coarse:opacity-100 focus-within:opacity-100 group-hover:opacity-100">
        {recipient}
        <CopyButton text={text} />
      </div>
    </div>
  );
}

const labels: Record<string, string> = {
  ...STATUS_LABEL,
  command: "コマンド",
  tool: "ツール",
  tool_call: "ツール呼び出し",
  tool_result: "ツールの結果",
  reasoning: "推論",
  thinking: "思考",
  diff: "変更差分",
  applied: "変更を適用",
  review: "レビュー",
  auto: "自動選択",
  budget: "予算",
  usage: "使用量",
  retry_pending: "再試行待ち",
  error: "エラー",
  stream: "応答",
  assistant: "回答",
};

function ReplyBody({ text }: { text: string }) {
  const separator = "\n【親モデルの回答】\n";
  const boundary = text.startsWith("【ホスト実測】\n") ? text.indexOf(separator) : -1;
  if (boundary < 0) return <ChatMarkdown text={text} />;
  const report = text.slice(0, boundary);
  const hash = /^.* SHA-256 [a-f0-9]{64}\n/m.exec(report);
  const titleEnd = hash ? hash.index - 1 : report.indexOf("\n");
  const split = hash ? hash.index + hash[0].length : report.length;
  return (
    <>
      <details className="group/report text-xs text-muted-foreground">
        <summary className="flex cursor-pointer items-center gap-1 whitespace-pre-wrap hover:text-foreground">
          {report.slice(0, titleEnd)}
          <ChevronRight className="size-3.5 shrink-0 group-open/report:rotate-90" />
        </summary>
        <div className="whitespace-pre-wrap font-mono">{report.slice(titleEnd, split)}</div>
        {split < report.length && <DiffBody text={report.slice(split)} embedded />}
      </details>
      <div className="whitespace-pre-wrap">{separator}</div>
      <ChatMarkdown text={text.slice(boundary + separator.length)} />
    </>
  );
}

function EventRow({
  event,
  author,
  activity,
}: {
  event: AgentEvent;
  author: string;
  activity?: boolean;
}) {
  const { kind, text } = event;
  if (kind === "user" || kind === "follow") {
    return <UserMessageRow text={text} recipient={kind === "follow" ? author : undefined} />;
  }
  const label = Object.hasOwn(labels, kind) ? labels[kind] : kind;
  const failed = ["error", "failed", "interrupted"].includes(kind);
  if (
    failed ||
    (!activity && (kind === "succeeded" || kind === "assistant" || kind === "stream"))
  ) {
    return (
      <div className="group/assistant relative min-w-0 px-1 py-0.5">
        <h3
          className={cn(
            "mb-1 flex items-center gap-1 text-xs text-muted-foreground",
            failed && "text-destructive",
          )}
        >
          {failed && <CircleAlert className="size-3.5" />} {author} · {label}
        </h3>
        <div
          dir="auto"
          className={cn(
            "event-text wrap-anywhere text-sm leading-relaxed select-text",
            failed && "whitespace-pre-wrap",
          )}
        >
          {failed ? (
            text
          ) : kind === "stream" ? (
            <span className="whitespace-pre-wrap">{text}</span>
          ) : (
            <ReplyBody text={text} />
          )}
        </div>
        <div className="mt-1.5 flex items-center gap-2 text-xs tabular-nums transition-opacity duration-200 opacity-0 pointer-coarse:opacity-100 focus-within:opacity-100 group-hover/assistant:opacity-100">
          <CopyButton text={text} />
        </div>
      </div>
    );
  }
  const reasoning = kind === "reasoning" || kind === "thinking";
  const Icon = reasoning
    ? Brain
    : kind === "diff"
      ? FileDiff
      : kind === "waiting_approval"
        ? LockKeyhole
        : Terminal;
  return (
    <div className="group flex min-h-6 min-w-0 items-start gap-1 px-0.5">
      <details
        className="group/work min-w-0 flex-1"
        open={kind === "waiting_approval" || kind === "retry_pending" || kind === "cancelled"}
      >
        <summary className="flex min-h-6 cursor-pointer list-none items-center gap-1.5 text-sm leading-relaxed text-muted-foreground hover:text-foreground">
          <Icon className="block h-4 w-6 shrink-0 stroke-2" />
          <span className="shrink-0">
            {author} · {label}
          </span>
          {kind === "command" && (
            <span className="truncate font-mono text-xs group-open/work:hidden" aria-hidden>
              {text.slice(0, 120).split("\n", 1)[0]}
            </span>
          )}
          <ChevronRight className="size-3.5 shrink-0 group-open/work:rotate-90" />
        </summary>
        <div className="ms-7.5 py-1">
          {kind === "diff" ? (
            <DiffBody text={text} />
          ) : (
            <pre
              className={cn(
                "event-text max-h-64 cursor-text overflow-auto whitespace-pre-wrap break-words font-mono text-secondary-label text-(length:--font-size-code,var(--text-2xs)) leading-relaxed select-text",
                reasoning && "max-h-none font-sans text-sm text-muted-foreground",
              )}
            >
              {text}
            </pre>
          )}
        </div>
      </details>
      <div className="opacity-0 pointer-coarse:opacity-100 focus-within:opacity-100 group-hover:opacity-100">
        <CopyButton text={text} />
      </div>
    </div>
  );
}

function timelineRows(events: AgentEvent[]) {
  const rows: AgentEvent[] = [];
  for (const event of events) {
    const previous = rows.at(-1);
    if (event.kind === "stream" && previous?.kind === "stream" && previous.agent === event.agent) {
      previous.text += event.text;
    } else {
      rows.push({ ...event });
    }
  }
  return rows;
}

const Timeline = memo(function Timeline({
  session,
  events,
}: Pick<SessionProps, "session" | "events">) {
  const log = useRef<HTMLDivElement>(null);
  const [pinned, setPinned] = useState(true);
  useLayoutEffect(() => {
    const el = log.current;
    if (!el || !pinned) return;
    const scroll = () => {
      el.scrollTop = el.scrollHeight;
    };
    scroll();
    const observer = new ResizeObserver(scroll);
    observer.observe(el);
    if (el.firstElementChild) observer.observe(el.firstElementChild);
    return () => observer.disconnect();
  }, [pinned]);

  const rows = timelineRows(events);
  useWorkSearch(log, events);
  return (
    <div
      className="relative min-h-0 flex-1"
      onFocusCapture={(event) => {
        if (event.target instanceof HTMLInputElement && event.target.type === "search")
          setPinned(false);
      }}
    >
      <div
        ref={log}
        data-thread-find-highlights=""
        onClickCapture={(event) => {
          if (event.target instanceof Element && event.target.closest("summary")) setPinned(false);
        }}
        className="log messages-timeline-scroll relative h-full min-h-0 overflow-y-auto overscroll-contain"
        tabIndex={0}
        role="log"
        aria-label="イベントログ"
        onScroll={({ currentTarget: el }) =>
          setPinned(el.scrollHeight - el.scrollTop - el.clientHeight < 40)
        }
      >
        <div className="flex flex-col gap-1.5 pb-4">
          <div className="h-3 sm:h-4" />
          {!rows.some((row) => row.kind === "user") && (
            <div className="messages-timeline-row-frame">
              <div className="chat-content-lane overflow-x-clip">
                <UserMessageRow text={session.task} />
              </div>
            </div>
          )}
          {groupWork(rows, session).map((row) => (
            <div key={row.seq} className="messages-timeline-row-frame">
              <div className="chat-content-lane overflow-x-clip" data-timeline-root="true">
                {"entries" in row ? (
                  <WorkLog
                    entries={row.entries}
                    session={session}
                    render={(entry) => (
                      <EventRow
                        activity
                        key={entry.seq}
                        event={entry}
                        author={agentLabel(session, entry.agent)}
                      />
                    )}
                  />
                ) : (
                  <EventRow event={row} author={agentLabel(session, row.agent)} />
                )}
              </div>
            </div>
          ))}
          {!rows.length && (
            <p className="text-center text-muted-foreground text-xs">イベントはまだありません。</p>
          )}
        </div>
      </div>
      <ThreadFind log={log} />
      {!pinned && (
        <div className="chat-scroll-to-bottom pointer-events-none absolute bottom-0 z-30 flex justify-center py-1.5">
          <Button
            data-scroll-to-end="true"
            onPointerDown={(event) => event.preventDefault()}
            onClick={() => setPinned(true)}
            className="pointer-events-auto"
            size="xs"
            variant="glass"
          >
            <ChevronDown className="size-3.5" />
            末尾へ移動
          </Button>
        </div>
      )}
    </div>
  );
});

function agentLabel(session: Session, index: number) {
  const member = session.members[index];
  return member ? `#${index} ${index === 0 ? "親" : ROLE_LABEL[member.role]}` : `#${index}`;
}

function FollowComposer(props: SessionProps) {
  const { session, followIme, followText, selectedAgent } = props;
  const target = selectedAgent ?? 0;
  const [voiceBusy, setVoiceBusy] = useState(false);
  const [showVoice, setShowVoice] = useState(false);
  const busy = props.busy.has(`follow:${session.id}:${target}`);
  const disabled = busy || voiceBusy || !followText.trim();
  return (
    <div className="chat-composer-lane shrink-0 pb-3 pt-1">
      <ComposerSurface.Shell contextRow>
        <ComposerSurface.Host>
          <div className="relative">
            <div
              data-chat-composer-main-surface="true"
              className={composerMainSurfaceClassName()}
              data-inline-resting-controls="true"
            >
              <div
                data-chat-composer-surface="true"
                className="rounded-2xl transition-[background-color] duration-200"
              >
                <input
                  className="w-full min-w-0 bg-transparent px-3.5 pt-3 pb-2 text-sm leading-relaxed placeholder:text-placeholder focus:outline-none"
                  aria-label={`履歴への追加質問（変更なし・宛先: ${describeAgent(session, target)}）`}
                  placeholder="例: このテストの目的は何ですか"
                  value={followText}
                  maxLength={16000}
                  readOnly={busy}
                  onChange={(event) => props.onFollowText(event.target.value)}
                  {...followIme.imeProps}
                  onKeyDown={(event) => {
                    if (followIme.isSubmit(event, false)) {
                      event.preventDefault();
                      if (!disabled) props.onFollow();
                    }
                  }}
                />
                {showVoice && (
                  <div className="px-3 pb-2 text-xs text-muted-foreground [&_[role=group]]:flex [&_[role=group]]:flex-wrap [&_[role=group]]:items-center [&_[role=group]]:gap-2">
                    <VoiceInput
                      label="追加質問"
                      value={followText}
                      update={props.onFollowText}
                      singleLine
                      disabled={busy || voiceBusy}
                      lock={setVoiceBusy}
                    />
                  </div>
                )}
                <div className="flex min-w-0 items-center gap-2 px-2 pb-2">
                  <Button
                    size="icon-sm-pill"
                    variant="ghost-muted"
                    aria-label="音声入力"
                    title="音声入力"
                    aria-expanded={showVoice}
                    disabled={voiceBusy || busy}
                    onClick={() => setShowVoice(!showVoice)}
                  >
                    <Mic />
                  </Button>
                  <span className="flex min-w-0 flex-1 items-center gap-1.5 text-xs text-muted-foreground">
                    <LockKeyhole className="size-3.5 shrink-0" />
                    <span className="truncate" title={describeAgent(session, target)}>
                      履歴への追加質問（変更なし・宛先: {describeAgent(session, target)}）
                    </span>
                  </span>
                  <button
                    type="button"
                    aria-label="送信"
                    title="送信"
                    disabled={disabled}
                    onClick={props.onFollow}
                    className="relative isolate flex h-9 w-9 items-center justify-center overflow-hidden rounded-full shadow-xs transition-all duration-150 enabled:cursor-pointer enabled:inset-shadow-control-highlight hover:scale-105 active:inset-shadow-control-pressed active:shadow-none disabled:pointer-events-none disabled:shadow-none disabled:hover:scale-100 sm:h-8 sm:w-8 [&_svg]:pointer-events-none bg-message-action text-message-action-foreground enabled:shadow-message-action/24 hover:bg-message-action-hover disabled:bg-foreground/12 disabled:text-muted-foreground"
                  >
                    <ArrowUp className="size-4" />
                  </button>
                </div>
              </div>
            </div>
          </div>
        </ComposerSurface.Host>
        <ComposerSurface.ContextStrip>
          <Folder className="size-3.5 shrink-0" />
          <span className="truncate text-xs" title={session.project}>
            {session.project}
          </span>
        </ComposerSurface.ContextStrip>
      </ComposerSurface.Shell>
    </div>
  );
}

export function SessionView(props: SessionProps) {
  const { session, selectedAgent, onSelectAgent, events } = props;
  const active = !TERMINAL.has(session.status);
  const target = selectedAgent === null ? undefined : session.members[selectedAgent]?.target;
  const selection = `${session.id}:${selectedAgent}`;
  return (
    <div data-chat-canvas="" className="flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden">
      <div className="chat-composer-lane shrink-0 border-b border-border/50 py-2">
        <div className="chat-content-lane flex flex-wrap items-center gap-2">
          <span role="status" className="flex items-center gap-1.5 text-xs text-muted-foreground">
            <span
              className={cn(
                "size-2 rounded-full",
                active
                  ? "bg-primary"
                  : session.status === "succeeded"
                    ? "bg-emerald-500"
                    : session.status === "failed"
                      ? "bg-destructive"
                      : "bg-muted-foreground",
              )}
            />
            {STATUS_LABEL[session.status] ?? session.status}
          </span>
          <div
            role="tablist"
            aria-label="エージェント"
            className="flex max-w-full items-center gap-1 overflow-x-auto"
          >
            {[null, ...session.members.map((_, index) => index)].map((index, position) => {
              const model = index === null ? undefined : session.members[index].target;
              return (
                <Button
                  key={index ?? "all"}
                  role="tab"
                  aria-selected={selectedAgent === index}
                  tabIndex={selectedAgent === index ? 0 : -1}
                  variant={selectedAgent === index ? "secondary" : "ghost-muted"}
                  size="xs-pill"
                  title={
                    model &&
                    `${PROVIDER_LABEL[model.provider]} / ${model.connectionId} / ${model.modelId}`
                  }
                  onClick={() => onSelectAgent(index)}
                  onKeyDown={(event) => {
                    const count = session.members.length + 1;
                    const next =
                      event.key === "ArrowRight"
                        ? (position + 1) % count
                        : event.key === "ArrowLeft"
                          ? (position + count - 1) % count
                          : event.key === "Home"
                            ? 0
                            : event.key === "End"
                              ? count - 1
                              : null;
                    if (next === null) return;
                    event.preventDefault();
                    event.currentTarget.parentElement
                      ?.querySelectorAll<HTMLButtonElement>('[role="tab"]')
                      [next]?.focus();
                    onSelectAgent(next === 0 ? null : next - 1);
                  }}
                >
                  {index === null ? "すべて" : agentLabel(session, index)}
                </Button>
              );
            })}
          </div>
          {active && (
            <span
              className="ms-auto min-w-0 truncate text-xs text-muted-foreground"
              title={session.project}
            >
              {session.project}
            </span>
          )}
          {selectedAgent !== null && target && (
            <div className="flex w-full min-w-0 items-center justify-between gap-2 text-xs text-muted-foreground">
              <span className="wrap-anywhere">
                {describeAgent(session, selectedAgent)} ／ {target.modelId} / 推論レベル{" "}
                {target.effort ?? "公式既定"}
              </span>
              {active && (
                <Button
                  size="compact"
                  variant="destructive-outline"
                  disabled={props.busy.has(`stop:${session.id}:${selectedAgent}`)}
                  onClick={() => props.onStop(selectedAgent)}
                >
                  <Square className="size-3 fill-current" />
                  {selectedAgent === 0 ? "親を停止" : "この子を停止"}
                </Button>
              )}
            </div>
          )}
        </div>
      </div>
      <Timeline key={`timeline:${selection}`} session={session} events={events} />
      {props.children && (
        <div className="max-h-[45%] shrink-0 overflow-y-auto">{props.children}</div>
      )}
      {!active && <FollowComposer key={`follow:${selection}`} {...props} />}
    </div>
  );
}
