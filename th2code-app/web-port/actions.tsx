import { UsersIcon, TriangleAlertIcon } from "lucide-react";
import { useState, useSyncExternalStore } from "react";
import { ApprovalText } from "~/components/chat/ApprovalText";
import {
  ComposerBannerStack,
  type ComposerBannerStackItem,
} from "~/components/chat/ComposerBannerStack";
import { Button } from "~/components/ui/button";
import { AuthOrchestrationOperateScope, EnvironmentId } from "@t3tools/contracts";
import { readEnvironmentScope, useEnvironmentScope } from "~/state/session";
import type { Ask, Bridge, Command, State, Target } from "../contract";

import { decisionRun, isActive, publishDecision, recipient, stopDecision } from "./commands";

type Action = Extract<Command, { type: "stop" | "retry" }>;
const subscribers = new Set<() => void>();
function subscribe(listener: () => void) {
  subscribers.add(listener);
  return () => {
    subscribers.delete(listener);
  };
}

function pending(state: State | null) {
  return (
    state?.sessions
      .filter((s) => isActive(s.status) || s.members.length > 1)
      .map(({ id, members, status }) => ({
        status,
        roles: members.map((m) => m.role),
        id,
        targets: members.map((m) => m.target),
        retries: state.retries.filter((r) => r.sessionId === id),
      })) ?? []
  );
}

let sessions = pending(null);
type Approval = {
  ask: Ask;
  project: string | undefined;
  task: string | undefined;
  member: Target | undefined;
};
let approvals: Approval[] = [];
let signature = "[[],[]]";
export function publishActions(state: State | null) {
  publishDecision(state);
  const next = pending(state);
  const requests = (state?.asks ?? []).map((ask) => {
    const owner = state?.sessions.find((s) => s.id === ask.sessionId);
    return {
      ask,
      project: owner?.project,
      task: owner?.task.slice(0, 100),
      member: owner?.members[ask.agent]?.target,
    };
  });
  const key = JSON.stringify([next, requests]);
  if (key === signature) return;
  sessions = next;
  approvals = requests;
  signature = key;
  for (const notify of subscribers) notify();
}

const sending = new Set<string>();

const localId = EnvironmentId.make("th2-local");

function ApprovalOptions({ ask }: { ask: Ask }) {
  const canOperate = useEnvironmentScope(localId, AuthOrchestrationOperateScope);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  async function reply(option: string) {
    if (
      !canOperate ||
      !readEnvironmentScope(localId, AuthOrchestrationOperateScope) ||
      sending.has(ask.id) ||
      !approvals.some(
        (row) =>
          row.ask.id === ask.id &&
          row.ask.sessionId === ask.sessionId &&
          row.ask.options.includes(option),
      )
    )
      return;
    sending.add(ask.id);
    setBusy(true);
    setError("");
    try {
      const bridge = (window as Window & { th2?: Bridge }).th2;
      if (!bridge) throw Error("デスクトップに接続できません。");
      const state = await bridge.send({ type: "reply", id: ask.id, option });
      window.dispatchEvent(new CustomEvent("th2:state", { detail: state }));
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "回答に失敗しました。");
    } finally {
      sending.delete(ask.id);
      setBusy(false);
    }
  }
  return (
    <>
      <ApprovalText text={ask.text} />
      <div className="flex flex-wrap gap-2">
        {ask.options.map((option) => (
          <Button
            key={option}
            type="button"
            size="sm-multiline"
            variant="outline"
            disabled={!canOperate || busy}
            onClick={() => void reply(option)}
          >
            <bdi className="whitespace-pre-wrap wrap-anywhere">{option}</bdi>
          </Button>
        ))}
      </div>
      {error && <p role="alert">{error}</p>}
    </>
  );
}

export function HostDecision() {
  const run = useSyncExternalStore(decisionRun.subscribe, decisionRun.get);
  const canOperate = useEnvironmentScope(localId, AuthOrchestrationOperateScope);
  if (!run) return null;
  return (
    <section
      aria-label="Decision 2"
      className="fixed inset-x-3 top-12 z-50 mx-auto max-w-md rounded-2xl bg-background p-3 text-sm shadow-lg"
    >
      <div className="flex items-center justify-between gap-2">
        <span role="status">Decision 2 · {run.stopping ? "停止中" : "判定中"}</span>
        <Button
          type="button"
          size="sm"
          variant="outline"
          disabled={!canOperate || run.stopping}
          onClick={() => {
            if (canOperate && readEnvironmentScope(localId, AuthOrchestrationOperateScope))
              void stopDecision(run);
          }}
        >
          判定を停止
        </Button>
      </div>
      {run.error && <p role="alert">{run.error}</p>}
    </section>
  );
}

