import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync } from "node:fs";
import { join } from "node:path";

for (const [arch, target] of [
  ["arm64", "arm64"],
  ["x64", "x86_64"],
]) {
  const dir = join("native-bin", arch);
  mkdirSync(dir, { recursive: true });
  const temp = mkdtempSync(join(dir, ".build-"));
  try {
    const exe = join(temp, "th2-mac-job");
    execFileSync("/usr/bin/clang", [
      "-arch",
      target,
      "-mmacosx-version-min=11.0",
      "-std=gnu11",
      "-Wall",
      "-Wextra",
      "-Werror",
      "-O2",
      "native/mac-job.c",
      "-o",
      exe,
    ]);
    chmodSync(exe, 0o755);
    console.log(arch, createHash("sha256").update(readFileSync(exe)).digest("hex"));
    renameSync(exe, join(dir, "th2-mac-job"));
  } finally {
    rmSync(temp, { recursive: true, force: true });
  }
}
