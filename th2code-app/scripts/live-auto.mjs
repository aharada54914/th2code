import {
  chooseProject,
  openProviders,
  probe,
  openTeam,
  member,
  closeSettings,
  submit,
  confirmStart,
} from "./packaged-web-ui.mjs";
// Live auto-pool proof on macOS. Operator-run only; sends real inference requests.
//   GEMINI_API_KEY=... [TH2_BINARY=<packaged exe>] [TH2_PROOF=<dir>] \
//     node scripts/live-auto.mjs [--pool=antigravity|codex|mixed]
// Without TH2_BINARY the staged desktop is launched with the local Electron (run `npm run build:desktop` first).
// Proof never contains the key, response text, home paths or CLI output.
import { existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { setTimeout as delay } from "node:timers/promises";
import { _electron as electron } from "playwright";

const TERMINAL = ["succeeded", "failed", "cancelled", "interrupted"];
const TIERS = ["low", "medium", "high"];
// Mirrors contract.ts FAMILIES/modelTiers (a .mjs script cannot import the .ts module).
const FAMILIES = {
  luna: ["low"],
  hydrogen: ["low"],
  sonnet: ["medium"],
  astra: ["medium", "high"],
  opus: ["high"],
  carbon: ["high"],
};
const modelTiers = (id) => {
  const found = new Set(
    String(id)
      .toLowerCase()
      .split(/[^a-z0-9]+/)
      .flatMap((w) => (Object.hasOwn(FAMILIES, w) ? FAMILIES[w] : [])),
  );
  return TIERS.filter((t) => found.has(t));
};
const SECRET = /AIza[\w-]{20,}|sk-[\w-]{16,}|ya29\.[\w.-]+/g;
const pool = process.argv.find((a) => a.startsWith("--pool="))?.slice(7) ?? "antigravity";
const key = process.env.GEMINI_API_KEY?.trim() ?? "";
const proof = { mode: "live-auto", platform: process.platform, arch: process.arch, pool };
let stage = "preflight",
  detail = "",
  app,
  page,
  db,
  profile,
  sessionId;

const redact = (v) => {
  let s = String(v ?? "");
  for (const x of [key, profile, homedir()].filter((x) => x && x.length > 3))
    s = s.split(x).join("<redacted>");
  s = s.replace(SECRET, "<redacted>");
  return (s.split(/Error: /).pop() ?? s).slice(0, 300);
};
const send = async (cmd) => {
  try {
    return await page.evaluate((c) => window.th2.send(c), cmd);
  } catch (e) {
    throw Error(cmd.type + " rejected: " + redact(e?.message ?? e));
  }
};
const rows = (sql, ...p) => db.prepare(sql).all(...p);
const status = () => rows("SELECT status FROM sessions")[0]?.status;
const check = (ok, why) => {
  if (!ok) throw Error(why);
};

try {
  check(process.platform === "darwin", "macOS only");
  check(key, "GEMINI_API_KEY is not set (operator must inject it)");
  check(["antigravity", "codex", "mixed"].includes(pool), "--pool must be antigravity|codex|mixed");
  const binary = process.env.TH2_BINARY && realpathSync(process.env.TH2_BINARY);
  check(
    binary || existsSync(".audit/production/dist/main.cjs"),
    ".audit/production/dist/main.cjs missing: run npm run build:desktop or set TH2_BINARY",
  );

  stage = "launch";
  profile = realpathSync(mkdtempSync(join(tmpdir(), "th2-auto-")));
  const env = { TH2_NODE: process.execPath, GEMINI_API_KEY: key };
  for (const k of ["HOME", "USER", "LOGNAME", "PATH", "SHELL", "LANG", "TMPDIR"])
    if (process.env[k]) env[k] = process.env[k];
  app = await electron.launch({
    ...(binary ? { executablePath: binary } : { cwd: resolve(".") }),
    args: [...(binary ? [] : ["."]), "--user-data-dir=" + profile],
    chromiumSandbox: true,
    env,
    timeout: 30000,
  });
  page = await app.firstWindow({ timeout: 20000 });
  const running = await app.evaluate(({ app }) => ({
    packaged: app.isPackaged,
    profile: app.getPath("userData"),
    noSandboxSwitch: app.commandLine.hasSwitch("no-sandbox"),
  }));
  proof.packaged = running.packaged;
  check(realpathSync(running.profile) === profile, "app is not using the isolated profile");
  check(
    !running.noSandboxSwitch && (!binary || running.packaged),
    "launch is not the sandboxed build",
  );
  const initial = await send({ type: "state" });
  check(initial.sessions.length === 0, "isolated profile already has sessions");

  stage = "project";
  const project = join(profile, "empty-project");
  mkdirSync(project);
  await app.evaluate(({ dialog }, path) => {
    dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [path] });
  }, project);
  await chooseProject(page, project);

  stage = "probe";
  await openProviders(page);
  const providers = pool === "mixed" ? ["antigravity", "codex"] : [pool];
  let state = initial;
  for (const p of providers) {
    state = await probe(page, p);
    check(
      state.models[p]?.length,
      p + " probe returned no models (health: " + redact(state.health[p]) + ")",
    );
    if (p === "antigravity")
      check(state.agyRunnable === true, "antigravity not runnable on this build");
  }
  // Select real probed IDs by model family; prefer stable over preview/experimental builds, then shortest name.
  const pick = (p, family) => {
    const unstable = (x) => /(?:^|[^a-z])(?:preview|exp|experimental|beta)(?:[^a-z]|$)/i.test(x);
    const hits = state.models[p]
      .filter((x) =>
        String(x)
          .toLowerCase()
          .split(/[^a-z0-9]+/)
          .includes(family),
      )
      .sort((a, b) => unstable(a) - unstable(b) || a.length - b.length || a.localeCompare(b));
    check(hits.length, "no probed " + family + " model on " + p);
    return { provider: p, connectionId: p, modelId: hits[0] };
  };
  const agy = () => [pick("antigravity", "carbon"), pick("antigravity", "hydrogen")];
  const cdx = () => [pick("codex", "astra"), pick("codex", "luna")];
  const targets =
    pool === "antigravity"
      ? agy()
      : pool === "codex"
        ? cdx()
        : (([c, h], [a, l]) => [c, a, h, l])(agy(), cdx());
  proof.approvedPool = targets.map((t) => t.connectionId + "/" + t.modelId);
  const inPool = (t) =>
    targets.some(
      (p) =>
        p.provider === t?.provider &&
        p.connectionId === t?.connectionId &&
        p.modelId === t?.modelId,
    );

  stage = "start";
  db = new DatabaseSync(join(profile, "sessions.db"), { readOnly: true });
  const task = [
    "Use only the rule matching the FIRST line of your current message. No tools, files or external data.",
    "Plan only → follow the host plan exactly. Do not calculate. Return the required jobs JSON.",
    "Answer as consultant → compute 17 items × 23 credits. Output only the subtotal as one integer.",
    "Summarize in Japanese → the report is a single integer. Add 9 credits shipping to the consultant subtotal and print only that grand total. No prose, breakdown or formula.",
  ].join("\n");
  await openTeam(page);
  for (const i of [0, 1]) {
    const t = targets[i];
    const row = await member(page, i, t.connectionId, t.modelId);
    check(row.pathsText === "", "unexpected file scope");
    const seconds = page
      .getByRole("group", { name: i ? "子 1" : "親", exact: true })
      .getByLabel(/制限秒数/);
    await seconds.fill("900");
    check((await seconds.inputValue()) === "900", "unexpected time limit");
  }
  await page.getByRole("checkbox", { name: /今回の判定のために/ }).check();
  await page.getByRole("checkbox", { name: /親と子のモデルと推論レベルを自動選択/ }).check();
  const options = page.locator("label").filter({ hasText: "前回の判定で" });
  const names = targets.map((t) => t.connectionId + " / " + t.modelId);
  for (const name of names)
    await options
      .filter({ hasText: name + "（前回" })
      .getByRole("checkbox")
      .check();
  check(
    (await options.getByRole("checkbox", { checked: true }).count()) === targets.length,
    "unexpected auto pool size",
  );
  await closeSettings(page);
  await submit(page, task);
  await confirmStart(page, project, [
    "親と子を自動選択",
    ...names,
    "lead / " + names[0] + " · 900秒",
    "custom / " + names[1] + " · 900秒",
  ]);
  await page.getByRole("button", { name: /^#1 custom · .+ を停止$/ }).waitFor({ timeout: 120000 });
  const started = await send({ type: "state" });
  sessionId = started.sessions[0]?.id ?? rows("SELECT id FROM sessions")[0]?.id;
  check(sessionId, "start returned without a session");
  proof.decisionAtStart = redact(started.decision);

  stage = "finish";
  const until = Date.now() + 30 * 60_000;
  while (Date.now() < until && !TERMINAL.includes(status())) await delay(500);
  proof.status = status();
  check(TERMINAL.includes(proof.status), "session did not finish within 30 minutes");

  stage = "session";
  const sessions = rows("SELECT id,members,status FROM sessions");
  check(sessions.length === 1 && sessions[0].id === sessionId, "expected exactly one session");
  const members = JSON.parse(sessions[0].members);
  proof.persistedTargets = members.map((m) => ({
    role: m.role,
    target: m.target?.connectionId + "/" + m.target?.modelId,
    effort: m.target?.effort ?? null,
  }));
  check(
    members.length === 2 && members[0].role === "lead" && members[1].role === "custom",
    "persisted roles are not lead+custom",
  );
  check(
    members.every((m) => inPool(m.target) && !m.paths.length),
    "persisted target outside the approved pool or with paths",
  );
  check(!/"auto"/.test(sessions[0].members), "auto pool leaked into persisted members");

  stage = "jobs";
  const runs = rows(
    "SELECT agent,attempt,status,result FROM runs WHERE sessionId=? ORDER BY rowid",
    sessionId,
  );
  proof.runs = runs.map(({ agent, attempt, status }) => ({ agent, attempt, status }));
  const failed = runs.find((r) => r.status !== "succeeded");
  check(
    !failed,
    "run agent " + failed?.agent + " " + failed?.status + ": " + redact(failed?.result),
  );
  check(proof.status === "succeeded", "session status " + proof.status);
  check(
    JSON.stringify(runs.map((r) => r.agent)) === "[0,1,0]" && runs.every((r) => r.attempt === 1),
    "unexpected run sequence",
  );
  const [plan, child, final] = runs.map((r) => String(r.result ?? "").trim());
  let jobs;
  try {
    jobs = JSON.stringify(JSON.parse(plan.replace(/^```(?:json)?\s*|\s*```$/g, "")));
  } catch {}
  check(jobs === '{"jobs":[1]}', 'lead plan was not {"jobs":[1]} (text withheld)');
  proof.successfulJobs = new Set(runs.map((r) => r.agent)).size;
  // Tolerate markdown/punctuation/thousands separators, but require exactly one integer and the right value.
  const integer = (t) => {
    const n = t.replace(/(\d),(?=\d{3}\b)/g, "$1").match(/-?\d+/g);
    return n?.length === 1 ? Number(n[0]) : NaN;
  };
  proof.childAnswerValid = integer(child) === 391;
  proof.leadAnswerValid = integer(final) === 400;
  check(
    proof.successfulJobs === 2 && proof.childAnswerValid && proof.leadAnswerValid,
    "child total 391 / lead grand total 400 not returned (text withheld)",
  );
  const delivered = rows("SELECT delivered FROM outbox WHERE sessionId=?", sessionId);
  check(
    delivered.length === 1 && delivered[0].delivered === 1,
    "child result was not delivered to the lead",
  );
  proof.noTools =
    rows(
      "SELECT count(*) AS n FROM events WHERE sessionId=? AND kind IN ('command','applied','diff','waiting_approval')",
      sessionId,
    )[0].n === 0;
  check(proof.noTools, "tool/file events recorded for a no-file task");

  stage = "routing";
  const finalState = await send({ type: "state" });
  const routing = finalState.routing;
  check(
    Array.isArray(routing?.assignments) && Array.isArray(routing?.pool),
    "state.routing missing or malformed",
  );
  const quotaOk = (q) =>
    q === undefined || (typeof q === "number" && Number.isFinite(q) && q >= 0 && q <= 100);
  const poolKeys = routing.pool.map((p) => p.connectionId + "/" + p.modelId).sort();
  check(
    JSON.stringify(poolKeys) === JSON.stringify([...proof.approvedPool].sort()),
    "routing pool differs from the approved pool",
  );
  check(
    routing.pool.every((p) => quotaOk(p.quota)),
    "routing pool has a non-numeric or out-of-range quota",
  );
  check(
    routing.assignments.length === members.length,
    "routing does not report exactly one assignment per member",
  );
  proof.routing = members.map((m, i) => {
    const a = routing.assignments.find((x) => x.agent === i);
    const at = "assignment " + i + ": ";
    check(a, at + "missing");
    check(a.role === m.role, at + "role differs from persisted member");
    check(
      a.connectionId === m.target.connectionId && a.modelId === m.target.modelId,
      at + "target differs from persisted selection",
    );
    check(
      typeof a.score === "number" && Number.isFinite(a.score) && a.score >= 0 && a.score <= 1,
      at + "score is not a number in [0,1]",
    );
    check(
      a.tier === (a.score < 0.3 ? "low" : a.score < 0.7 ? "medium" : "high"),
      at + "tier does not match score",
    );
    check(
      TIERS.includes(a.tier) && modelTiers(a.modelId).includes(a.tier),
      at + "tier " + a.tier + " does not fit " + a.modelId,
    );
    const official = finalState.efforts?.[a.connectionId]?.[a.modelId] ?? [];
    check(
      a.effort === (official.includes(a.tier) ? a.tier : undefined),
      at + "effort is not the officially supported tier effort",
    );
    check(
      (m.target.effort ?? undefined) === a.effort,
      at + "persisted effort differs from the routed effort",
    );
    check(quotaOk(a.quota), at + "quota is non-numeric or out of range");
    check(a.quota !== 0, at + "selected a model with zero quota");
    check(typeof a.reason === "string" && a.reason.trim(), at + "no reason");
    return {
      agent: i,
      role: a.role,
      score: a.score,
      tier: a.tier,
      target: a.connectionId + "/" + a.modelId,
      effort: a.effort ?? null,
      officialEfforts: official,
      quota: a.quota ?? null,
    };
  });
  const known = [...routing.assignments, ...routing.pool].filter(
    (x) => typeof x.quota === "number",
  );
  proof.knownQuotas = known.length;
  check(known.length > 0, "no real numeric quota known in routing");

  stage = "secrets";
  const dump =
    ["sessions", "events", "runs", "outbox"]
      .map((t) => JSON.stringify(rows("SELECT * FROM " + t)))
      .join("") + JSON.stringify(finalState);
  proof.noKeyInStoreOrState = !dump.includes(key) && !dump.match(SECRET);
  check(proof.noKeyInStoreOrState, "API key or token-shaped secret found in store or state");
  stage = "done";
} catch (e) {
  detail = redact(e?.message ?? e);
} finally {
  const failedAt = stage === "done" ? null : stage;
  try {
    if (sessionId && db && !TERMINAL.includes(status()))
      await send({ type: "stop", sessionId, agent: 0 });
    else if (page && failedAt === "start") await send({ type: "stopDecision" });
  } catch {}
  db?.close();
  try {
    await app?.close();
  } catch {}
  if (profile) {
    rmSync(profile, { recursive: true, force: true });
    proof.profileRemoved = !existsSync(profile);
  }
  proof.ok = !failedAt && proof.profileRemoved !== false;
  if (!proof.ok)
    proof.failure = { stage: failedAt ?? "cleanup", detail: detail || "profile cleanup failed" };
  let out = JSON.stringify(proof, null, 2);
  if ((key && out.includes(key)) || out.match(SECRET))
    out = JSON.stringify({
      mode: "live-auto",
      ok: false,
      failure: { stage: "redaction", detail: "proof contained the key; withheld" },
    });
  if (process.env.TH2_PROOF) {
    mkdirSync(process.env.TH2_PROOF, { recursive: true });
    writeFileSync(join(process.env.TH2_PROOF, "live-auto.json"), out + "\n", { mode: 0o600 });
  }
  console.log(out);
  process.exitCode = JSON.parse(out).ok ? 0 : 1;
}
