import {
  MessageId,
  type OrchestrationProjectShell,
  type OrchestrationV2ConversationMessage,
  type OrchestrationV2ThreadProjection,
  type OrchestrationV2ThreadShell,
  type OrchestrationV2TurnItem,
  ProjectId,
  ProviderInstanceId,
  ThreadId,
  TurnItemId,
} from "@t3tools/contracts";
import * as DateTime from "effect/DateTime";
import type { Event, Session } from "../../contract";
import type { readPlacement } from "../threadPlacement";

export function projectFor(path: string, observed: string): OrchestrationProjectShell {
  return {
    id: ProjectId.make("th2-" + encodeURIComponent(path)),
    title: path.split(/[\\/]/).filter(Boolean).at(-1) ?? path,
    workspaceRoot: path,
    defaultModelSelection: null,
    scripts: [],
    createdAt: observed,
    updatedAt: observed,
  };
}

function statusOf(status: string): OrchestrationV2ThreadShell["status"] {
  switch (status) {
    case "succeeded":
      return "completed";
    case "waiting_approval":
    case "waiting_children":
      return "waiting";
    case "cancelling":
      return "running";
    case "queued":
    case "running":
    case "interrupted":
    case "failed":
    case "cancelled":
      return status;
    default:
      return "idle";
  }
}

function conversation(session: Session, events: Event[]) {
  const rows: Event[] = [];
  const streams = new Map<number, Event>();
  for (const event of events) {
    if (event.kind === "stream") {
      const stream = streams.get(event.agent);
      if (stream) stream.text += event.text;
      else streams.set(event.agent, { ...event });
      continue;
    }
    if (["assistant", "succeeded", "running"].includes(event.kind)) streams.delete(event.agent);
    if (["failed", "cancelled", "interrupted"].includes(event.kind)) {
      const partial = streams.get(event.agent);
      if (partial) rows.push(partial);
      streams.delete(event.agent);
    }
    rows.push(event);
  }
  if (!rows.some((row) => row.kind === "user")) {
    rows.unshift({
      sessionId: session.id,
      agent: 0,
      seq: 0,
      kind: "user",
      text: session.task,
    });
  }
  return {
    rows: [...rows, ...streams.values()].sort((a, b) => a.seq - b.seq),
    streams,
  };
}

function fileChanges(diff: string) {
  const changes = [];
  for (const [, before, after] of diff.matchAll(
    /^--- (a\/[^\r\n]+|\/dev\/null)\r?\n\+\+\+ (b\/[^\r\n]+|\/dev\/null)\r?\n@@ /gm,
  )) {
    if (!before || !after || (before === "/dev/null" && after === "/dev/null")) continue;
    const oldPath = before.slice(2);
    const path = after.slice(2);
    if (before === "/dev/null") changes.push({ operation: "add", path });
    else if (after === "/dev/null") changes.push({ operation: "delete", path: oldPath });
    else if (oldPath !== path) changes.push({ operation: "move", oldPath, path });
    else changes.push({ operation: "update", path });
  }
  return changes;
}

