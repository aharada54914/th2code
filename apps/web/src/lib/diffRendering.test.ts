import { hydratePartialDiff } from "@pierre/diffs";
import { describe, expect, it } from "vite-plus/test";
import type { MessageResolver } from "../i18n/messages";
import { resolveDiffReviewPosition } from "../reviewCommentContext";
import {
  buildFileDiffContentVersion,
  buildFileDiffIdentityKey,
  getDiffLineStat,
  getRenderablePatch,
  getRenderablePatchSections,
  resolveFileDiffPath,
  resolveFileDiffPreviousPath,
} from "./diffRendering";

describe("getRenderablePatch", () => {
  it("hides indentation changes around inserted JSX without moving review lines", () => {
    const patch = [
      "diff --git a/item.tsx b/item.tsx",
      "--- a/item.tsx",
      "+++ b/item.tsx",
      "@@ -40,5 +40,7 @@",
      ' <ItemContent className="min-w-0">',
      "-  <ItemTitle>",
      '-    <h4 className="wrap-break-word">{name}</h4>',
      "-  </ItemTitle>",
      "+  {showName && (",
      "+    <ItemTitle>",
      '+      <h4 className="wrap-break-word">{name}</h4>',
      "+    </ItemTitle>",
      "+  )}",
      " </ItemContent>",
      "@@ -80 +82 @@",
      "-const value = 1;",
      "+const value = 2;",
    ].join("\n");
    const shown = getRenderablePatch(patch, "pr", { compactPartialHunkOffsets: true });
    const hidden = getRenderablePatch(patch, "pr", {
      compactPartialHunkOffsets: true,
      ignoreWhitespace: true,
    });
    expect(shown?.kind).toBe("files");
    expect(hidden?.kind).toBe("files");
    if (shown?.kind !== "files" || hidden?.kind !== "files") return;
    expect(getDiffLineStat(shown.files)).toEqual({ additions: 6, deletions: 4 });
    expect(getDiffLineStat(hidden.files)).toEqual({ additions: 3, deletions: 1 });
    const file = hidden.files[0]!;
    expect(file.additionLines).toEqual(shown.files[0]!.additionLines);
    expect(file.deletionLines).toEqual(shown.files[0]!.deletionLines);
    expect(file.cacheKey).not.toBe(shown.files[0]!.cacheKey);
    expect(resolveDiffReviewPosition(hidden.sourceFiles[0]!, 43, "additions")).toEqual({
      kind: "added",
      newLine: 43,
    });
    expect(resolveDiffReviewPosition(hidden.sourceFiles[0]!, 42, "deletions")).toEqual({
      kind: "deleted",
      oldLine: 42,
    });
    expect(file.hunks[0]?.hunkContent).toContainEqual({
      type: "context",
      lines: 3,
      additionLineIndex: 2,
      deletionLineIndex: 1,
    });
    expect(resolveDiffReviewPosition(file, 41, "additions")).toEqual({
      kind: "added",
      newLine: 41,
    });
    expect(resolveDiffReviewPosition(file, 43, "additions")).toEqual({
      kind: "context",
      oldLine: 42,
      newLine: 43,
      side: "right",
    });
    expect(resolveDiffReviewPosition(file, 42, "deletions")).toEqual({
      kind: "context",
      oldLine: 42,
      newLine: 43,
      side: "left",
    });
    expect(file.hunks[1]).toMatchObject({
      additionStart: 82,
      deletionStart: 80,
      splitLineStart: 7,
      unifiedLineStart: 7,
    });
    const prefix = "unchanged\n".repeat(39);
    const gap = "unchanged\n".repeat(35);
    const hydrated = hydratePartialDiff("clone", file, {
      oldFile: {
        name: file.name,
        contents: prefix + file.deletionLines.slice(0, 5).join("") + gap + "const value = 1;\n",
      },
      newFile: {
        name: file.name,
        contents: prefix + file.additionLines.slice(0, 7).join("") + gap + "const value = 2;\n",
      },
    });
    expect(getDiffLineStat([hydrated])).toEqual({ additions: 3, deletions: 1 });
    expect(resolveDiffReviewPosition(hydrated, 43, "additions")).toEqual(
      resolveDiffReviewPosition(file, 43, "additions"),
    );
  });

  it("retains every line of a large disjoint rewrite with repeated text", () => {
    const patch = [
      "--- a/file",
      "+++ b/file",
      "@@ -1,9000 +1,9000 @@",
      "-A\n".repeat(9000) + "+B\n".repeat(9000),
    ].join("\n");
    const result = getRenderablePatch(patch, "pr", { ignoreWhitespace: true });
    if (result?.kind !== "files") throw new Error("expected files");
    expect(result.files[0]!.hunks[0]).toMatchObject({
      additionLines: 9000,
      deletionLines: 9000,
      splitLineCount: 9000,
      unifiedLineCount: 18000,
      hunkContent: [
        {
          type: "change",
          additions: 9000,
          deletions: 9000,
          additionLineIndex: 0,
          deletionLineIndex: 0,
        },
      ],
    });
  });

  it("keeps the longer run as context when two large shared runs swap places", () => {
    const patch = [
      "--- a/file",
      "+++ b/file",
      "@@ -1,1000 +1,1000 @@",
      "-\uFEFFa\n".repeat(400) +
        "-a\n".repeat(600) +
        "+ a\n".repeat(600) +
        "+\uFEFFa\n".repeat(400),
    ].join("\n");
    const result = getRenderablePatch(patch, "pr", { ignoreWhitespace: true });
    if (result?.kind !== "files") throw new Error("expected files");
    expect(result.files[0]!.hunks[0]).toMatchObject({
      additionLines: 400,
      deletionLines: 400,
      splitLineCount: 1400,
      unifiedLineCount: 1400,
      hunkContent: [
        {
          type: "change",
          deletions: 400,
          additions: 0,
          deletionLineIndex: 0,
          additionLineIndex: 0,
        },
        { type: "context", lines: 600, deletionLineIndex: 400, additionLineIndex: 0 },
        {
          type: "change",
          deletions: 0,
          additions: 400,
          deletionLineIndex: 1000,
          additionLineIndex: 600,
        },
      ],
    });
  });

  it("keeps separate changes around identical normalized anchors in a large rewrite", () => {
    const patch = [
      "--- a/file",
      "+++ b/file",
      "@@ -1,5000 +1,5000 @@",
      ("-a\n".repeat(99) + "-anchor\n").repeat(50) + ("+b\n".repeat(99) + "+  anchor\n").repeat(50),
    ].join("\n");
    const result = getRenderablePatch(patch, "pr", { ignoreWhitespace: true });
    if (result?.kind !== "files") throw new Error("expected files");
    expect(getDiffLineStat(result.files)).toEqual({ additions: 4950, deletions: 4950 });
    expect(result.files[0]!.hunks[0]!.hunkContent).toHaveLength(100);
  });

  it("maps reordered large shared runs past one-sided rows to the original review lines", () => {
    const patch = [
      "--- a/file",
      "+++ b/file",
      "@@ -0,0 +1 @@",
      "+intro",
      "@@ -10,514 +11,515 @@",
      "-moved",
      ...Array<string>(256).fill("-a"),
      "-old",
      ...Array<string>(256).fill("-b"),
      ...Array<string>(256).fill("+ a"),
      "+new",
      "+extra",
      ...Array<string>(256).fill("+ b"),
      "+ moved",
      "",
    ].join("\n");
    const result = getRenderablePatch(patch, "pr", { ignoreWhitespace: true });
    if (result?.kind !== "files") throw new Error("expected files");
    const file = result.files[0]!;
    expect(getDiffLineStat([file])).toEqual({ additions: 4, deletions: 2 });
    expect(file.hunks[1]!.hunkContent).toMatchObject([
      { type: "change", deletions: 1, additions: 0 },
      { type: "context", lines: 256, deletionLineIndex: 1, additionLineIndex: 1 },
      { type: "change", deletions: 1, additions: 2 },
      { type: "context", lines: 256, deletionLineIndex: 258, additionLineIndex: 259 },
      { type: "change", deletions: 0, additions: 1 },
    ]);
    expect(resolveDiffReviewPosition(file, 269, "additions")).toEqual({
      kind: "context",
      oldLine: 268,
      newLine: 269,
      side: "right",
    });
  });

  it("maps sparse repeated and reordered matches back to review lines between hunks", () => {
    const patch = [
      "--- a/file",
      "+++ b/file",
      "@@ -1 +1,2 @@",
      " start",
      "+extra",
      "@@ -10,5002 +11,5002 @@",
      " head",
      ...Array.from({ length: 5000 }, (_, i) => "-" + (["A", "X", "Y", "A"][i - 1000] ?? `a${i}`)),
      ...Array.from({ length: 5000 }, (_, i) => "+ " + (["A", "Y", "X", "A"][i - 1002] ?? `b${i}`)),
      " tail",
      "@@ -6000 +6001 @@",
      "-old",
      "+new",
      "",
    ].join("\n");
    const result = getRenderablePatch(patch, "pr", { ignoreWhitespace: true });
    if (result?.kind !== "files") throw new Error("expected files");
    const file = result.files[0]!;
    expect(file.hunks[1]).toMatchObject({
      additionLines: 4997,
      deletionLines: 4997,
      splitLineCount: 5005,
      unifiedLineCount: 9999,
    });
    expect(file.hunks[1]!.hunkContent).toContainEqual({
      type: "context",
      lines: 1,
      deletionLineIndex: 1002,
      additionLineIndex: 1005,
    });
    expect(resolveDiffReviewPosition(file, 1014, "additions")).toEqual({
      kind: "context",
      oldLine: 1011,
      newLine: 1014,
      side: "right",
    });
    expect(file.hunks[2]).toMatchObject({ splitLineStart: 6003, unifiedLineStart: 10997 });
  });

  it.each([
    ["  const x = 1;\t", "\tconst x=1;", 0, 0],
    ["const x = 1;", "const x = 2;", 1, 1],
    ["const x = 1;", "const\u00a0x = 1;", 1, 1],
  ])("filters whitespace in %j to %j", (before, after, additions, deletions) => {
    const patch = [
      "diff --git a/example.ts b/example.ts",
      "--- a/example.ts",
      "+++ b/example.ts",
      `@@ -1 +1,${after.split("\n").length} @@`,
      `-${before}`,
      ...after.split("\n").map((line) => `+${line}`),
      "",
    ].join("\n");
    const filtered = getRenderablePatch(patch, "pr", { ignoreWhitespace: true });
    expect(filtered?.kind).toBe("files");
    if (filtered?.kind !== "files") return;
    expect(getDiffLineStat(filtered.files)).toEqual({ additions, deletions });
  });

  it("keeps a pure insertion where git placed it when hiding whitespace", () => {
    const patch = [
      "diff --git a/example.ts b/example.ts",
      "--- a/example.ts",
      "+++ b/example.ts",
      "@@ -1,5 +1,8 @@",
      " function f() {",
      "   if (a) {",
      "     b();",
      "+    if (c) {",
      "+      d();",
      "+    }",
      "   }",
      " }",
    ].join("\n");
    const shown = getRenderablePatch(patch, "pr");
    const hidden = getRenderablePatch(patch, "pr", { ignoreWhitespace: true });
    if (shown?.kind !== "files" || hidden?.kind !== "files") throw new Error("expected files");
    expect(hidden.files[0]!.hunks[0]!.hunkContent).toEqual(shown.files[0]!.hunks[0]!.hunkContent);
  });

  it.each([
    ["a/example.ts", "a/example.ts", "change"],
    ["a/before.ts", "b/after.ts", "rename-changed"],
  ])("preserves repository paths from %s to %s", (previousPath, path, type) => {
    const parsed = getRenderablePatch(
      [
        `diff --git a/${previousPath} b/${path}`,
        ...(previousPath === path
          ? []
          : ["similarity index 50%", `rename from ${previousPath}`, `rename to ${path}`]),
        `--- a/${previousPath}`,
        `+++ b/${path}`,
        "@@ -1 +1 @@",
        "-before",
        "+after",
      ].join("\n"),
    );
    expect(parsed?.kind).toBe("files");
    if (parsed?.kind !== "files") return;
    const file = parsed.files[0];
    expect(file).toBeDefined();
    if (!file) return;
    expect(resolveFileDiffPath(file)).toBe(path);
    expect(resolveFileDiffPreviousPath(file)).toBe(previousPath);
    expect(buildFileDiffIdentityKey(file)).toBe(`${previousPath}\0${path}\0${type}`);
  });

  it("compacts partial hunk render offsets for virtualized review diffs", () => {
    const patch = [
      "diff --git a/example.ts b/example.ts",
      "index 1111111..2222222 100644",
      "--- a/example.ts",
      "+++ b/example.ts",
      "@@ -48,4 +48,4 @@",
      " context",
      "-before",
      "+after",
      " context",
      " context",
      "@@ -80,3 +80,4 @@",
      " context",
      "+added",
      " context",
      " context",
    ].join("\n");

    const parsed = getRenderablePatch(patch, "review", {
      compactPartialHunkOffsets: true,
    });
    expect(parsed?.kind).toBe("files");
    if (parsed?.kind !== "files") return;

    const file = parsed.files[0];
    expect(file?.hunks[0]?.collapsedBefore).toBe(47);
    expect(file?.hunks[0]?.unifiedLineStart).toBe(0);
    expect(file?.hunks[1]?.collapsedBefore).toBeGreaterThan(0);
    expect(file?.hunks[1]?.unifiedLineStart).toBe(file?.hunks[0]?.unifiedLineCount);
    expect(file?.unifiedLineCount).toBe(
      file?.hunks.reduce((total, hunk) => total + hunk.unifiedLineCount, 0),
    );
  });

  it("retains source-file offsets for checkpoint diffs", () => {
    const patch = [
      "diff --git a/example.ts b/example.ts",
      "--- a/example.ts",
      "+++ b/example.ts",
      "@@ -48,1 +48,1 @@",
      "-before",
      "+after",
    ].join("\n");

    const parsed = getRenderablePatch(patch, "checkpoint");
    expect(parsed?.kind).toBe("files");
    if (parsed?.kind !== "files") return;
    expect(parsed.files[0]?.hunks[0]?.unifiedLineStart).toBe(47);
  });

  it("caches parsed file patches by scope and options without caching raw fallbacks", () => {
    const patch = [
      "diff --git a/cached.ts b/cached.ts",
      "--- a/cached.ts",
      "+++ b/cached.ts",
      "@@ -1 +1 @@",
      "-const a = 1;",
      "+const a = 2;",
    ].join("\n");

    const first = getRenderablePatch(patch, "cache-scope");
    const second = getRenderablePatch(patch, "cache-scope");
    const differentScope = getRenderablePatch(patch, "other-scope");
    const differentOption = getRenderablePatch(patch, "cache-scope", { ignoreWhitespace: true });

    expect(first?.kind).toBe("files");
    expect(second).toEqual(first);
    expect(differentScope).not.toEqual(first);
    expect(differentOption).not.toEqual(first);

    if (first?.kind === "files" && second?.kind === "files") {
      expect(second.sourceFiles).toBe(first.sourceFiles);
      expect(second.files[0]).not.toBe(first.files[0]);
      const originalCacheKey = first.files[0]?.cacheKey;
      first.files[0]!.cacheKey = "mutated:hydrated";
      expect(second.files[0]?.cacheKey).toBe(originalCacheKey);
      const third = getRenderablePatch(patch, "cache-scope");
      expect(third?.kind === "files" ? third.files[0]?.cacheKey : null).toBe(originalCacheKey);
    }

    const resolveA = (() => "reason-a") as MessageResolver;
    const resolveB = (() => "reason-b") as MessageResolver;
    const rawA = getRenderablePatch("not a diff", "raw-scope", {}, resolveA);
    const rawB = getRenderablePatch("not a diff", "raw-scope", {}, resolveB);
    expect(rawA).toEqual({ kind: "raw", text: "not a diff", reason: "reason-a" });
    expect(rawB).toEqual({ kind: "raw", text: "not a diff", reason: "reason-b" });
  });
});

