import { cpSync, mkdtempSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { execFileSync } from "node:child_process";
export function fixture() {
  const cwd = mkdtempSync(join(tmpdir(), "開発 th2-"));
  cpSync("fixture", cwd, {
    recursive: true,
    filter: (p) => !p.endsWith(".DS_Store"),
  });
  const git = (...args) =>
    execFileSync("git", ["-c", "core.hooksPath=" + join(cwd, ".disabled"), ...args], { cwd });
  git("init", "-q");
  git("add", ".");
  git(
    "-c",
    "user.name=Fixture",
    "-c",
    "user.email=test@example.invalid",
    "commit",
    "-qm",
    "fixture",
  );
  return cwd;
}
