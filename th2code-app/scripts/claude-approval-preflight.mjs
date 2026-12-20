// A05: local feasibility check only. Never launch a CLI or enable a tool.
import { createHash } from "node:crypto";
import {
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  unlinkSync,
  watch,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";

function inspect(file, patterns) {
  const text = readFileSync(file, "utf8");
  const lines = {};
  for (const [name, pattern] of Object.entries(patterns)) {
    const match = pattern.exec(text);
    lines[name] = match ? text.slice(0, match.index).split("\n").length : null;
  }
  return {
    file,
    sha256: createHash("sha256").update(text).digest("hex"),
    lines,
  };
}

const adapter = inspect("adapters/claude.ts", {
  toolsDisabled: /"--tools",\s*"",/,
  runUsesBuildArgs: /\.\.\.buildArgs\(model\)/,
  stdinClosedAfterInput: /child\.stdin\.end\(input\)/,
  toolUseFails: /block\.type === "tool_use"\)\s*\{\s*fail\(/,
  hostAsk: /\bc\.ask\s*\(/,
});
const helper = inspect("native/mac-job.c", {
  directExec: /execvp\(argv\[2\], argv \+ 2\)/,
});
const settledMs = 1500;
const baselineMs = 6000;
async function control() {
  const dir = mkdtempSync(join(tmpdir(), "th2-watch-"));
  const marker = "empty-marker";
  const file = join(dir, marker);
  const events = { baseline: 0, marker: 0, other: 0 };
  let watcher;
  let error = false;
  let baseline = true;
  try {
    await delay(settledMs);
    const before = statSync(dir, { bigint: true });
    watcher = watch(dir, (_, name) => {
      if (baseline) events.baseline++;
      else if (name === marker) events.marker++;
      else events.other++;
    });
    watcher.on("error", () => {
      error = true;
    });
    await delay(baselineMs);
    const after = statSync(dir, { bigint: true });
    const quiet =
      !events.baseline &&
      before.ctimeNs === after.ctimeNs &&
      before.mtimeNs === after.mtimeNs &&
      !readdirSync(dir).length;
    if (error || !quiet) return { events, error, quiet, markerDetected: false };
    baseline = false;
    writeFileSync(file, "", { flag: "wx", mode: 0o600 });
    await delay(750);
    unlinkSync(file);
    await delay(750);
    return {
      events,
      error,
      quiet,
      markerDetected: events.marker > 0 && !events.other && !error && !readdirSync(dir).length,
    };
  } finally {
    watcher?.close();
    rmSync(dir, { recursive: true, force: true });
  }
}

const { toolsDisabled, runUsesBuildArgs, stdinClosedAfterInput, toolUseFails, hostAsk } =
  adapter.lines;
const recognized = Boolean(
  toolsDisabled &&
  runUsesBuildArgs &&
  stdinClosedAfterInput &&
  toolUseFails &&
  !hostAsk &&
  helper.lines.directExec,
);
const monitor = await control();
console.log(
  JSON.stringify(
    {
      platform: process.platform,
      arch: process.arch,
      adapter,
      helper,
      recognized,
      settledMs,
      baselineMs,
      monitor,
      live: "NOT_RUN",
      cliLaunches: 0,
      requestsSent: 0,
      pendingEffects: null,
      denialEffects: null,
      duplicateConfirmation: null,
      reason: recognized
        ? "Native tools disabled, stdin closed after input, tool_use fails, no host approval exchange. The macOS process supervisor does not confine writes to a marker. Enabling Write would expand authority."
        : "Source differs. Manual review required before considering any live request.",
    },
    null,
    2,
  ),
);
if (!recognized || !monitor.markerDetected) process.exitCode = 1;
