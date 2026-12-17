import type { EnvironmentId, OrchestrationV2ShellSnapshot } from "@t3tools/contracts";
import { Atom } from "effect/reactivity";
import type { Bridge, State } from "../contract";
import { projectFor } from "./state/projection";

// The session projection only knows the current folder and folders with threads.
const folders = Atom.make((get): ReturnType<typeof projectFor>[] => {
  let current = true;
  let previous: string[] = [];
  const update = ({ projects }: State) => {
    if (
      !projects ||
      (projects.length === previous.length && projects.every((path, i) => path === previous[i]))
    )
      return;
    previous = projects;
    const now = new Date().toISOString();
    get.setSelf(projects.map((path) => projectFor(path, now)));
  };
  const changed = (event: Event) => {
    current = false;
    update((event as CustomEvent<State>).detail);
  };
  window.addEventListener("th2:state", changed);
  get.addFinalizer(() => {
    current = false;
    window.removeEventListener("th2:state", changed);
  });
  const bridge = (window as Window & { th2?: Bridge }).th2;
  void bridge?.send({ type: "state" }).then(
    (state) => {
      if (current) update(state);
    },
    () => {},
  );
  return [];
});

export function withLocalProjects(
  snapshot: (id: EnvironmentId) => Atom.Atom<OrchestrationV2ShellSnapshot | null>,
) {
  return Atom.family((id: EnvironmentId) =>
    Atom.make((get) => {
      const shell = get(snapshot(id));
      if (!shell || id !== "th2-local") return shell;
      const paths = new Set(shell.projects.map((p) => p.workspaceRoot));
      const extra = get(folders).filter((p) => !paths.has(p.workspaceRoot));
      return extra.length ? { ...shell, projects: [...shell.projects, ...extra] } : shell;
    }),
  );
}
