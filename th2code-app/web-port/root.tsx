import { Development } from "./development";
import {
  Outlet,
  Link,
  redirect,
  createRootRoute,
  type ErrorComponentProps,
  useLocation,
  useRouter,
} from "@tanstack/react-router";
import { errorDisplayMessage } from "@t3tools/client-runtime/errors";
import { type M, msg, T, useGT, useMessages, Var } from "gt-react";
import { CheckIcon, CopyIcon } from "lucide-react";
import { APP_DISPLAY_NAME, APP_VERSION } from "~/branding";
import { AppSidebarLayout } from "~/components/AppSidebarLayout";
import { CommandPalette } from "~/components/CommandPalette";
import { CustomSnoozeDialogHost, UseInAnotherAppDialogHost } from "~/components/LazyRootDialogs";
import { AddProjectToMachineDialogHost } from "~/components/AddProjectToMachineDialog";
import { ThreadHandoffDialogHost } from "~/components/chat/ThreadHandoffDialog";
import { ThreadGroupDialogHost } from "~/components/ThreadGroupDialog";
import { ThreadPopoutHost } from "~/components/ThreadPopoutHost";
import { ThreadWorkspaceDialogHost } from "~/components/chat/ThreadWorkspaceDialog";
import { ConfirmDialogHost } from "~/components/ConfirmDialogHost";
import { WorktreeLayoutApprovalDialogHost } from "~/components/WorktreeLayoutApprovalDialogHost";
import { ReopenClosedViewShortcut } from "~/components/ReopenClosedViewShortcut";
import { isShellLessPage } from "~/components/sidebar/mainAppLocation";
import { ProjectCloneToastCoordinator } from "~/components/ProjectCloneToastCoordinator";
import { ThemeEditorHost } from "~/components/settings/ThemeEditorHost";
import { useCopyToClipboard } from "~/hooks/useCopyToClipboard";
import { Button } from "~/components/ui/button";
import { StandalonePage, StandalonePageHeader } from "~/components/ui/standalone-page";
import { SharedTooltipProvider } from "~/components/ui/shared-tooltip";
import { AnchoredToastProvider, ToastProvider } from "~/components/ui/toast";
import { isChunkLoadError } from "~/lib/chunkReloadGuard";

export const Route = createRootRoute({
  beforeLoad: ({ location }) => {
    if (isShellLessPage(location.pathname.replace(/\/+$/, ""))) {
      throw redirect({ to: "/", replace: true });
    }
    // _chat expects this context once the local IPC session is ready.
    return { authGateState: { status: "authenticated" } as const };
  },
  component: RootRouteView,
  errorComponent: RootRouteErrorView,
  notFoundComponent: RootRouteNotFoundView,
  head: () => ({ meta: [{ name: "title", content: APP_DISPLAY_NAME }] }),
});

function RootRouteView() {
  const isWelcome = useLocation({ select: ({ pathname }) => /^\/welcome\/?$/.test(pathname) });
  return (
    <ToastProvider>
      <AnchoredToastProvider>
        <SharedTooltipProvider>
          <Development />
          <ReopenClosedViewShortcut />
          <ConfirmDialogHost />
          <WorktreeLayoutApprovalDialogHost />
          <CustomSnoozeDialogHost />
          <ThreadGroupDialogHost />
          <ThreadHandoffDialogHost />
          <ThreadWorkspaceDialogHost />
          <ProjectCloneToastCoordinator />
          <AddProjectToMachineDialogHost />
          <UseInAnotherAppDialogHost />
          <CommandPalette>
            <AppSidebarLayout showSidebar={!isWelcome}>
              <Outlet />
            </AppSidebarLayout>
            <ThreadPopoutHost />
          </CommandPalette>
          <ThemeEditorHost />
        </SharedTooltipProvider>
      </AnchoredToastProvider>
    </ToastProvider>
  );
}

