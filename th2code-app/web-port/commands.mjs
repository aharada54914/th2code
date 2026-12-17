import * as NodeURL from "node:url";

const { fileURLToPath } = NodeURL;

const adapter = fileURLToPath(new URL("./commands.ts", import.meta.url));

export function commandSource(path, source) {
  if (!path.endsWith("/apps/web/src/components/chat/useComposerSend.ts")) return source;
  const hook = "export function useComposerSend(input: ComposerSendInput) {";
  const start = source.indexOf(hook);
  const signature = source.indexOf("  const onSend = async (", start);
  const body = source.indexOf("    e?.preventDefault();", signature);
  if (
    start < 0 ||
    signature < start ||
    body < signature ||
    !source.trimEnd().endsWith("return { onSend: onSendWithRouting, captureDetachedSend };\n}") ||
    !source.includes("const launch = startThreadTurn({")
  ) {
    throw Error("Unexpected upstream useComposerSend source");
  }
  return (
    source.slice(0, start) +
    `
import { recipient, sendLocal } from ${JSON.stringify(adapter)};
import { requestConfirmDialog } from "~/confirmDialog";
import { ThreadId as LocalThreadId } from "@t3tools/contracts";

${hook}
  const navigate = useNavigate();
  const { activeThread, activeProject, composerRef, composerDraftTarget, promptRef,
    routeThreadKey, currentRouteThreadKeyRef, setThreadError, environmentId } = input;
  const { sendInFlight } = draftSendState(routeThreadKey);
  const latestInput = useStableCallback(() => input);
  ${source.slice(signature, body)}
    e?.preventDefault();
    if (!activeThread || sendInFlight.current || input.isSendBusy) return;
    const text = promptRef.current;
    const selection = composerRef.current?.getSendContext().selectedModelSelection;
    const selected = recipient.get();
    const child = !input.isLocalDraftThread && selected?.sessionId === activeThread.id ? selected : null;
    const current = () => {
      const live = latestInput();
      const ctx = composerRef.current?.getSendContext();
      return (input.isLocalDraftThread || recipient.get() === selected) && live.environmentId === "th2-local" && live.activeThread?.id === activeThread.id &&
        live.activeProject?.workspaceRoot === activeProject?.workspaceRoot &&
        live.isLocalDraftThread === input.isLocalDraftThread && live.sendEnvMode === "local" &&
        !live.workspaceMissing && !live.activeEnvironmentUnavailable && !live.activePendingUserInput &&
        !live.pendingApprovals.length && !live.readPendingEnvironmentChange() &&
        currentRouteThreadKeyRef.current === routeThreadKey &&
        promptRef.current === text && ctx?.prompt === text && ctx.providerAvailable &&
        ctx.selectedModelSelection.instanceId === selection?.instanceId &&
        ctx.selectedModelSelection.model === selection?.model &&
        !ctx.multipleModelSelections && !ctx.answeringPendingUserInput &&
        !ctx.shownPendingApprovalIds.length && !composerRef.current?.hasPendingAttachments() &&
        !draftHasNonPromptContent(composerDraftTarget) &&
        ![ctx.images, ctx.files, ctx.terminalContexts, ctx.previewAnnotations,
          ctx.reviewComments, ctx.threadContexts, ctx.environmentContexts].some(rows => rows.length);
    };
    if (!selection || !activeProject || input.activeProjectIsScratch ||
        input.isLocalDraftThread === input.isServerThread ||
        input.threadDetailLoading || input.isRevertingCheckpoint || input.queuedRunEdit.isEditing ||
        activeThread.worktreePath || directAnnotation ||
        detachedOverride || dispatchMode !== "auto" || submissionIntent !== "foreground" ||
        !current()) {
      setThreadError(activeThread.id, "プロジェクトとモデルを選択し、承認待ちを解消して、ローカルで本文のみを送信してください。");
      return;
    }
    if (!text.trim() || !composerRef.current?.validateProviderInput(text.trim())) return;
    sendInFlight.current = true;
    try {
      const id = await sendLocal({
        project: activeProject.workspaceRoot, instanceId: child?.target.connectionId ?? selection.instanceId,
        model: child?.target.modelId ?? selection.model, agent: child?.agent ?? 0, sessionId: input.isLocalDraftThread ? null : activeThread.id, text,
      }, message => requestConfirmDialog(message, { initialFocus: "cancel" }), current);
      if (!id) return;
      if (child && recipient.get() === child) recipient.set(null);
      setThreadError(activeThread.id, null);
      if (currentRouteThreadKeyRef.current !== routeThreadKey || promptRef.current !== text) return;
      useComposerDraftStore.getState().setPrompt(composerDraftTarget, "");
      promptRef.current = "";
      composerRef.current?.resetCursorState();
      if (input.isLocalDraftThread && !draftHasNonPromptContent(composerDraftTarget)) {
        const ref = scopeThreadRef(environmentId, LocalThreadId.make(id));
        await navigate({ to: "/$environmentId/$threadId", params: buildThreadRouteParams(ref), replace: true });
        finalizePromotedDraftThreadByRef(scopeThreadRef(environmentId, activeThread.id));
      }
    } catch (error) {
      setThreadError(activeThread.id, error instanceof Error ? error.message : "送信できませんでした。");
    } finally {
      sendInFlight.current = false;
    }
  };
  const captureDetachedSend = useStableCallback(() => onSend);
  return { onSend, captureDetachedSend };
}
`
  );
}
