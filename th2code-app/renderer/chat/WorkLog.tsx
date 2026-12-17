import { useLayoutEffect, type ReactNode, type RefObject } from "react";
import { ChevronDown, ChevronRight, Orbit, Sparkles, Sun, Terminal } from "lucide-react";
import type { Event as AgentEvent, Session } from "../../contract.ts";
import { cn } from "~/lib/utils";

export function DiffBody({ text, embedded }: { text: string; embedded?: boolean }) {
  const lines = text.split(/(?<=\n)/);
  if (lines.length > 2000) {
    return (
      <pre
        className={cn(
          !embedded && "event-text",
          "max-h-80 overflow-auto rounded-lg bg-muted/40 p-2 font-mono text-xs leading-relaxed select-text",
        )}
      >
        {text}
      </pre>
    );
  }
  return (
    <pre
      className={cn(
        !embedded && "event-text",
        "max-h-80 overflow-auto rounded-lg bg-muted/40 py-1 font-mono text-xs leading-relaxed select-text",
      )}
    >
      {lines.map((line, index) => (
        <span
          key={index}
          className={cn(
            "block min-w-full w-max px-2",
            /^(--- a\/|\+\+\+ b\/)/.test(line)
              ? "bg-muted font-semibold"
              : line.startsWith("@@")
                ? "text-muted-foreground"
                : line.startsWith("+")
                  ? "bg-emerald-500/10 text-emerald-700 dark:text-emerald-300"
                  : line.startsWith("-") && "bg-red-500/10 text-red-700 dark:text-red-300",
          )}
        >
          {line}
        </span>
      ))}
    </pre>
  );
}

type WorkGroup = { seq: number; entries: AgentEvent[] };
const standalone = new Set([
  "user",
  "follow",
  "error",
  "failed",
  "interrupted",
  "cancelled",
  "waiting_approval",
  "retry_pending",
]);

export function groupWork(rows: AgentEvent[], session: Session) {
  const result: (AgentEvent | WorkGroup)[] = [];
  let recipient = 0;
  let planning = session.members.length > 1;
  for (const row of rows) {
    if (row.kind === "follow") {
      recipient = row.agent;
      planning = false;
    }
    const answer =
      row.agent === recipient && (row.kind === "assistant" || row.kind === "succeeded");
    const plan =
      planning &&
      answer &&
      /^\s*(?:```(?:json)?\s*)?\{\s*"jobs"\s*:\s*\[[\d,\s]*\]\s*\}\s*(?:```)?\s*$/.test(row.text);
    if (answer) planning = false;
    const liveReply =
      row.kind === "stream" &&
      row.agent === recipient &&
      !planning &&
      row === rows.at(-1) &&
      session.status === "running";
    if (standalone.has(row.kind) || liveReply || (answer && !plan)) {
      result.push(row);
      continue;
    }
    const previous = result.at(-1);
    if (previous && "entries" in previous) previous.entries.push(row);
    else result.push({ seq: row.seq, entries: [row] });
  }
  return result;
}

const icons = {
  codex: Terminal,
  "claude-code": Sun,
  "gemini-api": Sparkles,
  "gemini-secondary": Sparkles,
  antigravity: Orbit,
};

