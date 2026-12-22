import * as NodeURL from "node:url";

const { fileURLToPath } = NodeURL;

const adapter = JSON.stringify(fileURLToPath(new URL("./actions.tsx", import.meta.url)));

export function actionSource(path, source) {
  function replace(from, to) {
    if (source.split(from).length !== 2)
      throw Error(`Unexpected action source in ${path}: ${from}`);
    source = source.replace(from, () => to);
  }

  if (path.endsWith("/web-port/session.ts")) {
    // Requests can expire without changing the session or appending an event.
    replace("apply(state: State) {", "apply(state: State) {\n publishActions(state);");
    replace("failed() {", "failed() {\n publishActions(null);");
    return `import { publishActions } from ${adapter};\n${source}`;
  }
  if (path.endsWith("/apps/web/src/components/AppSidebarLayout.tsx")) {
    replace(
      "<BackgroundThreadAnnouncer />",
      "<HostDecision />\n        <HostApprovals />\n        <BackgroundThreadAnnouncer />",
    );
    return `import { HostApprovals, HostDecision } from ${adapter};\n${source}`;
  }
  if (path.endsWith("/apps/web/src/components/DiffPanel.tsx")) {
    // Local projections already contain the patch. Never retain it after the row disappears.
    replace(
      `  const toolCallDetail = useTurnItemDetail(visible ? toolCallTarget : null);
  const toolCallItem = useRetainedScopedValue(
    toolCallScopeKey,
    toolCallDetail.data?.item ?? null,
    toolCallDetail.error === null,
  );`,
      `  const localTarget = toolCallTarget?.environmentId === "th2-local" ? toolCallTarget : null;
  const toolCallDetail = useTurnItemDetail(visible && !localTarget ? toolCallTarget : null);
  const remoteItem = useRetainedScopedValue(
    localTarget ? null : toolCallScopeKey,
    toolCallDetail.data?.item ?? null,
    toolCallDetail.error === null,
  );
  const toolCallItem = localTarget
    ? toolCallItems.find(({ sourceThreadId, sourceItemId, item }) =>
        sourceThreadId === localTarget.threadId &&
        sourceItemId === localTarget.itemId &&
        item.type === "file_change" &&
        turnItemDetailRevision(item) === localTarget.revision
      )?.item ?? null
    : remoteItem;`,
    );
    return (
      'import { turnItemDetailRevision } from "@t3tools/client-runtime/work-log/item-detail";\n' +
      source
    );
  }
  if (!path.endsWith("/apps/web/src/components/ChatView.tsx")) return source;

  replace(
    `  const interruptThreadTurn = useOrchestrationCommand(threadEnvironment.interruptTurn, {
    reportFailure: false,
  });`,
    "",
  );
  const start = "  const canInterruptRunningThread =";
  const end = "  const onInterruptStable = useStableCallback(onInterrupt);";
  const first = source.indexOf(start);
  const last = source.indexOf(end);
  if (
    first < 0 ||
    last <= first ||
    !source.slice(first, last).includes("await interruptThreadTurn(")
  )
    throw Error("Unexpected ChatView interrupt handler");
  replace(
    source.slice(first, last),
    `  const hostActions = useHostActions(
    isServerThread && !isLocalDraftThread && activeThread?.id === threadId &&
      activeThread.environmentId === "th2-local" && environmentId === activeThread.environmentId
      ? activeThread.id : null,
    canOperateThread,
    () => currentRouteThreadKeyRef.current === routeThreadKey &&
      readEnvironmentScope(environmentId, AuthOrchestrationOperateScope),
  );
  const canInterruptRunningThread = hostActions.canStop;
  const onInterrupt = hostActions.stop;
`,
  );
  replace("phase={phase}", 'phase={hostActions.running ? "running" : phase}');
  replace(
    "const handoffItems = threadHandoffBannerItem === null ? [] : [threadHandoffBannerItem];",
    "const handoffItems = [...hostActions.items, ...(threadHandoffBannerItem === null ? [] : [threadHandoffBannerItem])];",
  );
  return `import { useHostActions } from ${adapter};\n${source}`;
}
