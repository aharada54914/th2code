import * as NodeFS from "node:fs";
import * as NodePath from "node:path";
import { hostPlatform, windowsExe } from "./process-group.ts";

const AGY_BINARY_NAME = "agy";

function isExecutableRegularFile(candidate: string): boolean {
  try {
    // statSync はシンボリックリンクを辿るため、Homebrew 等のリンクも実体で判定される
    if (!NodeFS.statSync(candidate, { throwIfNoEntry: false })?.isFile()) {
      return false;
    }
    NodeFS.accessSync(candidate, NodeFS.constants.X_OK);
    return true;
  } catch {
    return false;
  }
}

function absolutePathEntries(pathValue: string | undefined): string[] {
  if (!pathValue) {
    return [];
  }
  // 空要素（カレントディレクトリ扱い）や相対パスはハイジャック防止のため無視する
  return pathValue
    .split(NodePath.delimiter)
    .map((entry) => entry.trim())
    .filter((entry) => entry.length > 0 && NodePath.isAbsolute(entry));
}

export function resolveAgyBinary(env: NodeJS.ProcessEnv): string {
  const explicit = env.TH2CODE_AGY_BIN?.trim() || env.AGY_BIN?.trim();
  if (explicit) {
    return explicit;
  }

  if (hostPlatform === "win32") return windowsExe(AGY_BINARY_NAME, env);

  if (hostPlatform !== "darwin") {
    return AGY_BINARY_NAME;
  }

  for (const dir of absolutePathEntries(env.PATH)) {
    const candidate = NodePath.join(dir, AGY_BINARY_NAME);
    if (isExecutableRegularFile(candidate)) {
      return candidate;
    }
  }

  // Finder から起動した場合 PATH に ~/.local/bin が含まれないことが多いため公式インストール先を確認する
  const home = env.HOME?.trim();
  if (home && NodePath.isAbsolute(home)) {
    const fallback = NodePath.join(home, ".local", "bin", AGY_BINARY_NAME);
    if (isExecutableRegularFile(fallback)) {
      return fallback;
    }
  }

  throw new Error(
    "Antigravity CLI（agy）が見つかりません。PATH 上の絶対パスのディレクトリ、または ~/.local/bin/agy に実行可能な agy をインストールしてください。",
  );
}
