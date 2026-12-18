// Adapted from T3 Code SidebarChrome, WorkspacePageHeader and ChatHeader (MIT).
import { useEffect, useEffectEvent, useState, useSyncExternalStore } from "react";
import {
  ArchiveIcon,
  ArchiveRestoreIcon,
  CommandIcon,
  FolderIcon,
  FolderPlusIcon,
  MoonIcon,
  PanelLeftCloseIcon,
  PanelLeftIcon,
  PanelsTopLeftIcon,
  SettingsIcon,
  SquarePenIcon,
  SunIcon,
} from "lucide-react";
import { update, usePreferences } from "../settings/appearance";
import type { Session } from "../../contract";
import { Button } from "../ui/button";
import {
  WorkspaceBreadcrumb,
  WorkspaceBreadcrumbItem,
  WorkspaceBreadcrumbSeparator,
  WorkspaceBreadcrumbText,
} from "./WorkspaceBreadcrumb";
import { Sidebar, projectName } from "./Sidebar";
import { useThreads } from "./threads";
import { RecentThreadSwitcher } from "./RecentThreadSwitcher";
import { CommandPalette } from "./CommandPalette";

export type WorkspaceProps = {
  sessions: Session[];
  selectedId: string | null;
  project: string;
  onSelect: (id: string) => void;
  onNew: () => void;
  onProject: () => void;
  onSettings: () => void;
  onTools: () => void;
  children: React.ReactNode;
  actions?: React.ReactNode;
};

function read(key: string) {
  try {
    return localStorage.getItem("th2code.workspace." + key);
  } catch {
    return null;
  }
}
function save(key: string, value: string | number | boolean) {
  try {
    localStorage.setItem("th2code.workspace." + key, String(value));
  } catch {
    /* Storage may be disabled. */
  }
}

function SidebarRail({ width, onWidth }: { width: number; onWidth: (width: number) => void }) {
  const [viewport, setViewport] = useState(window.innerWidth);
  useEffect(() => {
    const resize = () => setViewport(window.innerWidth);
    window.addEventListener("resize", resize);
    return () => window.removeEventListener("resize", resize);
  }, []);
  const max = Math.max(208, viewport - 640);
  const clamp = (n: number) => Math.max(208, Math.min(n, max));
  function commit(n: number) {
    onWidth(n);
    save("width", n);
  }
  return (
    <div
      role="separator"
      aria-label="サイドバーの幅"
      aria-orientation="vertical"
      aria-valuemin={208}
      aria-valuemax={max}
      aria-valuenow={clamp(width)}
      tabIndex={0}
      className="absolute inset-y-0 -right-1 z-10 w-2 cursor-col-resize touch-none select-none hover:bg-ring/15 focus-visible:bg-ring/25"
      onPointerDown={(e) => {
        if (e.button === 0) {
          e.preventDefault();
          e.currentTarget.setPointerCapture(e.pointerId);
        }
      }}
      onPointerMove={(e) => {
        if (e.currentTarget.hasPointerCapture(e.pointerId)) onWidth(clamp(e.clientX));
      }}
      onLostPointerCapture={() => save("width", width)}
      onDoubleClick={() => commit(256)}
      onKeyDown={(e) => {
        if (e.key === "ArrowLeft" || e.key === "ArrowRight") {
          e.preventDefault();
          commit(clamp(clamp(width) + (e.key === "ArrowLeft" ? -8 : 8)));
        }
      }}
    />
  );
}

const systemDark = window.matchMedia("(prefers-color-scheme: dark)");

function subscribeToTheme(notify: () => void) {
  systemDark.addEventListener("change", notify);
  return () => systemDark.removeEventListener("change", notify);
}

function useDarkMode() {
  const { theme } = usePreferences();
  const prefersDark = useSyncExternalStore(subscribeToTheme, () => systemDark.matches);
  return theme === "dark" || (theme === "system" && prefersDark);
}

