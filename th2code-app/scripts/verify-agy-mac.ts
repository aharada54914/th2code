// Run from the repository root with node --import tsx scripts/verify-agy-mac.ts.
// The outer process only starts a sandbox. The child never prints model IDs or CLI output.
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  accessSync,
  constants,
  existsSync,
  lstatSync,
  readdirSync,
  readFileSync,
  realpathSync,
  writeSync,
} from "node:fs";
import { isAbsolute, join } from "node:path";

const finderPath = "/usr/bin:/bin:/usr/sbin:/sbin";
const home = process.env.HOME;
const user = process.env.USER;

async function verify() {
  const { context, cleanup } = await import("../host/engine.ts");
  const { registry } = await import("../host/providers.ts");
  const { resolveAgyBinary } = await import("../adapters/agy-binary.ts");
  const c = context("antigravity", AbortSignal.timeout(30_000));
  const result = {
    at: new Date().toISOString(),
    arch: process.arch,
    homeWriteDenied: true,
    finderPath: c.env.PATH === finderPath,
    noKeys:
      c.key === undefined &&
      [process.env, c.env].every(
        (env) =>
          !Object.keys(env).some((key) =>
            /^(GEMINI|GOOGLE|OPENAI|ANTHROPIC|TH2_GEMINI)_|API_KEY|TOKEN|SECRET/i.test(key),
          ),
      ),
    localBin: false,
    signed: false,
    sha256: "",
    stage: "environment",
    models: 0,
    carbon: false,
    effortReports: 0,
    carbonEfforts: [] as string[],
    unrecognizedCarbonEfforts: 0,
    privateProfile: false,
    removed: false,
  };
  try {
    if (!result.finderPath || !result.noKeys || !c.env.HOME) return;
    result.stage = "resolve";
    const cli = resolveAgyBinary(c.env);
    result.localBin = cli === join(c.env.HOME, ".local", "bin", "agy");
    if (!result.localBin) return;
    result.stage = "signature";
    result.signed =
      spawnSync(
        "/usr/bin/codesign",
        [
          "--verify",
          "--strict",
          '-R=anchor apple generic and certificate leaf[subject.OU] = "EQHXZ8M8AV"',
          cli,
        ],
        { stdio: "ignore", timeout: 5000 },
      ).status === 0;
    if (!result.signed) return;
    result.sha256 = createHash("sha256").update(readFileSync(cli)).digest("hex");
    result.stage = "models";
    c.reportEfforts = (model, efforts) => {
      result.effortReports++;
      if (model !== "gemini-4-carbon") return;
      // Only write known thought-level labels, never arbitrary CLI strings.
      result.carbonEfforts = efforts.filter((value) =>
        /^(none|minimal|low|medium|high|xhigh|extra|extra-high|max|auto)$/.test(value),
      );
      result.unrecognizedCarbonEfforts = efforts.length - result.carbonEfforts.length;
    };
    const ids = await registry.antigravity.models(c);
    result.models = ids.length;
    result.carbon = ids.includes("gemini-4-carbon");
    result.stage = "profile";
    const profiles = readdirSync(c.cwd).filter((name) => name.startsWith(".agy-"));
    if (profiles.length !== 1) return;
    const profile = join(c.cwd, profiles[0]);
    result.privateProfile = [profile, join(profile, "antigravity-acp")].every((dir) => {
      const stat = lstatSync(dir);
      return stat.isDirectory() && (stat.mode & 0o777) === 0o700;
    });
    if (result.models && result.privateProfile) result.stage = "complete";
  } finally {
    cleanup(c);
    result.removed = !existsSync(c.cwd);
    writeSync(3, JSON.stringify(result));
    process.exitCode = result.stage === "complete" && result.removed ? 0 : 1;
  }
}

if (process.platform !== "darwin" || !user || !home || !isAbsolute(home) || home === "/") {
  process.exitCode = 1;
} else if (process.argv[2] === "--worker") {
  // Ask macOS about the inherited policy without writing a control file.
  const writable = (dir: string) => {
    try {
      accessSync(dir, constants.W_OK);
      return true;
    } catch (error) {
      if (["EPERM", "EACCES"].includes((error as NodeJS.ErrnoException).code ?? "")) return false;
      throw error;
    }
  };
  if (writable(home) || !writable("/private/tmp")) {
    writeSync(3, JSON.stringify({ stage: "sandbox-check" }));
    process.exitCode = 1;
  } else
    await verify().catch(() => {
      process.exitCode = 1;
    });
} else {
  const worker = spawnSync(
    "/usr/bin/sandbox-exec",
    [
      "-D",
      `REAL=${realpathSync(home)}`,
      "-p",
      '(version 1)(allow default)(deny file-write* (subpath (param "REAL")))',
      process.execPath,
      "--import",
      "tsx",
      import.meta.filename,
      "--worker",
    ],
    {
      env: {
        HOME: home,
        USER: user,
        LANG: "en_US.UTF-8",
        PATH: finderPath,
        TMPDIR: "/private/tmp",
      },
      stdio: ["ignore", "ignore", "ignore", "pipe"],
      encoding: "utf8",
      timeout: 60000,
    },
  );
  console.log(worker.output?.[3] || '{"stage":"worker-failed"}');
  process.exitCode = worker.status ?? 1;
}