describe("diff file reconciliation", () => {
  it("keeps identities stable and versions local to the changed file", () => {
    const patch = (secondLine: string) =>
      [
        "diff --git a/unchanged.ts b/unchanged.ts",
        "--- a/unchanged.ts",
        "+++ b/unchanged.ts",
        "@@ -1 +1 @@",
        "-before",
        "+after",
        "diff --git a/changed.ts b/changed.ts",
        "--- a/changed.ts",
        "+++ b/changed.ts",
        "@@ -1 +1 @@",
        "-old",
        `+${secondLine}`,
      ].join("\n");
    const before = getRenderablePatch(patch("new"), "before");
    const after = getRenderablePatch(patch("newer"), "after");
    expect(before?.kind).toBe("files");
    expect(after?.kind).toBe("files");
    if (before?.kind !== "files" || after?.kind !== "files") return;

    const [beforeUnchanged, beforeChanged] = before.files;
    const [afterUnchanged, afterChanged] = after.files;
    expect(beforeUnchanged).toBeDefined();
    expect(beforeChanged).toBeDefined();
    expect(afterUnchanged).toBeDefined();
    expect(afterChanged).toBeDefined();
    if (!beforeUnchanged || !beforeChanged || !afterUnchanged || !afterChanged) return;

    expect(buildFileDiffIdentityKey(afterUnchanged)).toBe(
      buildFileDiffIdentityKey(beforeUnchanged),
    );
    expect(buildFileDiffIdentityKey(afterChanged)).toBe(buildFileDiffIdentityKey(beforeChanged));
    expect(buildFileDiffContentVersion(afterUnchanged)).toBe(
      buildFileDiffContentVersion(beforeUnchanged),
    );
    expect(buildFileDiffContentVersion(afterChanged)).not.toBe(
      buildFileDiffContentVersion(beforeChanged),
    );
  });
});