function RootRouteNotFoundView() {
  return (
    <main className="flex min-h-0 min-w-0 flex-1 items-center justify-center p-6">
      <div className="flex max-w-sm flex-col items-center gap-4 text-center">
        <h1 className="text-lg font-medium text-foreground">
          <T>Page not found</T>
        </h1>
        <p className="text-sm text-muted-foreground">
          <T>
            This link doesn't point to a page in <Var>{APP_DISPLAY_NAME}</Var>. Go home to choose a
            project or start a thread.
          </T>
        </p>
        <Button render={<Link to="/" replace />}>
          <T>Go home</T>
        </Button>
      </div>
    </main>
  );
}

function RootRouteErrorView({ error }: ErrorComponentProps) {
  const router = useRouter();
  const gt = useGT();
  const message = errorMessage(error, useMessages()) ?? gt`An unexpected router error occurred.`;
  const pathname = useLocation({ select: (location) => location.pathname });
  const report = errorReport(error, pathname);
  const restoreBundledFrontend = window.desktopBridge?.isCustomFrontend?.()
    ? window.desktopBridge.restoreBundledFrontend
    : undefined;

  return (
    <StandalonePage>
      <StandalonePageHeader title={gt`Something went wrong.`} description={message} />

      <div className="mt-5 flex flex-wrap gap-2">
        <Button
          size="sm"
          onClick={() =>
            isChunkLoadError(error) ? window.location.reload() : void router.invalidate()
          }
        >
          <T>Try again</T>
        </Button>
        <Button size="sm" variant="outline" onClick={() => window.location.reload()}>
          <T>Reload app</T>
        </Button>
        {restoreBundledFrontend ? (
          <Button size="sm" variant="outline" onClick={() => void restoreBundledFrontend()}>
            <T>Use bundled frontend</T>
          </Button>
        ) : null}
        <CopyErrorButton report={report} />
      </div>

      <div className="mt-5 overflow-hidden rounded-lg border border-border/70 bg-background/55">
        <p className="px-3 py-1.5 text-xs font-medium text-muted-foreground">
          <T>Error report</T>
        </p>
        <pre className="max-h-64 overflow-auto border-t border-border/70 bg-background/80 px-3 py-2 text-xs whitespace-pre-wrap text-foreground/85">
          {report}
        </pre>
      </div>
    </StandalonePage>
  );
}

function CopyErrorButton({ report }: { report: string }) {
  const { copyToClipboard, isCopied } = useCopyToClipboard({
    target: {
      target: "error-report",
      unavailableMessage: msg("Clipboard API is unavailable while copying error-report."),
      failureMessage: msg("Failed to copy error-report to the clipboard."),
    },
  });
  const gt = useGT();

  return (
    <Button size="sm" variant="outline" onClick={() => copyToClipboard(report)}>
      {isCopied ? <CheckIcon className="text-success" /> : <CopyIcon />}
      {isCopied ? gt`Copied` : gt`Copy error`}
    </Button>
  );
}

function errorMessage(error: unknown, m: M): string | null {
  const detail = errorDisplayMessage(error, m);
  if (detail !== null) return detail;

  if (typeof error === "string" && error.trim().length > 0) {
    return error;
  }

  return null;
}

function errorDetails(error: unknown): string {
  if (error instanceof Error) {
    return error.stack ?? error.message;
  }

  if (typeof error === "string") {
    return error;
  }

  try {
    return JSON.stringify(error, null, 2);
  } catch {
    // oxlint-disable-next-line t3code/no-untranslated-copy -- error report pasted into bug reports
    return "No additional error details are available.";
  }
}

const MAX_ERROR_CAUSE_DEPTH = 5;

// Use only pathname to keep query tokens off the clipboard.
function errorReport(error: unknown, pathname: string): string {
  const lines = [
    `${APP_DISPLAY_NAME} ${APP_VERSION}`,
    `Path: ${pathname}`,
    `Time: ${new Date().toISOString()}`,
    "",
    errorDetails(error),
  ];
  let cause = error instanceof Error ? error.cause : undefined;
  for (let depth = 0; cause !== undefined && depth < MAX_ERROR_CAUSE_DEPTH; depth += 1) {
    lines.push("", "Caused by:", errorDetails(cause));
    cause = cause instanceof Error ? cause.cause : undefined;
  }
  return lines.join("\n");
}
