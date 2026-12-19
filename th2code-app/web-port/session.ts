import {
  AVAILABLE_CONNECTION_STATE,
  PrimaryConnectionTarget,
} from "@t3tools/client-runtime/connection";
import { settlePromise } from "@t3tools/client-runtime/state/runtime";
import { EMPTY_SHELL_STATE, type EnvironmentShellState } from "@t3tools/client-runtime/state/shell";
import {
  EMPTY_ENVIRONMENT_THREAD_STATE,
  type EnvironmentThreadState,
} from "@t3tools/client-runtime/state/threads";
import {
  AuthOrchestrationOperateScope,
  AuthOrchestrationReadScope,
  type AuthSessionState,
  EnvironmentId,
  type OrchestrationV2ShellSnapshot,
} from "@t3tools/contracts";
import * as DateTime from "effect/DateTime";
import * as Option from "effect/Option";
import { AsyncResult, Atom } from "effect/reactivity";
import { environmentCatalog } from "~/connection/catalog";
import { appAtomRegistry } from "~/rpc/atomRegistry";
import { serverEnvironment } from "~/state/server";
import { environmentSession } from "~/state/session";
import { environmentShell } from "~/state/shell";
import { environmentThreadStateAtom } from "~/state/threads";
import type { Bridge, Event as LocalEvent, State } from "../contract";
import { bindLocalPreferences } from "./preferences";
import { localConfig } from "./state/config";
import { projectFor, projectSession } from "./state/projection";
import { readPlacement } from "./threadPlacement";

export const localEnvironmentId = EnvironmentId.make("th2-local");

const titleKey = (id: string) => "th2code.thread-title.v1:" + id;

function readTitle(id: string) {
  try {
    return localStorage.getItem(titleKey(id))?.trim() || undefined;
  } catch {
    return undefined;
  }
}

export function renameLocalThread(target: {
  environmentId: EnvironmentId;
  input: { threadId: string; title: string };
}) {
  return settlePromise(async () => {
    const { threadId, title } = target.input;
    const bridge = (window as Window & { th2?: Bridge }).th2;
    if (!bridge || target.environmentId !== localEnvironmentId || !title.trim())
      throw Error("Invalid local thread");
    const state = await bridge.send({ type: "state" });
    if (!state.sessions.some((session) => session.id === threadId))
      throw Error("Unknown local thread");
    localStorage.setItem(titleKey(threadId), title.trim());
    window.dispatchEvent(new CustomEvent("th2:state", { detail: state }));
  });
}

// The web selectors already hold these atom identities. Replace their stream readers
// before the router mounts so even a remount cannot acquire a transport.
function localSource<A>(atom: Atom.Atom<A>, initial: A) {
  let current = initial;
  Object.assign(atom, { read: () => current, refresh: undefined });
  appAtomRegistry.refresh(atom);
  return (value: A) => {
    current = value;
    appAtomRegistry.refresh(atom);
  };
}

