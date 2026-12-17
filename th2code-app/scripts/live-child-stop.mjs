import {
  chooseProject,
  openProviders,
  probe,
  openTeam,
  member,
  closeSettings,
  submit,
  confirmStart,
  stopAll,
  childStop,
  focusChild,
} from "./packaged-web-ui.mjs";
import { chromiumNetwork, checkChromium } from "./chromium-network.mjs";
import { _electron as electron } from "playwright";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { setTimeout as delay } from "node:timers/promises";
import { fixture } from "./fixture.mjs";

const out = resolve(process.env.TH2_PROOF);
mkdirSync(out, { recursive: true });
const team = [
  ["lead", "codex", "gpt-6-luna"],
  ["custom", "claude-code", "sonnet"],
  ["custom", "codex", "gpt-6-luna"],
];
const proof = {
  team,
  platform: process.platform,
  arch: process.arch,
  selections: [],
  failures: [],
};
let app,
  page,
  db,
  home,
  project,
  head,
  stage = "setup",
  started = false,
  control;
const git = (...args) => execFileSync("git", args, { cwd: project, encoding: "utf8" });
const hash = (path) => createHash("sha256").update(readFileSync(path)).digest("hex");
const openDB = () => new DatabaseSync(join(home, "sessions.db"), { readOnly: true });
const rows = (sql) => db.prepare(sql).all();
const status = () => rows("SELECT status FROM sessions")[0]?.status;
const terminal = () => ["failed", "cancelled", "succeeded", "interrupted"].includes(status());
const runs = () => rows("SELECT agent,attempt,status FROM runs ORDER BY rowid");
const parallel = () => runs().filter((r) => r.agent > 0 && r.status === "running").length === 2;
const mark = () => ({
  at: Date.now(),
  status: status(),
  runs: runs(),
  seq: rows("SELECT max(seq) AS seq FROM events")[0].seq,
});
const until = async (check, ms, interval = 50) => {
  const end = Date.now() + ms;
  do {
    if (check()) return true;
    await delay(interval);
  } while (Date.now() < end);
  return false;
};
function fail(error) {
  proof.failures.push({ stage, timeout: error?.name === "TimeoutError" });
  process.exitCode = 1;
}

// Only keep counts in the evidence. Detached CLI groups also cover orphaned helpers.
const groups = { codex: new Set(), claude: new Set() };
let tracker;
function processes() {
  try {
    return execFileSync("/bin/ps", ["-axww", "-o", "pid=,ppid=,pgid=,stat=,comm="], {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
      maxBuffer: 8388608,
    })
      .trim()
      .split("\n")
      .map((line) => {
        const [pid, parent, group, state, ...name] = line.trim().split(/\s+/);
        return { pid: +pid, parent: +parent, group: +group, state, name: name.join(" ") };
      });
  } catch {
    return null;
  }
}
function leaders() {
  const live = (processes() ?? []).filter((p) => p.group === p.pid && !p.state.startsWith("Z"));
  const host = app.process().pid;
  const supervisors = new Set(
    live.filter((p) => p.parent === host && /(^|\/)th2-mac-job$/.test(p.name)).map((p) => p.pid),
  );
  return live.filter((p) => p.parent === host || supervisors.has(p.parent));
}
const isCodex = (p) => /(^|\/)codex$/.test(p.name);
const planner = new Set();
function observe() {
  // Track every observed group, including Codex restarts during MCP isolation.
  const current = leaders();
  const codex = current.filter((p) => isCodex(p) && !planner.has(p.group));
  const claude = current.filter((p) => /(^|\/)claude$|\/claude\/versions\/[^/]+$/.test(p.name));
  for (const p of codex) groups.codex.add(p.group);
  for (const p of claude) groups.claude.add(p.group);
  // Compare only simultaneous live leaders, never a union of past snapshots.
  return codex.length && claude.length
    ? JSON.stringify([...codex, ...claude].map((p) => p.group).sort())
    : null;
}
async function stablePair(ms) {
  let previous, since;
  const stable = await until(
    () => {
      const pair = observe();
      if (!pair || pair !== previous) {
        previous = pair;
        since = Date.now();
        return false;
      }
      return Date.now() - since >= 180 && parallel();
    },
    ms,
    40,
  );
  return stable ? previous : null;
}
function remaining() {
  const list = processes();
  return Object.fromEntries(
    ["claude", "codex"].map((name) => [
      name,
      groups[name].size && list?.length
        ? list.filter((p) => groups[name].has(p.group)).length
        : null,
    ]),
  );
}

