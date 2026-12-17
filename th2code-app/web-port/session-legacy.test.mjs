import * as NodeAssert from "node:assert/strict";
import * as NodeFS from "node:fs";
import * as NodeTest from "node:test";
import { transformSync } from "esbuild";

const assert = NodeAssert.default;
const { readFileSync } = NodeFS;
const test = NodeTest.default;

const source = readFileSync(new URL("./session.ts", import.meta.url), "utf8");
const { code } = transformSync(source, { loader: "ts", format: "cjs" });

async function mount(initial) {
  const window = Object.assign(new EventTarget(), {
    th2: { send: async () => initial },
    setTimeout: () => 0,
  });
  const shell = {};
  const threads = new Map();
  const identity = (value) => value;
  const atom = () => ({});
  const modules = {
    "@t3tools/contracts": { EnvironmentId: { make: identity } },
    "@t3tools/client-runtime/connection": { PrimaryConnectionTarget: class {} },
    "@t3tools/client-runtime/state/runtime": {},
    "@t3tools/client-runtime/state/shell": { EMPTY_SHELL_STATE: { generation: 0 } },
    "@t3tools/client-runtime/state/threads": { EMPTY_ENVIRONMENT_THREAD_STATE: {} },
    "effect/DateTime": { makeUnsafe: identity, formatIso: String },
    "effect/Option": { none: () => null, some: identity },
    "effect/reactivity": { AsyncResult: { success: identity }, Atom: { batch: (f) => f() } },
    "~/connection/catalog": { environmentCatalog: { stateAtom: atom, catalogAtom: atom() } },
    "~/rpc/atomRegistry": { appAtomRegistry: { refresh() {} } },
    "~/state/server": { serverEnvironment: { configValueAtom: atom } },
    "~/state/session": { environmentSession: { sessionStateAtom: atom } },
    "~/state/shell": { environmentShell: { stateAtom: () => shell } },
    "~/state/threads": {
      environmentThreadStateAtom(_, id) {
        if (!threads.has(id)) threads.set(id, atom());
        return threads.get(id);
      },
    },
    "./preferences": { bindLocalPreferences: identity },
    "./state/config": { localConfig: atom },
    "./threadPlacement": { readPlacement: () => null },
    "./state/projection": {
      projectFor: (path) => ({ id: "id:" + path, workspaceRoot: path }),
      projectSession: ({ id }, projectId, events) => ({ shell: { id, projectId }, data: events }),
    },
  };
  const mod = {};
  const load = new Function("module", "require", "window", "localStorage", code);
  load(mod, (name) => modules[name], window, { getItem: () => null });
  await mod.exports.startLocalSession();
  return {
    snapshot: () => shell.read().snapshot,
    threads,
    update: (detail) => window.dispatchEvent(new CustomEvent("th2:state", { detail })),
  };
}

const state = {
  project: "/a",
  projects: ["/a", "/b"],
  sessions: [{ id: "b", project: "/b" }],
  events: [{ sessionId: "b", seq: 1, text: "private" }],
  asks: [],
};

test("unowned legacy rows never inherit the selected folder or interrupt valid threads", async () => {
  const initial = {
    ...state,
    projects: undefined,
    sessions: [
      ...state.sessions,
      { id: "empty", project: "" },
      { id: "missing" },
      { id: "blank", project: " " },
    ],
  };
  const { snapshot, threads, update } = await mount(initial);
  assert.deepEqual(snapshot().threads, [{ id: "b", projectId: "id:/b" }]);
  assert.deepEqual([...threads.keys()], ["b"]);
  const before = snapshot();
  update(initial);
  assert.equal(snapshot(), before);
});

test("catalog removal clears cached details and restoration uses only the original project", async () => {
  const { snapshot, threads, update } = await mount(state);
  assert.deepEqual(threads.get("b").read().data, state.events);
  update({ ...state, projects: ["/a"] });
  assert.deepEqual(snapshot().threads, []);
  assert.deepEqual(
    snapshot().projects.map((p) => p.workspaceRoot),
    ["/a"],
  );
  assert.deepEqual(threads.get("b").read(), { status: "deleted" });
  update({ ...state, project: "/b", projects: [] });
  assert.deepEqual(snapshot().threads, []);
  assert.deepEqual(snapshot().projects, []);
  update(state);
  assert.deepEqual(snapshot().threads, [{ id: "b", projectId: "id:/b" }]);
});
