import { accessSync, constants, statSync } from "node:fs";
import path from "node:path";
import { windowsExe } from "./process-group.ts";

const AGY_BINARY_NAME = "agy";

function isExecutableRegularFile(candidate: string): boolean {
  try {
    // statSync はシンボリックリンクを辿るため、Homebrew 等のリンクも実体で判定される
    if (!statSync(candidate).isFile()) {
      return false;
    }
    accessSync(candidate, constants.X_OK);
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
    .split(path.delimiter)
    .map((entry) => entry.trim())
    .filter((entry) => entry.length > 0 && path.isAbsolute(entry));
}

export function resolveAgyBinary(env: NodeJS.ProcessEnv): string {
  const explicit = env.TH2CODE_AGY_BIN?.trim() || env.AGY_BIN?.trim();
  if (explicit) {
    return explicit;
  }

  if (process.platform === "win32") return windowsExe(AGY_BINARY_NAME, env);

  if (process.platform !== "darwin") {
    return AGY_BINARY_NAME;
  }

  for (const dir of absolutePathEntries(env.PATH)) {
    const candidate = path.join(dir, AGY_BINARY_NAME);
    if (isExecutableRegularFile(candidate)) {
      return candidate;
    }
  }

  // Finder から起動した場合 PATH に ~/.local/bin が含まれないことが多いため公式インストール先を確認する
  const home = env.HOME?.trim();
  if (home && path.isAbsolute(home)) {
    const fallback = path.join(home, ".local", "bin", AGY_BINARY_NAME);
    if (isExecutableRegularFile(fallback)) {
      return fallback;
    }
  }

  throw new Error(
    "Antigravity CLI（agy）が見つかりません。PATH 上の絶対パスのディレクトリ、または ~/.local/bin/agy に実行可能な agy をインストールしてください。",
  );
}
