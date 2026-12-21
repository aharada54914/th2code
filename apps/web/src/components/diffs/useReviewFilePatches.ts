import { RegistryContext, useAtomValue } from "@effect/atom-react";
import type { FileDiffMetadata } from "@pierre/diffs";
import type {
  EnvironmentId,
  ReviewDiffPreviewInput,
  ReviewDiffPreviewSource,
} from "@t3tools/contracts";
import * as Option from "effect/Option";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import * as Atom from "effect/reactivity/Atom";
import { useContext, useState } from "react";
import { useStableCallback } from "~/hooks/useStableCallback";
import { getRenderablePatch, resolveFileDiffPath, type RenderablePatch } from "~/lib/diffRendering";
import { reviewEnvironment } from "~/state/review";

const filePathCollator = new Intl.Collator(undefined, {
  numeric: true,
  sensitivity: "base",
});
const INITIAL_FILE_COUNT = 4;

export function useReviewFilePatches({
  enabled = true,
  environmentId,
  cwd,
  source,
  baseRef,
  ignoreWhitespace,
  theme,
  previewInput,
  preview,
}: {
  enabled?: boolean;
  environmentId: EnvironmentId | undefined;
  cwd: string | undefined;
  source: ReviewDiffPreviewSource | null;
  baseRef: string | null;
  ignoreWhitespace: boolean;
  theme: "light" | "dark";
  /** The preview the file list came from; a newer revision of it refreshes loaded patches. */
  previewInput: ReviewDiffPreviewInput | undefined;
  preview: RenderablePatch | null;
}) {
  const registry = useContext(RegistryContext);
  const scope = JSON.stringify([
    environmentId,
    cwd,
    source?.kind,
    source?.baseRef,
    source?.headRef,
    baseRef,
    ignoreWhitespace,
  ]);
  const files = sortedReviewFiles(source);
  const automaticPaths = files.slice(0, INITIAL_FILE_COUNT).map((file) => file.path);
  const [requested, setRequested] = useState(() => ({ scope, paths: automaticPaths }));
  const previousPaths = requested.scope === scope ? requested.paths : [];
  const requestedPaths = new Set([...previousPaths, ...automaticPaths]);
  if (requested.scope !== scope || requestedPaths.size !== previousPaths.length) {
    setRequested({ scope, paths: [...requestedPaths] });
  }
  const queryAt = (index: number) => {
    const file = files[index];
    if (!enabled || !environmentId || !cwd || !source || !file) return null;
    const target: ReviewPatchTarget = {
      environmentId,
      input: {
        cacheKey: scope,
        ...(previewInput ? { preview: previewInput } : {}),
        request: {
          cwd,
          ...(baseRef ? { baseRef } : {}),
          ...(source.kind === "commit" ? { commitSha: source.id } : {}),
          ...(source.mergeBase ? { mergeBase: source.mergeBase } : {}),
          ignoreWhitespace,
          file: {
            path: file.path,
            previousPath: file.previousPath,
            ...(file.changeType ? { changeType: file.changeType } : {}),
            sourceKind: source.kind,
          },
        },
      },
    };
    return { index, target, query: reviewEnvironment.diffFilePatch(target) };
  };
  const queries = files.flatMap((file, index) => {
    const query = requestedPaths.has(file.path) ? queryAt(index) : null;
    return query ? [query] : [];
  });
  const queriedPatchesAtom = reviewPatchesAtom(
    JSON.stringify([theme, queries.map(({ index, target }) => [index, target])]),
  );
  const livePatches = useAtomValue(queriedPatchesAtom);
  const [retainedPatches, setRetainedPatches] = useState<{
    readonly scope: string;
    readonly patches: typeof livePatches;
  } | null>(null);
  if (
    enabled &&
    source !== null &&
    (retainedPatches?.scope !== scope || retainedPatches.patches !== livePatches)
  ) {
    setRetainedPatches({ scope, patches: livePatches });
  } else if (retainedPatches !== null && (source === null || retainedPatches.scope !== scope)) {
    setRetainedPatches(null);
  }
  const patches =
    !enabled && source !== null && retainedPatches?.scope === scope
      ? retainedPatches.patches
      : livePatches;
  const retry = useStableCallback((path: string) => {
    const files = sortedReviewFiles(source);
    const query = queries.find(({ index }) => files[index]?.path === path)?.query;
    if (query) registry.refresh(query);
  });
  const pendingIndex = files.findIndex((_, index) => {
    const patch = patches.get(index);
    return !patch || patch._tag === "Initial";
  });
  const settledFileCount = source
    ? pendingIndex < 0
      ? files.length
      : pendingIndex
    : preview?.kind === "files"
      ? preview.files.length
      : 0;
  const requestFiles = (indices: number[]) =>
    setRequested((current) => {
      const previous = current.scope === scope ? current.paths : [];
      const known = new Set(previous);
      const added = indices.flatMap((index) => {
        const path = files[index]?.path;
        return path !== undefined && !known.has(path) ? [path] : [];
      });
      return added.length === 0 ? current : { scope, paths: [...previous, ...added] };
    });
  // The first unsettled file already requested means a batch is in flight; wait for it.
  const loadBatch = (restoring: boolean) => {
    if (!enabled || !source || queries.some(({ index }) => index === settledFileCount)) return;
    let end = settledFileCount;
    if (restoring) {
      // Double the settled prefix on synchronous restores. Reading an absent atom would
      // start a request, so check membership before inspecting its result.
      const nodes = registry.getNodes();
      const limit = Math.min(files.length, settledFileCount * 2);
      while (end < limit) {
        const entry = queryAt(end);
        if (!entry || !nodes.has(entry.query) || registry.get(entry.query)._tag === "Initial")
          break;
        end++;
      }
      if (end < limit && !requestedPaths.has(files[end]!.path)) {
        end = Math.min(limit, end + INITIAL_FILE_COUNT);
      }
    } else {
      end = Math.min(files.length, end + INITIAL_FILE_COUNT);
    }
    requestFiles(
      Array.from({ length: end - settledFileCount }, (_, index) => settledFileCount + index),
    );
  };
  const loadNextFiles = useStableCallback(() => loadBatch(false));
  const restoreNextFiles = useStableCallback(() => loadBatch(true));
  const requestFile = useStableCallback((path: string) => {
    requestFiles([files.findIndex((file) => file.path === path)]);
  });
  const renderableFiles = source
    ? files.flatMap((file, index): FileDiffMetadata[] => {
        const result = patches.get(index);
        const value = result && Option.getOrUndefined(AsyncResult.value(result));
        if (value?.patch?.kind === "files") {
          const loaded = value.patch.files.filter(
            (candidate) => resolveFileDiffPath(candidate) === file.path,
          );
          if (loaded.length > 0) return loaded;
        }
        return [
          {
            name: file.path,
            ...(file.previousPath ? { prevName: file.previousPath } : {}),
            type: file.changeType ?? (file.previousPath ? "rename-changed" : "change"),
            hunks: [],
            additionLines: [],
            deletionLines: [],
            additionCharacterCount: 0,
            deletionCharacterCount: 0,
            splitLineCount: 0,
            unifiedLineCount: 0,
            isPartial: true,
            cacheKey: `${scope}:${file.path}:pending`,
          },
        ];
      })
    : (preview?.kind === "files" ? preview.files : []).toSorted((a, b) =>
        filePathCollator.compare(resolveFileDiffPath(a), resolveFileDiffPath(b)),
      );
  const fileStates = new Map(
    files.map((file, index) => {
      const patch = patches.get(index);
      return [
        file.path,
        {
          error:
            patch?._tag === "Failure" ||
            (patch?._tag === "Success" &&
              (patch.value.patch?.kind !== "files" ||
                !patch.value.patch.files.some(
                  (candidate) => resolveFileDiffPath(candidate) === file.path,
                ))),
          truncated: patch?._tag === "Success" && patch.value.source.truncated,
        },
      ] as const;
    }),
  );
  return {
    fileStates,
    isPending:
      enabled &&
      [...livePatches.values()].some((patch) => patch._tag === "Initial" || patch.waiting),
    retry,
    requestFile,
    renderableFiles,
    remainingFileCount: source ? files.length - settledFileCount : 0,
    loadNextFiles,
    restoreNextFiles,
  };
}

