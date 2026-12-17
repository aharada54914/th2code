import * as NodeAssert from "node:assert/strict";
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import * as NodeTest from "node:test";
import { transformSync } from "esbuild";
import { Store } from "../host/store.ts";
import { command } from "../host/engine.ts";
import { commandSource } from "./commands.mjs";
import { projectSource } from "./project.mjs";

const assert = NodeAssert.default;
const { mkdtempSync, readFileSync, rmSync } = NodeFS;
const { tmpdir } = NodeOS;
const { join } = NodePath;
const { test } = NodeTest;

test("legacy sessions and empty folders survive restart, only picked paths can be added", (t) => {
  const dir = mkdtempSync(join(tmpdir(), "th2-project-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const file = join(dir, "db");
  let store = new Store(file);
  for (const [id, project] of ["/a", "/b", "/a", ""].entries()) {
    store.open({ id: String(id), project, task: "", members: [], status: "succeeded" });
  }
  store.db.close();
  store = new Store(file);
  assert.deepEqual(store.projects(), ["/a", "/b"]);
  store.selectProject("/空", true);
  store.selectProject("/b");
  store.db.close();
  store = new Store(file);
  assert.deepEqual(store.projects(), ["/b", "/空", "/a"]);
  assert.throws(() => store.selectProject("/unknown"));
  assert.throws(() => command.parse({ type: "selectProject", path: "/unknown", picked: true }));
  assert.throws(() => command.parse({ type: "project", path: "/unknown" }));
  store.selectProject(command.parse({ type: "selectProject", path: "/空" }).path);
  assert.deepEqual(store.projects(), ["/空", "/b", "/a"]);
  store.db.close();
});

test("upstream add, draft, sidebar, palette, route and send handlers use local adapters", () => {
  for (const [file, expected] of Object.entries({
    "components/NoProjectsHero.tsx": "void addLocalProject(",
    "components/settings/ProjectsSettings.tsx": "void addLocalProject(",
    "components/pullRequest/PullRequestListEmptyState.tsx": "void addLocalProject(",
    "components/chat/DraftHeroHeadline.tsx": "Failed to add project`, selectProject)",
    "components/Sidebar.tsx": "if (group) startThreadInProjectFolder(group)",
    "components/CommandPalette.tsx": "await addLocalProject(",
    "components/ChatView.tsx": "useLocalProject(activeProject",
    "components/chat/useComposerSend.ts": "await selectLocalProject(activeProject.workspaceRoot)",
    "state/shell.ts": "withLocalProjects(createEnvironmentSnapshotAtom(",
  })) {
    const path = new URL("../../apps/web/src/" + file, import.meta.url);
    const source = projectSource(
      path.pathname,
      commandSource(path.pathname, readFileSync(path, "utf8")),
    );
    assert.ok(source.includes(expected), file);
    assert.doesNotMatch(
      source,
      /openCommandPalette\(\{ open: "add-project"|openAddProjectFlow\(\);|openNewProjectFlow\(\);/,
    );
    transformSync(source, { loader: file.endsWith("tsx") ? "tsx" : "ts" });
  }
});

test("picker cancellation leaves draft unchanged, success publishes before opening, switch fails closed", async () => {
  const events = [];
  const window = new EventTarget();
  let response = { project: "/old", projectCancelled: true };
  window.th2 = {
    send: async (request) => {
      events.push(request);
      return response;
    },
  };
  window.addEventListener("th2:state", (event) => events.push(event.detail.project));
  const source = readFileSync(new URL("./project.ts", import.meta.url), "utf8");
  const code = transformSync(source, { loader: "ts", format: "cjs" }).code;
  const module = {};
  const project = { environmentId: "th2-local", workspaceRoot: "/new" };
  const mocks = {
    "~/state/entities": { readProjects: () => [project] },
    "~/components/ui/toast": { toastManager: { add: assert.fail } },
    react: {},
    "@t3tools/client-runtime/environment": {},
  };
  Function("module", "require", "window", code)(module, (key) => mocks[key], window);
  const { addLocalProject, selectLocalProject } = module.exports;
  await addLocalProject("error", assert.fail);
  assert.deepEqual(events, [{ type: "project" }]);
  response = { project: "/new" };
  await addLocalProject("error", (target) => events.push(target));
  assert.deepEqual(events.slice(1), [{ type: "project" }, "/new", project]);
  await assert.rejects(selectLocalProject("/old"));
  assert.deepEqual(events.at(-1), { type: "selectProject", path: "/old" });
  response = { project: "/old" };
  await selectLocalProject("/old");
  assert.equal(events.at(-1), "/old");
});