try {
  assert.equal(process.platform, "darwin");
  const binary = resolve(process.env.TH2_BINARY);
  proof.binarySha256 = hash(binary);
  proof.asarSha256 = hash(resolve(binary, "../../Resources/app.asar"));
  home = mkdtempSync(join(tmpdir(), "th2-child-stop-"));
  project = fixture();
  head = git("rev-parse", "HEAD");
  const env = { ...process.env, TH2_NODE: process.execPath };
  for (const key of [
    "GEMINI_API_KEY",
    "TH2_GEMINI_SECONDARY_KEY",
    "ELECTRON_DISABLE_SANDBOX",
    "TH2_PROOF",
    "TH2_BINARY",
  ])
    delete env[key];
  stage = "launch";
  app = await electron.launch({
    executablePath: binary,
    chromiumSandbox: true,
    args: ["--user-data-dir=" + home, "--log-net-log=" + join(home, "net.json")],
    env,
  });
  page = await app.firstWindow();
  page.setDefaultTimeout(30000);
  proof.sandbox = await app.evaluate(({ app }) => !app.commandLine.hasSwitch("no-sandbox"));
  assert.ok(proof.sandbox);
  await app.evaluate(({ dialog }, path) => {
    dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [path] });
  }, project);
  stage = "chromium-control";
  const server = createServer((_req, res) => res.end("control"));
  try {
    await new Promise((ok, reject) => server.once("error", reject).listen(0, "127.0.0.1", ok));
    control = "http://127.0.0.1:" + server.address().port + "/th2-observation-control";
    proof.controlBlocked = await app.evaluate(async ({ session }, url) => {
      try {
        await session
          .fromPartition("isolated-control")
          .fetch(url, { signal: AbortSignal.timeout(5000) });
        return false;
      } catch (e) {
        return String(e).includes("ERR_NAME_NOT_RESOLVED");
      }
    }, control);
  } finally {
    server.close();
  }
  stage = "fixture";
  await chooseProject(page, project);
  await openProviders(page);
  for (const provider of ["codex", "claude-code"]) {
    stage = "probe-" + provider;
    const state = await probe(page, provider);
    assert.ok(state.models[provider].length);
  }
  stage = "team";
  await openTeam(page);
  for (const [i, [role, provider, model]] of team.entries())
    await member(page, i, provider, model, role);
  await closeSettings(page);
  await submit(
    page,
    "No tools, files, or external data. Follow only the instruction for your role.\n" +
      "Planner (Plan only): return your required delegation JSON for both children.\n" +
      "Claude consultant (child 1): write a short paragraph about clouds.\n" +
      "Codex consultant (child 2, Answer as consultant): compute (137 * 29) + 18. Use long multiplication for 137 * 29, multiplying by each digit from right to left, carrying to the next column and shifting the tens row one place left. Add both rows and 18 exactly once, checking the carry into each column, including the thousands place. Independently verify the final sum using (137 * 30) - (137 - 18). Recheck any mismatch. Output exactly four ASCII digits. No words, formatting, JSON, separators or punctuation.",
  );
  stage = "start";
  await confirmStart(
    page,
    project,
    team.map((row) => row.join(" / ") + " · 600秒"),
  );
  started = true;
  await childStop(page, 1, team[1][2]).waitFor();
  db = openDB();
  stage = "parallel";
  assert.ok(
    await until(() => {
      if (parallel() || terminal()) return true;
      if (status() === "running") {
        const active = leaders().filter(isCodex);
        if (status() === "running") for (const p of active) planner.add(p.group);
      }
      return false;
    }, 150000),
  );
  proof.plannerObserved = planner.size > 0;
  assert.ok(parallel());
  proof.parallel = mark();
  stage = "cli-overlap";
  const selectedGroups = await stablePair(1800);
  proof.observedBoth = !!selectedGroups;
  tracker = setInterval(observe, 100);
  assert.ok(proof.observedBoth);
  for (const i of [2, 1]) {
    stage = "select-" + i;
    await focusChild(page, i, team[i][2], team[3 - i][2]);
    const { target } = JSON.parse(rows("SELECT members FROM sessions")[0].members)[i];
    assert.equal(target.provider, team[i][1]);
    assert.equal(target.connectionId, team[i][1]);
    assert.equal(target.modelId, team[i][2]);
    proof.selections.push({ scope: "focused stop control", selected: i, ...mark() });
    assert.ok(parallel());
  }
  stage = "stop-child";
  proof.sameLiveGroups = observe() === selectedGroups;
  const stoppingGroups = proof.sameLiveGroups ? selectedGroups : await stablePair(900);
  proof.liveBeforeStop = !!stoppingGroups && observe() === stoppingGroups;
  proof.beforeStop = remaining();
  assert.ok(proof.liveBeforeStop && Object.values(proof.beforeStop).every((n) => n > 0));
  proof.stop = mark();
  assert.ok(parallel());
  await childStop(page, 1, team[1][2]).click({ timeout: 2500 });
  proof.clickedAt = Date.now();
  stage = "cancelled";
  assert.ok(
    await until(
      () => runs().some((r) => r.agent === 1 && r.status === "cancelled") || terminal(),
      15000,
    ),
  );
  proof.afterCancel = mark();
  proof.afterCancelGroups = remaining();
  stage = "sibling";
  assert.ok(await until(terminal, 150000, 150));
  proof.finished = mark();
  await until(() => Object.values(remaining()).every((n) => n === 0), 4000, 150);
  proof.afterSession = remaining();
  stage = "tabs-image";
  await page
    .locator("[data-chat-column]")
    .screenshot({ path: join(out, "live-child-stop-tabs.png") });
} catch (error) {
  fail(error);
} finally {
  if (started && proof.failures.length) {
    stage = "stop-all";
    try {
      db ??= openDB();
      if (!terminal()) {
        await stopAll(page).click({ timeout: 5000 });
        assert.ok(await until(terminal, 10000));
        proof.cleanupStop = true;
      }
    } catch (error) {
      fail(error);
    }
  }
  clearInterval(tracker);
  proof.trackedGroups = { codex: groups.codex.size, claude: groups.claude.size };
  stage = "close";
  try {
    db?.close();
    await app?.close();
  } catch (error) {
    fail(error);
  }
  if (control) {
    stage = "chromium-log";
    try {
      const raw = readFileSync(join(home, "net.json"), "utf8");
      proof.chromium = chromiumNetwork(raw, control);
      assert.ok(proof.controlBlocked);
      checkChromium(proof.chromium);
    } catch (error) {
      fail(error);
    }
  }
  stage = "post-exit";
  try {
    proof.afterExit = remaining();
    proof.gitUnchanged =
      !!head &&
      git("rev-parse", "HEAD") === head &&
      git("status", "--porcelain", "--ignored", "--untracked-files=all") === "";
    db = openDB();
    proof.status = status();
    proof.runs = runs();
    proof.events = rows("SELECT agent,kind,seq FROM events ORDER BY seq");
    const sessions = rows("SELECT members FROM sessions");
    proof.routing =
      sessions.length === 1 &&
      JSON.parse(sessions[0].members).length === team.length &&
      JSON.parse(sessions[0].members).every(
        ({ role, target, paths }, i) =>
          role === team[i][0] &&
          target.provider === team[i][1] &&
          target.connectionId === team[i][1] &&
          target.modelId === team[i][2] &&
          paths.length === 0,
      );
    const result = rows("SELECT result FROM runs WHERE agent=2")[0]?.result;
    proof.correct = typeof result === "string" && result.trim() === String(137 * 29 + 18);
    if (!proof.correct)
      proof.answerShape = {
        type: result === null ? "null" : typeof result,
        length: typeof result === "string" ? result.length : null,
        digitsOnly: typeof result === "string" && /^[0-9]+$/.test(result.trim()),
      };
    if (!proof.correct && typeof result === "string" && /^[0-9]{4}$/.test(result.trim())) {
      const chunks = rows("SELECT text FROM events WHERE agent=2 AND kind='stream' ORDER BY seq");
      const difference = Math.abs(Number(result) - (137 * 29 + 18));
      proof.answerShape.streamMatchesResult = chunks.length
        ? chunks.map((row) => row.text).join("") === result
        : null;
      proof.answerShape.largestMatchingMultiple =
        [1000, 100, 10].find((n) => difference % n === 0) ?? "none";
    }
    const seq = (agent, kind) =>
      proof.events.find((e) => e.agent === agent && e.kind === kind)?.seq;
    const stop = proof.stop?.seq;
    proof.checks = {
      integrity: rows("PRAGMA integrity_check")[0].integrity_check === "ok",
      expectedFailure: proof.status === "failed",
      runStates:
        proof.runs.length === 3 &&
        proof.runs.every(
          (r, i) =>
            r.agent === i &&
            r.attempt === 1 &&
            r.status === ["succeeded", "cancelled", "succeeded"][i],
        ),
      ordered:
        seq(0, "succeeded") < Math.min(seq(1, "running"), seq(2, "running")) &&
        Math.max(seq(1, "running"), seq(2, "running")) <= stop &&
        stop < seq(1, "cancelled") &&
        seq(1, "cancelled") < seq(2, "succeeded"),
      noRestartOrApply:
        proof.events.filter((e) => e.agent === 0 && e.kind === "running").length === 1 &&
        !proof.events.some((e) =>
          ["diff", "applied", "command", "waiting_approval"].includes(e.kind),
        ),
      overlap:
        proof.observedBoth === true &&
        proof.liveBeforeStop === true &&
        Object.values(proof.beforeStop).every((n) => n > 0),
      noObservedSurvivors:
        !!proof.afterSession &&
        [proof.afterSession, proof.afterExit].every(
          (counts) => counts.claude === 0 && counts.codex === 0,
        ),
      routing: proof.routing,
      correct: proof.correct,
      git: proof.gitUnchanged,
    };
    assert.ok(Object.values(proof.checks).every(Boolean));
  } catch (error) {
    fail(error);
  }
  stage = "cleanup";
  try {
    db?.close();
  } catch (error) {
    fail(error);
  }
  for (const dir of [home, project]) {
    try {
      if (dir) rmSync(dir, { recursive: true, force: true });
    } catch (error) {
      fail(error);
    }
  }
  proof.ok = proof.failures.length === 0;
  writeFileSync(join(out, "live-child-stop.json"), JSON.stringify(proof, null, 2) + "\n");
  console.log(
    JSON.stringify({
      ok: proof.ok,
      failures: proof.failures,
      checks: proof.checks,
      observedBoth: proof.observedBoth,
    }),
  );
}