function sortedReviewFiles(source: ReviewDiffPreviewSource | null) {
  return source?.files?.toSorted((a, b) => filePathCollator.compare(a.path, b.path)) ?? [];
}

type ReviewPatchTarget = Parameters<typeof reviewEnvironment.diffFilePatch>[0];

const parsedPatchAtom = Atom.family((key: string) => {
  const [theme, target] = JSON.parse(key) as ["light" | "dark", ReviewPatchTarget];
  return Atom.map(reviewEnvironment.diffFilePatch(target), (result) =>
    AsyncResult.map(result, (source) => {
      let patch = getRenderablePatch(source.diff, `diff-panel:${theme}`, {
        compactPartialHunkOffsets: true,
      });
      if (patch?.kind === "files" && patch.files.length === 1 && source.files?.length === 1) {
        const stat = source.files[0]!;
        const file = { ...patch.files[0]!, name: stat.path };
        if (stat.previousPath !== null) file.prevName = stat.previousPath;
        else delete file.prevName;
        patch = { ...patch, files: [file] };
      }
      return { source, patch };
    }),
  );
});

const reviewPatchesAtom = Atom.family((key: string) => {
  const [theme, entries] = JSON.parse(key) as [
    "light" | "dark",
    ReadonlyArray<readonly [number, ReviewPatchTarget]>,
  ];
  const parsed = entries.map(
    ([index, target]) => [index, parsedPatchAtom(JSON.stringify([theme, target]))] as const,
  );
  return Atom.make((get) => new Map(parsed.map(([index, atom]) => [index, get(atom)])));
});
