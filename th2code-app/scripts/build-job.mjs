import { execFileSync } from "node:child_process";
import { readFileSync, writeFileSync, mkdirSync, mkdtempSync, rmSync, copyFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { createHash } from "node:crypto";
const src = resolve("native/job.c");
const out = resolve("native-bin");
const run = (cmd, args) => execFileSync(cmd, args, { encoding: "utf8" }).trim();
const link = (args) => {
  try {
    return run("lld-link", args);
  } catch (e) {
    if (e.code !== "ENOENT") throw e;
    const host = run("rustc", ["-vV"]).match(/^host: (.+)$/m)[1];
    const lld = join(
      run("rustc", ["--print", "sysroot"]),
      "lib/rustlib",
      host,
      "bin",
      process.platform === "win32" ? "rust-lld.exe" : "rust-lld",
    );
    return run(lld, ["-flavor", "link", ...args]);
  }
};
const dir = mkdtempSync(join(tmpdir(), "th2-job-"));
try {
  const names = [...readFileSync(src, "utf8").matchAll(/^API \w+ \*?(\w+)\(/gm)].map((m) => m[1]);
  const def = join(dir, "kernel32.def");
  writeFileSync(def, ["LIBRARY KERNEL32.dll", "EXPORTS", ...names, ""].join("\n"));
  for (const [arch, target] of [
    ["x64", "x86_64"],
    ["arm64", "aarch64"],
  ]) {
    const machine = "/machine:" + arch;
    const obj = join(dir, arch + ".obj"),
      lib = join(dir, arch + ".lib"),
      exe = join(dir, arch + ".exe");
    run("clang", [
      "--target=" + target + "-pc-windows-msvc",
      "-std=c11",
      "-ffreestanding",
      "-Wall",
      "-Wextra",
      "-Werror",
      "-O2",
      "-c",
      src,
      "-o",
      obj,
    ]);
    link([
      machine,
      "/def:" + def,
      "/dll",
      "/noentry",
      "/timestamp:0",
      "/out:" + join(dir, arch + ".dll"),
      "/implib:" + lib,
    ]);
    link([
      machine,
      "/entry:start",
      "/subsystem:console",
      "/nodefaultlib",
      "/dynamicbase",
      "/nxcompat",
      "/timestamp:0",
      "/out:" + exe,
      obj,
      lib,
    ]);
    mkdirSync(join(out, arch), { recursive: true });
    copyFileSync(exe, join(out, arch, "th2-job.exe"));
    console.log(arch, createHash("sha256").update(readFileSync(exe)).digest("hex"));
  }
} finally {
  rmSync(dir, { recursive: true, force: true });
}