// Local adaptation of TimelineWorkGroupRows.WorkDisclosure and WorkLogList.
// The host supplies sequence numbers but no timestamps.
export function WorkLog({
  entries,
  session,
  render,
}: {
  entries: AgentEvent[];
  session: Session;
  render: (entry: AgentEvent) => ReactNode;
}) {
  const work = entries.filter((entry) => entry.agent === 0);
  const children = entries.filter((entry) => entry.agent !== 0);
  const states = new Map<number, string>();
  for (const entry of children) {
    if (!states.has(entry.agent) || entry.kind === "running" || entry.kind === "succeeded") {
      states.set(entry.agent, entry.kind);
    }
  }
  const done = [...states.values()].filter((kind) => kind === "succeeded").length;
  const running = [...states.values()].filter((kind) => kind === "running").length;
  return (
    <div className="min-w-0 pb-1">
      {work.length > 0 && (
        <details className="group/activity">
          <summary className="flex min-h-6 w-fit cursor-pointer select-none items-center gap-1 rounded-md px-1 text-sm leading-relaxed text-muted-foreground tabular-nums transition-colors hover:text-foreground focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring/70">
            作業ログ {work.length}件
            <ChevronRight className="size-3.5 shrink-0 group-open/activity:rotate-90" />
          </summary>
          <div className="flex min-w-0 flex-col ps-4">{work.map(render)}</div>
        </details>
      )}
      {children.length > 0 && (
        <details className="group/agents mt-1 border-t border-border/50">
          <summary className="flex min-h-11 cursor-pointer items-center gap-2 px-1 pt-1 text-xs hover:bg-muted/30">
            <span className="flex -space-x-1.5" aria-hidden>
              {[...states.keys()].slice(0, 3).map((agent) => {
                const Icon = icons[session.members[agent]?.target.provider] ?? Terminal;
                return (
                  <span
                    key={agent}
                    className="grid size-6 place-items-center rounded-full border border-background bg-muted"
                  >
                    <Icon
                      className={cn(
                        "size-3.5",
                        Icon === Sun && "text-orange-400",
                        Icon === Sparkles && "text-blue-400",
                      )}
                    />
                  </span>
                );
              })}
              {states.size > 3 && (
                <span className="grid size-6 place-items-center rounded-full border border-background bg-muted">
                  +{states.size - 3}
                </span>
              )}
            </span>
            <span className="flex min-w-0 flex-1 flex-col">
              <span className="font-medium">サブエージェント {states.size}件</span>
              {running && session.status === "waiting_children" ? (
                <span className="text-2xs text-blue-500">{running}件実行中</span>
              ) : (
                <span className="text-2xs text-muted-foreground">{done}件完了</span>
              )}
            </span>
            <span className="text-muted-foreground">{children.length}件の活動</span>
            <ChevronDown className="size-3.5 text-muted-foreground group-open/agents:rotate-180" />
          </summary>
          <div className="flex min-w-0 flex-col ps-4">{children.map(render)}</div>
        </details>
      )}
    </div>
  );
}

// ThreadFind scans only visible nodes. Reveal matches before its input handler runs,
// then restore only disclosures that the search opened.
export function useWorkSearch(log: RefObject<HTMLDivElement | null>, events: AgentEvent[]) {
  useLayoutEffect(() => {
    const root = log.current;
    const parent = root?.parentElement;
    if (!root || !parent) return;
    const opened = new Set<HTMLDetailsElement>();
    const fold = (value: string) =>
      value
        .normalize("NFC")
        .toLowerCase()
        .replace(/ς/g, "σ")
        .replace(/[‘’]/g, "'")
        .replace(/[“”]/g, '"')
        .replace(/\s+/g, " ");
    function restore() {
      for (const detail of opened) detail.open = false;
      opened.clear();
    }
    function update() {
      const query = fold(
        parent?.querySelector<HTMLInputElement>("[data-thread-find-bar] input")?.value.trim() ?? "",
      );
      restore();
      if (!query || !root) return;
      for (const detail of root.querySelectorAll("details")) {
        if (!detail.open && fold(detail.textContent ?? "").includes(query)) {
          detail.open = true;
          opened.add(detail);
        }
      }
    }
    update();
    const observer = new MutationObserver((records) => {
      for (const record of records) {
        if (
          [...record.addedNodes, ...record.removedNodes].some(
            (node) => node instanceof Element && node.matches("[data-thread-find-bar]"),
          )
        )
          update();
      }
    });
    observer.observe(parent, { childList: true });
    parent.addEventListener("input", update, true);
    return () => {
      parent.removeEventListener("input", update, true);
      observer.disconnect();
      restore();
    };
  }, [log, events]);
}
