import { sortScopedProjectsForSidebar } from "../components/Sidebar.logic";
import {
  useAllEnvironmentShellsBootstrapped,
  useProjects,
  useVisibleThreadShells,
} from "../state/entities";
import { useConnectedEnvironmentIds, usePrimaryEnvironment } from "../state/environments";
import { expectsPrimaryEnvironment, useEnvironmentShellHasSnapshot } from "../state/shell";

export function useHomeProject() {
  const projects = useProjects();
  const threads = useVisibleThreadShells();
  const bootstrapped = useAllEnvironmentShellsBootstrapped();
  const primary = usePrimaryEnvironment();
  const primaryHasSnapshot = useEnvironmentShellHasSnapshot(primary?.environmentId ?? null);
  const connected = useConnectedEnvironmentIds();
  const phase = primary?.connection.phase ?? "available";
  const starting = phase === "available" || phase === "connecting";
  const waitingForPrimary =
    !bootstrapped &&
    !primaryHasSnapshot &&
    (starting || phase === "connected") &&
    expectsPrimaryEnvironment();

  // The sidebar only needs to sort the projects when home is clicked.
  function getHomeProject() {
    const recentProjects = sortScopedProjectsForSidebar(
      projects.filter((project) => project.archivedAt == null),
      threads,
      "updated_at",
    );
    // Keep the primary's cached projects usable while it connects. If every
    // machine is offline, preserve the existing recency order.
    const availableProject = recentProjects.find(
      (project) =>
        connected.includes(project.environmentId) ||
        (starting && project.environmentId === primary?.environmentId),
    );
    return availableProject ?? recentProjects[0] ?? null;
  }

  return { bootstrapped, waitingForPrimary, getHomeProject };
}
