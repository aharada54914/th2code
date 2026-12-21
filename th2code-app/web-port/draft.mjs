import * as NodeURL from "node:url";

const { fileURLToPath } = NodeURL;

const session = JSON.stringify(fileURLToPath(new URL("./session.ts", import.meta.url)));

export function draftSource(path, source) {
  if (path.endsWith("/apps/web/src/state/threads.ts")) {
    const adapter = JSON.stringify(fileURLToPath(new URL("./threadPlacement.ts", import.meta.url)));
    const start = "export const threadEnvironment = createThreadEnvironmentAtoms(";
    const end = "  environmentShell.commandHistoryAtom,\n);";
    if (source.split(start).length !== 2 || source.split(end).length !== 2) {
      throw new Error(`Unexpected thread commands in ${path}`);
    }
    return (
      `import { localThreadCommands } from ${adapter};\n` +
      source
        .replace(start, "const upstreamThreadEnvironment = createThreadEnvironmentAtoms(")
        .replace(
          end,
          end +
            "\nexport const threadEnvironment = { ...upstreamThreadEnvironment, ...localThreadCommands };",
        )
    );
  }
  if (
    path.endsWith("/apps/web/src/components/Sidebar.tsx") ||
    path.endsWith("/apps/web/src/components/chat/ChatHeader.tsx")
  ) {
    const mutation = `const updateThreadMetadata = useOrchestrationCommand(threadEnvironment.updateMetadata, {
    reportFailure: false,
  });`;
    if (source.split(mutation).length !== 2 || source.split("updateThreadMetadata(").length !== 2) {
      throw new Error(`Unexpected rename handler in ${path}`);
    }
    return (
      `import { renameLocalThread as updateThreadMetadata } from ${session};\n` +
      source.replace(mutation, "")
    );
  }
  if (path.endsWith("/apps/web/src/hooks/useHomeProject.ts")) {
    // The host accepts sends only for its selected project, even with newer history elsewhere.
    const fallback = "availableProject ?? recentProjects[0] ?? null";
    const anchor = "function getHomeProject() {";
    if (source.split(`return ${fallback};`).length !== 2 || source.split(anchor).length !== 2) {
      throw new Error(`Unexpected draft landing in ${path}`);
    }
    return (
      `import { useServerConfigs } from "~/state/entities";\n` +
      source
        .replace(
          anchor,
          `const configs = useServerConfigs();
  ${anchor}`,
        )
        .replace(
          `return ${fallback};`,
          `const selectedProject = recentProjects.find(
      project => project.workspaceRoot === configs.get(project.environmentId)?.cwd,
    );
    return selectedProject ?? ${fallback};`,
        )
    );
  }
  if (!path.endsWith("/apps/web/src/components/ChatView.tsx")) return source;

  // esbuild skips React Compiler. useWorktreeSetup detects route changes by reference.
  const ref = "const routeThreadRef = scopeThreadRef(environmentId, threadId);";
  if (source.split(ref).length !== 2) {
    throw new Error(`Unexpected routeThreadRef declaration in ${path}`);
  }
  return (
    'import { useMemo } from "react";\n' +
    source.replace(
      ref,
      "const routeThreadRef = useMemo(() => scopeThreadRef(environmentId, threadId), [environmentId, threadId]);",
    )
  );
}
