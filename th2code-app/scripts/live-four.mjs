// node scripts/live-four.mjs --preflight <packaged binary> <asar.json>
// --live additionally takes output.json and four explicit model IDs in role order.
import assert from "node:assert/strict";
import {
  chooseProject,
  closeSettings,
  openProviders,
  openTeam,
  probe,
  member,
  submit,
  confirmStart,
} from "./packaged-web-ui.mjs";
import {
  readFileSync,
  realpathSync,
  mkdtempSync,
  rmSync,
  writeFileSync,
  existsSync,
} from "node:fs";
import { join, dirname } from "node:path";
import { tmpdir } from "node:os";
import { DatabaseSync } from "node:sqlite";
import { setTimeout as delay } from "node:timers/promises";
import { extractFile } from "@electron/asar";
import { fixture } from "./fixture.mjs";
import {
  checkIsolation,
  checkSelection,
  decodeMain,
  preflight,
  providers,
  paths,
  sha,
  task,
  verifyFour,
} from "./a02-four.mjs";

async function main() {
  const [mode, input, binding, out, ...models] = process.argv.slice(2);
  assert.ok(["--preflight", "--live"].includes(mode));
  const binary = realpathSync(input);
  const archive = join(
    dirname(binary),
    process.platform === "darwin" ? "../Resources" : "resources",
    "app.asar",
  );
  const release = JSON.parse(readFileSync(binding, "utf8"));
  const asar = sha(readFileSync(archive));
  assert.equal(asar, release.sha256);
  assert.equal(release.build, "PASS");
  assert.equal(release.privacy, "PASS");
  assert.match(release.commit, /^[a-f0-9]{40}$/);
  const source = extractFile(archive, "dist/main.cjs");
  const blockers = preflight(Boolean(process.env.GEMINI_API_KEY?.trim()), source);
  const build = {
    commit: release.commit,
    main: sha(source),
    asar,
    binary: sha(readFileSync(binary)),
  };
  if (blockers.length || mode === "--preflight") {
    console.log(JSON.stringify({ ...build, blockers, launched: false, inference: false }));
    if (blockers.length) process.exitCode = 2;
    return;
  }
  assert.ok(
    out &&
      !existsSync(out) &&
      models.length === 4 &&
      new Set(models).size === 4 &&
      models.every((m) => m.trim()),
  );
  const { _electron } = await import("playwright");
  const home = mkdtempSync(join(tmpdir(), "th2-four-"));
  let app, db, project;
  try {
    const env = { TH2_NODE: process.execPath };
    for (const k of [
      "HOME",
      "USER",
      "PATH",
      "LOGNAME",
      "TMPDIR",
      "TEMP",
      "TMP",
      "SystemRoot",
      "APPDATA",
      "LOCALAPPDATA",
      "USERPROFILE",
      "SHELL",
      "LANG",
      "GEMINI_API_KEY",
    ])
      if (process.env[k]) env[k] = process.env[k];
    app = await _electron.launch({
      chromiumSandbox: true,
      executablePath: binary,
      args: [`--user-data-dir=${home}`],
      env,
    });
    assert.ok(
      await app.evaluate(
        ({ app }, path) =>
          app.isPackaged && app.getPath("exe") === path && !app.commandLine.hasSwitch("no-sandbox"),
        binary,
      ),
    );
    const page = await app.firstWindow();
    const send = (cmd) => page.evaluate((c) => window.th2.send(c), cmd);
    const initial = await send({ type: "state" });
    assert.equal(initial.sessions.length, 0);
    await openProviders(page);
    for (const p of ["antigravity", ...providers.slice(0, 3)]) {
      const s = await probe(page, p);
      assert.ok(s.models[p].includes(models[providers.indexOf(p)]));
      if (p === "antigravity") {
        checkIsolation(s);
        assert.ok(decodeMain(source).includes(JSON.stringify(s.health[p])));
      }
    }
    await closeSettings(page);
    project = fixture();
    await app.evaluate(({ dialog }, path) => {
      dialog.showOpenDialog = async () => ({
        canceled: false,
        filePaths: [path],
      });
    }, project);
    await chooseProject(page, project);
    await openProviders(page);
    await openTeam(page);
    const draft = [];
    const roles = ["lead", "implement", "test", "review"];
    const scopes = [paths, [paths[0]], [paths[1]], paths];
    for (const [i, model] of models.entries())
      draft.push(await member(page, i, providers[i], model, roles[i], scopes[i]));
    await closeSettings(page);
    const state = await send({ type: "state" });
    checkSelection(models, draft, state);
    db = new DatabaseSync(join(home, "sessions.db"), { readOnly: true });
    const rows = (q) => db.prepare(q).all();
    await submit(page, task);
    await confirmStart(
      page,
      project,
      draft.map(
        (m) =>
          m.role +
          " / " +
          m.provider +
          " / " +
          m.modelId +
          " · 600秒 · " +
          m.pathsText.split("\n").join(", "),
      ),
    );
    await page
      .getByRole("button", {
        name: "#1 implement · " + models[1] + " を停止",
        exact: true,
      })
      .waitFor();
    const until = Date.now() + 3600000;
    while (
      Date.now() < until &&
      !["failed", "cancelled", "succeeded", "interrupted"].includes(
        rows("select status from sessions")[0]?.status,
      )
    )
      await delay(500);
    const sessions = rows("select * from sessions");
    assert.equal(sessions.length, 1);
    assert.equal(realpathSync(sessions[0].project), realpathSync(project));
    const result = verifyFour({
      models,
      draft,
      state,
      session: sessions[0],
      events: rows("select * from events order by seq"),
      runs: rows("select * from runs order by rowid"),
      deliveries: rows(
        "select runs.agent,outbox.* from outbox left join runs on runs.id=outbox.run order by agent",
      ),
      files: paths.map((p) => readFileSync(join(project, p), "utf8")),
    });
    writeFileSync(out, JSON.stringify({ ...build, ...result }, null, 2), {
      flag: "wx",
      mode: 0o600,
    });
  } finally {
    db?.close();
    try {
      await app?.close();
    } finally {
      for (const p of [home, project]) if (p) rmSync(p, { recursive: true, force: true });
    }
  }
}
main().catch(() => {
  console.error("A02 準備または証拠の検証に失敗しました。");
  process.exitCode = 1;
});
