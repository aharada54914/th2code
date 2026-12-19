import * as NodeURL from "node:url";

const { fileURLToPath } = NodeURL;

const components = "/apps/web/src/components/";
const adapter = JSON.stringify(fileURLToPath(new URL("./project.ts", import.meta.url)));
const catalog = JSON.stringify(fileURLToPath(new URL("./project.catalog.ts", import.meta.url)));

export function projectSource(path, source) {
  function replace(from, to) {
    if (source.split(from).length !== 2)
      throw Error(`Unexpected project handler in ${path}: ${from}`);
    source = source.replace(from, () => to);
  }
  if (path.endsWith("/apps/web/src/state/shell.ts")) {
    const base = "createEnvironmentSnapshotAtom(environmentShell.stateAtom)";
    replace(base, `withLocalProjects(${base})`);
    return `import { withLocalProjects } from ${catalog};\n${source}`;
  }
  if (!path.includes(components)) return source;
  const file = path.split(components).at(-1);
  if (file === "ChatView.tsx") {
    const anchor = "const activeProject = useProject(activeProjectRef);";
    replace(
      anchor,
      anchor +
        `
  useLocalProject(activeProject?.environmentId === "th2-local" && !activeProject.isScratch
    ? activeProject.workspaceRoot : undefined);`,
    );
    return `import { useLocalProject } from ${adapter};\n${source}`;
  }
  if (file === "chat/useComposerSend.ts") {
    const send = "const id = await sendLocal({";
    replace(
      send,
      `await selectLocalProject(activeProject.workspaceRoot);
      if (!current()) return;
      ${send}`,
    );
    return `import { selectLocalProject } from ${adapter};\n${source}`;
  }

  const title = "gt`Failed to add project`";
  const handler = 'openCommandPalette({ open: "add-project" })';
  const add = `addLocalProject(${title}, openLocalDraft(handleNewThread))`;
  switch (file) {
    case "CommandPalette.tsx":
      for (const flow of ["openNewProjectFlow", "openAddProjectFlow"]) {
        const indent = flow === "openNewProjectFlow" ? "      " : "    ";
        replace(
          `keepOpen: true,
${indent}run: async () => {
${indent}  ${flow}();
${indent}}`,
          `run: async () => { await ${add}; }`,
        );
      }
      // WSL browsing requires an upstream environment.
      const wsl = source.indexOf("  if (wslAddProjectEnvironmentOption) {");
      const end = source.indexOf("  actionItems.push(changeThemeItem);", wsl);
      if (wsl < 0 || end < wsl) throw Error("Unexpected WSL project action");
      const client = JSON.stringify(
        fileURLToPath(new URL("./workspaceClient.ts", import.meta.url)),
      );
      source = `import {openDevelopment} from ${client};
${source.slice(0, wsl)}
  actionItems.push({
    kind:"action", value:"action:development",
    searchTerms:["development","terminal","skills","git","MCP","開発ツール"],
    title:"開発ツール",icon:<FolderGit2Icon className={ITEM_ICON_CLASS}/>,
    run:async()=>{openDevelopment()}
  });
${source.slice(end)}`;
      break;
    case "Sidebar.tsx":
      replace(handler, `void ${add}`);
      replace(
        "onSetProjectScopeKeys={setProjectScopeKeys}",
        `onSetProjectScopeKeys={(keys) => {
                    setProjectScopeKeys(keys);
                    const group = scopeGroups.find(group => group.projectKey === keys[0]);
                    if (group) startThreadInProjectFolder(group);
                  }}`,
      );
      break;
    case "chat/DraftHeroHeadline.tsx":
      replace(
        'openCommandPalette({ open: "add-project", draftId })',
        `void addLocalProject(${title}, selectProject)`,
      );
      break;
    case "NoProjectsHero.tsx":
    case "settings/ProjectsSettings.tsx":
    case "pullRequest/PullRequestListEmptyState.tsx":
      replace(handler, `void addLocalProject(${title})`);
      break;
    default:
      return source;
  }
  return `import { addLocalProject, openLocalDraft } from ${adapter};\n${source}`;
}