describe("a file whose name a patch header cannot carry plainly", () => {
  const quotedPatch = (written: string) =>
    [
      `diff --git "a/${written}" "b/${written}"`,
      "index 1111111..2222222 100644",
      `--- "a/${written}"`,
      `+++ "b/${written}"`,
      "@@ -1 +1 @@",
      "-before",
      "+after",
      "",
    ].join("\n");

  const pathOf = (patch: string) => {
    const parsed = getRenderablePatch(patch, "review");
    expect(parsed?.kind).toBe("files");
    if (parsed?.kind !== "files") throw new Error("patch did not parse as files");
    const file = parsed.files[0];
    expect(file).toBeDefined();
    if (!file) throw new Error("patch carried no file");
    return resolveFileDiffPath(file);
  };

  it("reads the octal a host with core.quotePath on writes for a name outside ASCII", () => {
    expect(pathOf(quotedPatch("caf\\303\\251/r\\303\\251sum\\303\\251.ts"))).toBe("café/résumé.ts");
  });
});

describe("getRenderablePatchSections", () => {
  const patch = (path: string) =>
    [
      `diff --git a/${path} b/${path}`,
      `--- a/${path}`,
      `+++ b/${path}`,
      "@@ -1 +1 @@",
      "-old",
      "+new",
      "",
    ].join("\n");

  it("names each repository's files from the shared folder and keeps equal paths apart", () => {
    const parsed = getRenderablePatchSections(
      [
        { key: ".", relativePath: "", diff: patch("README.md") },
        { key: "/work/api", relativePath: "api", diff: patch("README.md") },
        { key: "/shared", relativePath: "../shared", diff: patch("src/a.ts") },
      ],
      "turn",
    );
    expect(parsed?.kind).toBe("files");
    if (parsed?.kind !== "files") return;
    expect(parsed.files.map(resolveFileDiffPath)).toEqual([
      "README.md",
      "api/README.md",
      "../shared/src/a.ts",
    ]);
    expect(new Set(parsed.files.map((file) => file.cacheKey)).size).toBe(3);
    expect(new Set(parsed.files.map(buildFileDiffIdentityKey)).size).toBe(3);
  });
});