// Any outstanding request blocks new sends, including from another thread or draft.
export function HostApprovals() {
  const requests = useSyncExternalStore(subscribe, () => approvals);
  if (!requests.length) return null;
  return (
    <section
      aria-label="承認待ち"
      className="fixed inset-x-3 top-12 z-50 mx-auto max-h-[45vh] max-w-2xl space-y-2 overflow-y-auto overscroll-contain rounded-2xl bg-background p-2 shadow-lg"
    >
      <h2 className="text-sm font-medium">承認待ち（{requests.length}件）</h2>
      <ComposerBannerStack
        detached
        items={requests.map(({ ask, project, task, member }) => ({
          id: ask.id,
          variant: "warning",
          icon: <TriangleAlertIcon />,
          title:
            `承認が必要 · #${ask.agent}` +
            (member ? ` ${member.provider} / ${member.connectionId} / ${member.modelId}` : ""),
          children: (
            <div className="space-y-2">
              <p className="text-xs wrap-anywhere">
                <bdi>{project}</bdi> · <bdi>{task || ask.sessionId}</bdi>
              </p>
              <ApprovalOptions ask={ask} />
            </div>
          ),
        }))}
      />
    </section>
  );
}

export function useHostActions(id: string | null, canOperate: boolean, current: () => boolean) {
  const session = useSyncExternalStore(subscribe, () => sessions.find((s) => s.id === id));
  const selected = useSyncExternalStore(recipient.subscribe, recipient.get);
  const running = !!session && isActive(session.status);
  const canStop = running && session.status !== "cancelling" && canOperate;
  const [error, setError] = useState<{ id: string; message: string } | null>(null);
  const [busy, setBusy] = useState<ReadonlySet<string>>(new Set());
  const items: ComposerBannerStackItem[] = [];
  const icon = <TriangleAlertIcon />;
  async function send(action: Action) {
    if (!session || !canOperate || !current() || !sessions.includes(session)) return;
    const key = action.type === "stop" ? `stop:${session.id}:${action.agent}` : action.id;
    if (sending.has(key)) return;
    sending.add(key);
    setBusy(new Set(sending));
    setError(null);
    try {
      const bridge = (window as Window & { th2?: Bridge }).th2;
      if (!bridge) throw Error("デスクトップに接続できません。");
      const state = await bridge.send(action);
      window.dispatchEvent(new CustomEvent("th2:state", { detail: state }));
    } catch (cause) {
      if (current())
        setError({
          id: session.id,
          message: cause instanceof Error ? cause.message : "操作に失敗しました。",
        });
    } finally {
      sending.delete(key);
      setBusy(new Set(sending));
    }
  }
  if (error && error.id === id)
    items.push({
      id: "host-error",
      variant: "error",
      icon,
      title: error.message,
      dismissLabel: "閉じる",
      onDismiss: () => setError(null),
    });

  function target(agent: number) {
    const member = session?.targets[agent];
    return member
      ? `#${agent} ${member.provider} / ${member.connectionId} / ${member.modelId}`
      : `#${agent}`;
  }

  if (session && session.targets.length > 1 && session.status !== "cancelling") {
    const agent = selected?.sessionId === session.id ? selected.agent : 0;
    items.push({
      id: "host-team",
      variant: "info",
      icon: <UsersIcon />,
      title: running ? "子を個別に停止" : "追加質問の宛先 · " + target(agent),
      children: (
        <div className="flex flex-wrap gap-2">
          {session.targets.map((member, index) => {
            if (running && !index) return null;
            return (
              <Button
                key={index}
                type="button"
                size="sm-multiline"
                variant={!running && agent === index ? "default" : "outline"}
                aria-pressed={running ? undefined : agent === index}
                disabled={!canOperate || busy.has(`stop:${session.id}:${index}`)}
                onClick={() => {
                  if (running) {
                    void send({
                      type: "stop",
                      sessionId: session.id,
                      agent: index,
                    });
                  } else if (current() && sessions.includes(session)) {
                    recipient.set(
                      index
                        ? {
                            sessionId: session.id,
                            agent: index,
                            target: member,
                          }
                        : null,
                    );
                  }
                }}
              >
                #{index} {session.roles[index]} · {member.modelId}
                {running ? " を停止" : ""}
              </Button>
            );
          })}
        </div>
      ),
    });
  }
  for (const card of session?.retries ?? []) {
    items.push({
      id: card.id,
      variant: "error",
      icon,
      title: `実行に失敗しました · ${target(card.agent)}`,
      children: (
        <div className="space-y-2" role="alert">
          <p>
            60秒以内に選択してください。同じ接続先へ再送すると追加料金が発生する場合があります。
          </p>
          <div className="flex flex-wrap gap-2">
            {[true, false].map((retry) => (
              <Button
                key={String(retry)}
                type="button"
                size="sm"
                variant="outline"
                disabled={!canOperate || busy.has(card.id)}
                onClick={() => void send({ type: "retry", id: card.id, retry })}
              >
                {retry ? "この子だけ再試行" : "再試行しない"}
              </Button>
            ))}
          </div>
        </div>
      ),
    });
  }
  return {
    items,
    running,
    canStop,
    stop: async () => {
      if (session && canStop) await send({ type: "stop", sessionId: session.id, agent: 0 });
    },
  };
}
