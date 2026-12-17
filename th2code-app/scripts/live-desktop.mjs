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
import { parentReport } from "./parent-report.mjs";
import { _electron as electron } from "playwright";
import { createHash } from "node:crypto";
import { DatabaseSync } from "node:sqlite";
import { join, resolve } from "node:path";
import { tmpdir } from "node:os";
import { mkdtempSync, rmSync, writeFileSync, readFileSync } from "node:fs";
import { strict as assert } from "node:assert";
import { fixture } from "./fixture.mjs";
const [binary, ...args] = process.argv.slice(2);
const mixed = args[0] === "--mixed";
const models = mixed ? args.slice(1) : args;
const providers = mixed ? ["codex", "claude-code", "codex", "claude-code"] : Array(4).fill("codex");
assert.equal(models.length, 4);
assert.equal(new Set(models).size, 4);
const home = mkdtempSync(join(tmpdir(), "th2-real-"));
const project = fixture();
const env = { ...process.env, TH2_NODE: process.execPath };
delete env.GEMINI_API_KEY;
delete env.TH2_GEMINI_SECONDARY_KEY;
const out =
  process.env.TH2_EVIDENCE_PATH ?? "artifacts/verification/live-desktop" + (mixed ? "-mixed" : "");
let app, db;
try {
  app = await electron.launch({
    chromiumSandbox: true,
    executablePath: resolve(binary),
    args: ["--user-data-dir=" + home],
    env,
  });
  const page = await app.firstWindow();
  page.setDefaultTimeout(30000);
  await app.evaluate(({ dialog }, path) => {
    dialog.showOpenDialog = async () => ({
      canceled: false,
      filePaths: [path],
    });
  }, project);
  await chooseProject(page, project);
  await openProviders(page);
  for (const id of mixed ? ["codex", "claude-code"] : ["gemini-api", "antigravity", "codex"]) {
    const state = await probe(page, id);
    if (providers.includes(id)) assert.ok(state.models[id].length);
  }
  await openTeam(page);
  const paths = ["src/label.js", "test/label.test.js"];
  const roles = ["lead", "implement", "test", "review"];
  const scopes = [paths, [paths[0]], [paths[1]], paths];
  for (const [i, model] of models.entries())
    await member(page, i, providers[i], model, roles[i], scopes[i]);
  await closeSettings(page);
  await submit(page, readFileSync(join(project, "USER-TASK.md"), "utf8"));
  await confirmStart(
    page,
    project,
    models.map(
      (m, i) => roles[i] + " / " + providers[i] + " / " + m + " · 600秒 · " + scopes[i].join(", "),
    ),
  );
  await page
    .getByRole("button", { name: "#1 implement · " + models[1] + " を停止", exact: true })
    .waitFor();
  db = new DatabaseSync(join(home, "sessions.db"), { readOnly: true });
  const status = () => db.prepare("select status from sessions").get()?.status;
  for (let i = 0; i < 300 && !["failed", "cancelled", "succeeded"].includes(status()); i++)
    await new Promise((r) => setTimeout(r, 1000));
  const events = db.prepare("select agent,kind,seq,text from events order by seq").all();
  const first = (k) => events.find((e) => e.kind === k);
  const commands = events.filter((e) => e.kind === "command").map((e) => e.text.split("\n")[0]);
  const hashes = {
    diff: first("diff") && createHash("sha256").update(first("diff").text).digest("hex"),
    review: first("review")?.text,
    applied: first("applied")?.text,
  };
  const match = !!hashes.diff && hashes.diff === hashes.review && hashes.review === hashes.applied;
  const updated = readFileSync(join(project, "src/label.js"), "utf8").includes(".trim()");
  const summary = events.filter((e) => e.agent === 0 && e.kind === "succeeded")[1]?.text ?? "";
  const members = JSON.parse(db.prepare("select members from sessions").get().members);
  const sequence = (agent, kind) => events.find((e) => e.agent === agent && e.kind === kind)?.seq;
  const parallel =
    Math.max(...[1, 2].map((i) => sequence(i, "running"))) <
    Math.min(...[1, 2].map((i) => sequence(i, "succeeded")));
  const reviewedAfterTests =
    events.filter((e) => e.kind === "command").at(-1)?.seq < sequence(3, "review") &&
    sequence(3, "review") < sequence(0, "applied");
  const result = {
    models,
    providers,
    members,
    parallel,
    reviewedAfterTests,
    projectPicker: "injected fixture path",
    status: status(),
    commands,
    hashes,
    match,
    updated,
    ...parentReport(summary),
    summary: summary.slice(0, 1600),
    events: events
      .filter((e) => e.kind !== "stream")
      .map(({ agent, kind, seq }) => ({ agent, kind, seq })),
  };
  writeFileSync(out + ".json", JSON.stringify(result, null, 2));
  if (status() !== "succeeded")
    console.error(
      events
        .filter((e) => ["error", "failed", "command"].includes(e.kind))
        .map((e) => e.text.slice(-1400)),
    );
  assert.equal(status(), "succeeded");
  assert.deepEqual(
    members.map((m) => m.target.provider),
    providers,
  );
  assert.deepEqual(
    members.map((m) => m.target.connectionId),
    providers,
  );
  assert.deepEqual(
    members.map((m) => m.target.modelId),
    models,
  );
  assert.deepEqual(
    members.map((m) => m.role),
    ["lead", "implement", "test", "review"],
  );
  assert.ok(parallel && reviewedAfterTests);
  assert.ok(match && updated && result.summaryHasExit && result.summaryHasControl);
  assert.match(summary, /trim|前後の空白/);
  assert.deepEqual(commands, ["旧実装 + 新テスト exit 1", "node --test exit 0"]);
  await page.screenshot({ path: out + ".png" });
  console.log("PASS real packaged 4-model", providers);
} finally {
  db?.close();
  await app?.close();
  for (const p of [project, home]) rmSync(p, { recursive: true, force: true });
}
