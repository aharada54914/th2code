import * as NodeURL from "node:url";

const { fileURLToPath } = NodeURL;

const adapter = JSON.stringify(fileURLToPath(new URL("./archive.ts", import.meta.url)));

export function archiveSource(path, source) {
  function replace(from, to) {
    if (source.split(from).length !== 2)
      throw Error(`Unexpected archive source in ${path}: ${from}`);
    source = source.replace(from, () => to);
  }

  if (path.endsWith("/web-port/session.ts")) {
    replace(
      "for (const session of state.sessions) {",
      "const archive = readArchive();\nfor (const session of state.sessions) {",
    );
    replace(
      "const key = JSON.stringify([",
      "const time = archive.get(session.id);\nconst key = JSON.stringify([time,",
    );
    replace(
      "const publish =",
      `const archivedAt = archiveDate(time);
      const publish =`,
    );
    replace(
      "{ ...projection, key, publish }",
      `{
      shell: { ...projection.shell, archivedAt },
      data: { ...projection.data, thread: { ...projection.data.thread, archivedAt } },
      key, publish,
    }`,
    );
    replace(
      "threads: [...details.values()].map((d) => d.shell),",
      "threads: [...details.values()].map((d) => d.shell).filter(t => !t.archivedAt),",
    );
    replace(
      "archivedThreads: [],",
      "archivedThreads: [...details.values()].map((d) => d.shell).filter(t => t.archivedAt),",
    );
    return `import { readArchive, archiveDate } from ${adapter};\n${source}`;
  }
  if (path.endsWith("/apps/web/src/lib/archivedThreadsState.ts")) {
    replace(
      'import { orchestrationEnvironment } from "../state/orchestration";',
      `import { archivedSnapshotAtom } from ${adapter};`,
    );
    replace(
      `function archivedSnapshotAtom(environmentId: EnvironmentId) {
  return orchestrationEnvironment.archivedShellSnapshot({
    environmentId,
    input: {},
  });
}`,
      "",
    );
  }
  if (path.endsWith("/apps/web/src/hooks/useThreadActions.ts")) {
    for (const action of ["archive", "unarchive"]) {
      replace(
        `const ${action}ThreadMutation = useOrchestrationCommand(threadEnvironment.${action}, {
    reportFailure: false,
  });`,
        `const ${action}ThreadMutation = (target: Parameters<typeof setArchived>[0]) =>
      settlePromise(() => setArchived(target, ${action === "archive"}));`,
      );
    }
    replace(
      `const loadArchivedShellSnapshot = useAtomQueryRunner(
    orchestrationEnvironment.archivedShellSnapshot,
    {
      reportFailure: false,
      refresh: true,
    },
  );`,
      `const loadArchivedShellSnapshot = async ({ environmentId }: { environmentId: ScopedThreadRef["environmentId"]; input: unknown }) =>
    appAtomRegistry.get(archivedSnapshotAtom(environmentId));`,
    );
    replace(
      "const archivedThread = liveResolved === null ? readArchivedThreadShell(target) : null;",
      `const archivedThread = liveResolved === null ? readArchivedThreadShell(target) : null;
    if (archivedThread) return settlePromise(async () => { throw Error("アーカイブ済みのセッションは削除できません。"); });`,
    );
    return `import { setArchived, archivedSnapshotAtom } from ${adapter};\n${source}`;
  }
  return source;
}
