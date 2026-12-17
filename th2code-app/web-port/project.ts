import { useEffect } from "react";
import { scopeProjectRef } from "@t3tools/client-runtime/environment";
import { toastManager } from "~/components/ui/toast";
import { readProjects } from "~/state/entities";
import type { Bridge, State } from "../contract";

const bridge = () => (window as Window & { th2: Bridge }).th2;
function publish(state: State) {
  window.dispatchEvent(new CustomEvent("th2:state", { detail: state }));
}

let choosing = false;

export async function addLocalProject(
  errorTitle: string,
  open?: (project: ReturnType<typeof readProjects>[number]) => unknown,
) {
  if (choosing) return;
  choosing = true;
  try {
    const state = await bridge().send({ type: "project" });
    if (state.projectCancelled || !state.project) return;
    publish(state);
    if (open) {
      const project = readProjects().find(
        (p) => p.environmentId === "th2-local" && p.workspaceRoot === state.project,
      );
      if (!project) throw Error(errorTitle);
      await open(project);
    }
  } catch {
    toastManager.add({ type: "error", title: errorTitle });
  } finally {
    choosing = false;
  }
}

export function openLocalDraft(open: (ref: ReturnType<typeof scopeProjectRef>) => unknown) {
  return (project: ReturnType<typeof readProjects>[number]) =>
    open(scopeProjectRef(project.environmentId, project.id));
}

export async function selectLocalProject(path: string) {
  const state = await bridge().send({ type: "selectProject", path });
  if (state.project !== path) throw Error("プロジェクトを切り替えられませんでした。");
  publish(state);
}

export function useLocalProject(path?: string) {
  useEffect(() => {
    if (!path) return;
    void selectLocalProject(path).catch(() => {
      toastManager.add({ type: "error", title: "プロジェクトを切り替えられませんでした。" });
    });
  }, [path]);
}