export function Workspace(props: WorkspaceProps) {
  const { selectedId, project, onNew, onSettings, onTools, onProject, children, actions } = props;
  const {
    threads,
    visible: sessions,
    edit,
    showArchived,
    toggleArchived,
  } = useThreads(props.sessions);
  const active = threads.find((s) => s.id === selectedId);
  const path = active?.project || project;
  const [collapsed, setCollapsed] = useState(() => read("collapsed") === "true");
  const [width, setWidth] = useState(() => Number(read("width")) || 256);
  const [open, setOpen] = useState(false);
  const dark = useDarkMode();
  const toggle = () => {
    save("collapsed", !collapsed);
    setCollapsed(!collapsed);
  };
  const theme = () => {
    update({ theme: dark ? "light" : "dark" });
  };
  const prefix = /Mac/.test(navigator.platform) ? "⌘" : "Ctrl+";
  const sidebarLabel = collapsed ? "サイドバーを表示" : "サイドバーを隠す";
  const themeLabel = dark ? "ライトモード" : "ダークモード";
  const commands = [
    { label: "新しいスレッド", icon: SquarePenIcon, run: onNew, key: "n" },
    { label: "プロジェクトを追加", icon: FolderPlusIcon, run: onProject },
    {
      label: showArchived ? "アーカイブを隠す" : "アーカイブを表示",
      icon: showArchived ? ArchiveRestoreIcon : ArchiveIcon,
      run: toggleArchived,
    },
    { label: "ツール", icon: PanelsTopLeftIcon, run: onTools },
    { label: "設定", icon: SettingsIcon, run: onSettings, key: "," },
    {
      label: sidebarLabel,
      icon: collapsed ? PanelLeftIcon : PanelLeftCloseIcon,
      run: toggle,
      key: "b",
    },
    {
      label: themeLabel,
      icon: dark ? SunIcon : MoonIcon,
      run: theme,
    },
  ];
  const onShortcut = useEffectEvent((e: KeyboardEvent) => {
    if (
      e.defaultPrevented ||
      e.isComposing ||
      e.keyCode === 229 ||
      !(e.metaKey || e.ctrlKey) ||
      e.altKey ||
      open ||
      document.querySelector(
        '[role="menu"], dialog[open], [aria-modal="true"], [role="dialog"]:not([aria-hidden="true"]), [role="alertdialog"]',
      )
    )
      return;
    const key = e.key.toLowerCase();
    if (e.shiftKey) {
      if (key === "p" && active) {
        e.preventDefault();
        if (!e.repeat) edit(active.id, { pinned: !active.pinned });
      }
      return;
    }
    const run = key === "k" ? () => setOpen(true) : commands.find((c) => c.key === key)?.run;
    if (run) {
      e.preventDefault();
      if (!e.repeat) run();
    }
  });
  useEffect(() => {
    const shortcut = (e: KeyboardEvent) => onShortcut(e);
    window.addEventListener("keydown", shortcut);
    return () => window.removeEventListener("keydown", shortcut);
  }, []);
  const trigger = (
    <Button
      variant="ghost"
      size="icon-sm"
      title={sidebarLabel + " (" + prefix + "B)"}
      aria-label={sidebarLabel}
      onClick={toggle}
    >
      {collapsed ? <PanelLeftIcon /> : <PanelLeftCloseIcon />}
    </Button>
  );
  return (
    <div className="group/sidebar-wrapper flex h-dvh min-h-0 w-full overflow-hidden bg-background text-foreground">
      {!collapsed && (
        <aside
          aria-label="サイドバー"
          style={{ width, maxWidth: "max(208px, 100vw - 640px)" }}
          className="relative flex h-full shrink-0 flex-col border-r border-sidebar-border bg-sidebar text-sidebar-foreground surface-grain"
        >
          <div className="relative flex h-[var(--workspace-topbar-height)] shrink-0 flex-row items-center gap-2 pl-(--workspace-controls-left) pr-3">
            {trigger}
            <span className="inline-flex min-w-0 flex-1 items-baseline gap-1 text-sm font-medium tracking-tight">
              th2code
            </span>
            <Button
              variant="ghost"
              size="icon-sm"
              aria-label="コマンドパレット"
              title={"コマンドパレット (" + prefix + "K)"}
              onClick={() => setOpen(true)}
            >
              <CommandIcon />
            </Button>
          </div>
          <Sidebar
            edit={edit}
            showArchived={showArchived}
            toggleArchived={toggleArchived}
            sessions={sessions}
            selectedId={selectedId}
            project={project}
            onNew={onNew}
            onSelect={props.onSelect}
            onProject={onProject}
            prefix={prefix}
          />
          <div
            data-sidebar="footer"
            className="flex flex-col gap-2 px-[var(--sidebar-content-inset)] pt-1 pb-[var(--sidebar-content-inset)]"
          >
            <div className="flex w-full min-w-0 flex-row items-center gap-1">
              <button
                type="button"
                className="flex h-8 min-w-0 flex-1 cursor-pointer items-center gap-(--sidebar-control-gap) rounded-(--control-radius) px-(--sidebar-row-content-inset) py-1.5 text-sm hover:bg-sidebar-row-hover focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
                onClick={onSettings}
                title={"設定 (" + prefix + ",)"}
              >
                <SettingsIcon className="size-4 text-(--sidebar-icon-color)" />
                設定
              </button>
              <Button
                variant="ghost"
                size="icon"
                aria-label="ツール"
                title="ツール"
                onClick={onTools}
              >
                <PanelsTopLeftIcon />
              </Button>
              <Button
                variant="ghost"
                size="icon"
                aria-label={themeLabel}
                title={themeLabel}
                onClick={theme}
              >
                {dark ? <SunIcon /> : <MoonIcon />}
              </Button>
            </div>
          </div>
          <SidebarRail width={width} onWidth={setWidth} />
        </aside>
      )}
      <main className="relative flex min-h-0 min-w-0 w-full flex-1 flex-col bg-background surface-grain">
        <header className="flex h-[var(--workspace-topbar-height)] shrink-0 items-center gap-3 pl-(--workspace-gutter-start) pr-(--workspace-gutter-end)">
          {collapsed && trigger}
          <div className="flex min-w-0 flex-1 items-center gap-2 sm:gap-3">
            <WorkspaceBreadcrumb
              ariaLabel="スレッドの場所"
              className="flex-1 overflow-clip [overflow-clip-margin:2px]"
            >
              <WorkspaceBreadcrumbItem className="max-w-[40%]">
                <button
                  type="button"
                  onClick={onProject}
                  title={path || "プロジェクトを選択"}
                  className="inline-flex min-w-0 max-w-full cursor-pointer items-center gap-1.5 rounded-sm text-muted-foreground transition-colors hover:text-foreground focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
                >
                  <FolderIcon className="size-3.5 shrink-0" />
                  <WorkspaceBreadcrumbText>{projectName(path)}</WorkspaceBreadcrumbText>
                </button>
              </WorkspaceBreadcrumbItem>
              <WorkspaceBreadcrumbSeparator />
              <WorkspaceBreadcrumbItem current className="min-w-10 flex-1">
                <h2 className="min-w-0" dir="auto">
                  <WorkspaceBreadcrumbText title={active?.task}>
                    {active?.task || "新しいスレッド"}
                  </WorkspaceBreadcrumbText>
                </h2>
              </WorkspaceBreadcrumbItem>
            </WorkspaceBreadcrumb>
          </div>
          {actions}
        </header>
        <div className="flex min-h-0 min-w-0 flex-1 flex-col">{children}</div>
      </main>
      <RecentThreadSwitcher sessions={sessions} selectedId={selectedId} onSelect={props.onSelect} />
      {open && (
        <CommandPalette
          commands={commands}
          sessions={sessions}
          onSelect={props.onSelect}
          prefix={prefix}
          close={() => setOpen(false)}
        />
      )}
    </div>
  );
}