function connect() {
  const id = localEnvironmentId;
  const target = new PrimaryConnectionTarget({
    environmentId: id,
    label: "th2code",
    httpBaseUrl: "th2://local",
    wsBaseUrl: "th2://local",
  });
  const entry = { target, enabled: true, profile: Option.none() };
  const auth: AuthSessionState = {
    authenticated: true,
    auth: {
      policy: "desktop-managed-local",
      bootstrapMethods: [],
      sessionMethods: [],
      sessionCookieName: "th2-ipc",
    },
    permissions: [AuthOrchestrationReadScope, AuthOrchestrationOperateScope],
  };
  const setAuth = localSource(environmentSession.sessionStateAtom(id), AsyncResult.success(auth));
  const setConfig = bindLocalPreferences(localSource(serverEnvironment.configValueAtom(id), null));
  let configKey = "";
  const connection = {
    ...AVAILABLE_CONNECTION_STATE,
    desired: true,
    phase: "connected" as const,
  };
  const setConnection = localSource(
    environmentCatalog.stateAtom(id),
    AsyncResult.success(connection),
  );
  const setShell = localSource(
    environmentShell.stateAtom(id),
    AsyncResult.success(EMPTY_SHELL_STATE),
  );
  localSource(
    environmentCatalog.catalogAtom,
    AsyncResult.success({
      isReady: true,
      entries: new Map([[id, entry]]),
    }),
  );

  type Detail = ReturnType<typeof projectSession> & {
    key: string;
    publish: (state: AsyncResult.AsyncResult<EnvironmentThreadState>) => void;
  };
  let details = new Map<string, Detail>();
  let projects = new Map<string, ReturnType<typeof projectFor>>();
  let shell: EnvironmentShellState = EMPTY_SHELL_STATE;
  let offline = false;
  let selectedProject: string | undefined;
  return {
    failed() {
      if (offline) return;
      offline = true;
      setAuth(AsyncResult.success({ ...auth, authenticated: false }));
      setConnection(AsyncResult.success({ ...connection, phase: "offline" }));
      setShell(
        AsyncResult.success({
          ...shell,
          status: "cached",
          error: Option.some("状態の取得に失敗しました"),
        }),
      );
    },
    apply(state: State) {
      const nextKey = JSON.stringify([
        state.project,
        state.models,
        state.health,
        state.localSkills,
        localStorage.getItem("th2code.keys.v1"),
        state.agyRunnable,
      ]);
      if (nextKey !== configKey) {
        setConfig(localConfig(state, id, auth.auth));
        configKey = nextKey;
      }
      const bySession = new Map<string, LocalEvent[]>();
      for (const event of state.events) {
        const list = bySession.get(event.sessionId);
        if (list) list.push(event);
        else bySession.set(event.sessionId, [event]);
      }
      // The bridge has sequence numbers but no dates. Keep first observation times across polls.
      const now = DateTime.makeUnsafe(Date.now());
      const nextProjects = new Map<string, ReturnType<typeof projectFor>>();
      const registered = state.projects && new Set(state.projects);
      for (const path of [state.project, ...state.sessions.map((s) => s.project)]) {
        if (!path?.trim() || (registered && !registered.has(path)) || nextProjects.has(path))
          continue;
        nextProjects.set(path, projects.get(path) ?? projectFor(path, DateTime.formatIso(now)));
      }
      const next = new Map<string, Detail>();
      const generation = shell.generation + 1;
      const approvals = new Set(state.asks.map((ask) => ask.sessionId));
      let changed =
        selectedProject !== state.project ||
        projects.size !== nextProjects.size ||
        [...nextProjects.keys()].some((path) => !projects.has(path));
      for (const session of state.sessions) {
        const project = nextProjects.get(session.project);
        if (!project) continue;
        const events = bySession.get(session.id) ?? [];
        const prior = details.get(session.id);
        // host/store.ts returns an append-only log ordered by rowid.
        const title = readTitle(session.id);
        const placement = readPlacement(session.id, events, approvals.has(session.id));
        const key = JSON.stringify([title, placement, session, events.length, events.at(-1)?.seq]);
        if (prior?.key === key) {
          next.set(session.id, prior);
          continue;
        }
        changed = true;
        const projection = projectSession(
          session,
          project.id,
          events,
          now,
          prior?.data,
          title,
          placement,
        );
        const publish =
          prior?.publish ??
          localSource(
            environmentThreadStateAtom(id, projection.shell.id),
            AsyncResult.success(EMPTY_ENVIRONMENT_THREAD_STATE),
          );
        next.set(session.id, { ...projection, key, publish });
      }
      if (!changed && details.size === next.size && !offline) return;
      Atom.batch(() => {
        if (offline) {
          setAuth(AsyncResult.success(auth));
          setConnection(AsyncResult.success(connection));
        }
        offline = false;
        for (const [key, detail] of details) {
          if (!next.has(key))
            detail.publish(
              AsyncResult.success({
                ...EMPTY_ENVIRONMENT_THREAD_STATE,
                status: "deleted",
              }),
            );
        }
        for (const [key, detail] of next) {
          if (details.get(key) !== detail)
            detail.publish(
              AsyncResult.success({
                ...EMPTY_ENVIRONMENT_THREAD_STATE,
                status: "live",
                data: Option.some(detail.data),
                sequence: generation,
              }),
            );
        }
        details = next;
        projects = nextProjects;
        selectedProject = state.project;
        const snapshot: OrchestrationV2ShellSnapshot = {
          schemaVersion: 2,
          snapshotSequence: generation,
          projects: [...projects.values()],
          threads: [...details.values()].map((d) => d.shell),
          archivedThreads: [],
        };
        shell = {
          ...EMPTY_SHELL_STATE,
          generation,
          status: "live",
          snapshot: Option.some(snapshot),
        };
        setShell(AsyncResult.success(shell));
      });
    },
  };
}

let starting: Promise<void> | undefined;
export async function startLocalSession(): Promise<void> {
  starting ??= start().catch((error) => {
    starting = undefined;
    throw error;
  });
  await starting;
}

async function start() {
  const bridge = (window as Window & { th2?: Bridge }).th2;
  if (!bridge) throw Error("デスクトップブリッジに接続できません。");
  const initial = await bridge.send({ type: "state" });
  const store = connect();
  store.apply(initial);
  let version = 0;
  let stopped = false;
  let timer: number;
  const onState = (event: Event) => {
    version++;
    store.apply((event as CustomEvent<State>).detail);
  };
  const poll = async () => {
    const before = version;
    try {
      const snapshot = await bridge.send({ type: "state" });
      if (!stopped && version === before) store.apply(snapshot);
    } catch {
      if (!stopped && version === before) store.failed();
    }
    if (!stopped) timer = window.setTimeout(poll, 1500);
  };
  window.addEventListener("th2:state", onState);
  timer = window.setTimeout(poll, 1500);
  window.addEventListener(
    "pagehide",
    () => {
      stopped = true;
      window.clearTimeout(timer);
      window.removeEventListener("th2:state", onState);
      starting = undefined;
    },
    { once: true },
  );
}