export function projectSession(
  session: Session,
  projectId: ProjectId,
  events: Event[],
  now: DateTime.Utc,
  previous?: OrchestrationV2ThreadProjection,
  title?: string,
  placement?: ReturnType<typeof readPlacement>,
) {
  const id = ThreadId.make(session.id);
  const target = session.members[0]!.target;
  const providerInstanceId = ProviderInstanceId.make(target.connectionId);
  const thread: OrchestrationV2ThreadProjection["thread"] = {
    id,
    projectId,
    title: title || session.task.trim().split("\n")[0] || session.id,
    providerInstanceId,
    modelSelection: { instanceId: providerInstanceId, model: target.modelId },
    runtimeMode: "approval-required",
    interactionMode: "default",
    createdBy: "user",
    creationSource: "web",
    branch: null,
    worktreePath: null,
    activeProviderThreadId: null,
    lineage: {
      parentThreadId: null,
      relationshipToParent: null,
      rootThreadId: id,
    },
    forkedFrom: null,
    createdAt: previous?.thread.createdAt ?? now,
    updatedAt: now,
    archivedAt: null,
    settledAt: null,
    pinnedAt: placement?.pinnedAt == null ? null : DateTime.makeUnsafe(placement.pinnedAt),
    pinOrderKey: placement?.pinOrderKey ?? null,
    snoozedAt: placement?.snoozedAt == null ? null : DateTime.makeUnsafe(placement.snoozedAt),
    snoozedUntil:
      placement?.snoozedUntil == null ? null : DateTime.makeUnsafe(placement.snoozedUntil),
    settledOverride: null,
    lastVisitedAt: null,
    deletedAt: null,
  };
  const messages: OrchestrationV2ConversationMessage[] = [];
  const turnItems: OrchestrationV2TurnItem[] = [];
  const old = new Map(previous?.turnItems.map((item) => [item.id, item]));
  const { rows, streams } = conversation(session, events);
  for (const row of rows) {
    const key = id + "-" + row.seq;
    const itemId = TurnItemId.make(key);
    const prior = old.get(itemId);
    const startedAt = prior?.startedAt ?? now;
    const streaming =
      streams.get(row.agent) === row &&
      (session.status === "running" || session.status === "waiting_children");
    const user = row.kind === "user" || row.kind === "follow";
    const text =
      row.agent && !user
        ? "[" + session.members[row.agent]?.role + " #" + row.agent + "] " + row.text
        : row.text;
    const updatedAt =
      prior &&
      (!("text" in prior) || prior.text === text) &&
      (prior.status === "running") === streaming
        ? prior.updatedAt
        : now;
    const base = {
      id: itemId,
      threadId: id,
      runId: null,
      nodeId: null,
      providerThreadId: null,
      providerTurnId: null,
      nativeItemRef: null,
      parentItemId: null,
      ordinal: turnItems.length,
      title: null,
      startedAt,
      completedAt: streaming ? null : updatedAt,
      updatedAt,
      status: streaming ? "running" : "completed",
    } as const;
    if (row.kind === "command") {
      const split = row.text.indexOf("\n");
      const header = split < 0 ? row.text : row.text.slice(0, split);
      const match = /^(.+) exit (-?\d+)$/.exec(header);
      const exitCode = match ? Number(match[2]) : undefined;
      turnItems.push({
        ...base,
        type: "command_execution",
        input: match?.[1] ?? header,
        output: split < 0 ? "" : row.text.slice(split + 1),
        exitCode,
        status: exitCode ? "failed" : "completed",
      });
      continue;
    }
    if (row.kind === "diff") {
      const changes = fileChanges(row.text);
      if (changes[0]) {
        turnItems.push({
          ...base,
          type: "file_change",
          fileName: changes[0].path,
          changes,
          diffStr: row.text,
        });
        continue;
      }
    }
    if (!user && !["assistant", "succeeded", "stream"].includes(row.kind)) {
      const failed = row.kind === "failed" || row.kind === "error";
      const warning = ["cancelled", "interrupted", "waiting_approval", "retry_pending"].includes(
        row.kind,
      );
      turnItems.push({
        ...base,
        type: "system_notice",
        message: failed || warning ? text : `[${row.kind}] ${text}`,
        level: failed ? "error" : warning ? "warning" : "info",
        status: failed ? "failed" : "completed",
      });
      continue;
    }
    const messageId = MessageId.make(key);
    messages.push({
      id: messageId,
      threadId: id,
      runId: null,
      nodeId: null,
      role: user ? "user" : "assistant",
      createdBy: user ? "user" : "agent",
      creationSource: user ? "web" : "provider",
      text,
      attachments: [],
      streaming,
      createdAt: startedAt,
      updatedAt,
    });
    if (user) {
      turnItems.push({
        ...base,
        type: "user_message",
        createdBy: "user",
        creationSource: "web",
        inputIntent: "turn_start",
        messageId,
        text,
        attachments: [],
      });
    } else
      turnItems.push({
        ...base,
        type: "assistant_message",
        messageId,
        text,
        streaming,
      });
  }
  const data: OrchestrationV2ThreadProjection = {
    thread,
    messages,
    turnItems,
    updatedAt: now,
    visibleTurnItems: turnItems.map((item, position) => ({
      item,
      position,
      visibility: "local",
      sourceThreadId: id,
      sourceItemId: item.id,
    })),
    runs: [],
    attempts: [],
    nodes: [],
    subagents: [],
    providerSessions: [],
    providerThreads: [],
    providerTurns: [],
    runtimeRequests: [],
    plans: [],
    checkpointScopes: [],
    checkpoints: [],
    contextHandoffs: [],
    contextTransfers: [],
  };
  const shell: OrchestrationV2ThreadShell = {
    ...thread,
    status: statusOf(session.status),
    latestRunId: null,
    activeRunId: null,
    pendingRuntimeRequest: null,
    latestVisibleMessage: messages.at(-1) ?? null,
    // Observation time is not a queued send. Without run IDs it blocks snooze for two minutes.
    latestUserMessageAt: null,
    hasActionableProposedPlan: false,
    pendingBackgroundTasks: [],
    providerInstanceHistory: [providerInstanceId],
    itemCount: turnItems.length,
    visibleItemCount: turnItems.length,
  };
  return { data, shell };
}
