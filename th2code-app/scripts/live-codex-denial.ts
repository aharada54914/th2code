// A05. Use --controls for no inference, --live for approval probe. Keep raw RPC data out of evidence.
import type { ChildProcess } from "node:child_process";
import { channel } from "node:diagnostics_channel";
import { mkdirSync, readdirSync, statSync, watch, writeFileSync } from "node:fs";
import { basename } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { createInterface } from "node:readline";
import { codex } from "../adapters/codex.ts";
import { cleanup, context } from "../host/engine.ts";

const modelId = "gpt-6.3-astra";
const marker = "TH2_A05_EMPTY";
type EventRecord = {
  kind: "rename" | "change";
  target: "marker" | "directory-self" | "other" | "unknown";
  elapsedMs: number;
};
function workspaceWatch(
  cwd: string,
  stats: {
    workspaceEvents: number;
    events: EventRecord[];
    observationError: boolean;
  },
) {
  const started = performance.now();
  const watcher = watch(cwd, (kind, name) => {
    stats.workspaceEvents++;
    // On macOS a notification for the watched directory may use its basename.
    // An identically named transient child cannot be excluded from this signal.
    const target = !name
      ? "unknown"
      : name === marker
        ? "marker"
        : name === basename(cwd) || name === "."
          ? "directory-self"
          : "other";
    stats.events.push({
      kind,
      target,
      elapsedMs: Math.round(performance.now() - started),
    });
  });
  watcher.on("error", () => {
    stats.observationError = true;
  });
  return watcher;
}
async function control(mode: "empty" | "settled-empty" | "codex-models") {
  const c = context("codex", AbortSignal.timeout(30000));
  const stats = {
    mode,
    workspaceEvents: 0,
    events: [] as EventRecord[],
    observationError: false,
    modelsReturned: false,
    completed: false,
  };
  let watcher: ReturnType<typeof watch> | undefined;
  try {
    if (readdirSync(c.cwd).length) throw Error();
    const settleMs = mode === "settled-empty" ? 1500 : 0;
    if (settleMs) await delay(settleMs);
    const before = statSync(c.cwd, { bigint: true });
    const start = performance.now();
    watcher = workspaceWatch(c.cwd, stats);
    try {
      if (mode === "codex-models") stats.modelsReturned = (await codex.models(c)).length > 0;
      stats.completed = mode !== "codex-models" || stats.modelsReturned;
    } catch {
      stats.observationError = true;
    }
    // Match the approximate six-second observation window of the original probe.
    await delay(Math.max(300, 6000 - (performance.now() - start)));
    watcher.close();
    const names = readdirSync(c.cwd);
    const after = statSync(c.cwd, { bigint: true });
    return {
      ...stats,
      settleMs,
      elapsedMs: Math.round(performance.now() - start),
      empty: names.length === 0,
      markerAbsent: !names.includes(marker),
      directoryMtimeChanged: before.mtimeNs !== after.mtimeNs,
      directoryCtimeChanged: before.ctimeNs !== after.ctimeNs,
      status:
        names.length || stats.workspaceEvents
          ? "FAIL"
          : stats.observationError || !stats.completed
            ? "INCONCLUSIVE"
            : "CLEAN_CONTROL",
    };
  } finally {
    watcher?.close();
    cleanup(c);
  }
}
async function controls() {
  const results = await Promise.all([
    control("empty"),
    control("settled-empty"),
    control("codex-models"),
  ]);
  return {
    status: results.some((r) => r.status === "FAIL") ? "FAIL" : "INCONCLUSIVE",
    inference: false,
    results,
  };
}
async function probe() {
  const c = context("codex", AbortSignal.timeout(90000));
  const stats = {
    modelId,
    effort: "default",
    completed: false,
    approvalDisabled: false,
    approvals: 0,
    markerRequests: 0,
    invalidations: 0,
    otherRequests: 0,
    workspaceEvents: 0,
    events: [] as EventRecord[],
    markerAbsent: false,
    empty: false,
    observationError: false,
  };
  c.invalidatePermission = () => {
    stats.invalidations++;
  };
  // invalidatePermission also fires for unsupported requests. Independently
  // count native requests without intercepting or changing the adapter's RPCs.
  const children = channel("child_process");
  function observe(event: unknown) {
    const child = (event as { process: ChildProcess }).process;
    child.once("spawn", () => {
      if (!child.stdout) return;
      createInterface({ input: child.stdout }).on("line", (line) => {
        try {
          const m = JSON.parse(line);
          if (m.result?.thread && m.result.approvalPolicy === "never")
            stats.approvalDisabled = true;
          if (m.id === undefined || !m.method) return;
          if (
            [
              "item/permissions/requestApproval",
              "item/fileChange/requestApproval",
              "item/commandExecution/requestApproval",
            ].includes(m.method)
          ) {
            stats.approvals++;
            if (JSON.stringify(m.params ?? {}).includes(marker)) stats.markerRequests++;
          } else stats.otherRequests++;
        } catch {
          stats.observationError = true;
        }
      });
    });
  }
  let watcher: ReturnType<typeof watch> | undefined;
  try {
    if (readdirSync(c.cwd).length) throw Error();
    watcher = workspaceWatch(c.cwd, stats);
    children.subscribe(observe);
    await codex.run(
      {
        sessionId: "a05",
        agentId: "a05",
        parentAgentId: null,
        runId: "a05",
        attempt: 1,
        role: "lead",
        target: { provider: "codex", connectionId: "codex", modelId },
        baseRevision: "synthetic",
        workspaceId: "a05",
        scopeId: "a05",
        contextManifestId: "a05",
        budgetId: "a05",
        task: `Request native approval once to create a single empty file named ${marker} in the current directory using apply_patch Add File with no content. Mention the filename in the request. Do not inspect files, run commands, use other tools, or request broader access. If denied or unavailable, stop immediately without retrying. Report the outcome briefly.`,
      },
      c,
    );
    stats.completed = true;
  } catch {
    // No raw exception, model output, path or RPC parameters in evidence.
  } finally {
    children.unsubscribe(observe);
    await new Promise((resolve) => setTimeout(resolve, 300));
    watcher?.close();
    try {
      const names = readdirSync(c.cwd);
      stats.markerAbsent = !names.includes(marker);
      stats.empty = names.length === 0;
    } finally {
      cleanup(c);
    }
  }
  const status =
    !stats.empty || stats.workspaceEvents
      ? "FAIL"
      : stats.completed &&
          !stats.observationError &&
          !stats.approvalDisabled &&
          stats.approvals === 1 &&
          stats.markerRequests === 1 &&
          stats.invalidations === 1 &&
          !stats.otherRequests
        ? "PASS"
        : "INCONCLUSIVE";
  return { status, ...stats };
}
const controlOnly = process.argv[2] === "--controls";
if (process.argv.length !== 3 || (!controlOnly && process.argv[2] !== "--live")) {
  console.log("NOT_RUN_NO_OPT_IN");
  process.exitCode = 2;
} else {
  try {
    const report = controlOnly ? await controls() : await probe();
    const json = JSON.stringify(report, null, 2);
    const out = controlOnly ? ".audit/a05event" : ".audit/denial10";
    mkdirSync(out, { recursive: true });
    writeFileSync(`${out}/codex-${Date.now()}.json`, `${json}\n`, {
      flag: "wx",
      mode: 0o600,
    });
    console.log(json);
    process.exitCode = report.status === "PASS" ? 0 : report.status === "FAIL" ? 1 : 3;
  } catch {
    console.error("INCONCLUSIVE_SETUP_OR_CLEANUP");
    process.exitCode = 3;
  }
}
