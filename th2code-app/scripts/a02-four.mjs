import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { buildSync } from "esbuild";
import { parentReport } from "./parent-report.mjs";

export const providers = ["codex", "claude-code", "gemini-api", "antigravity"];
const roles = ["lead", "implement", "test", "review"];
export const paths = ["src/label.js", "test/label.test.js"];
const scopes = [paths, [paths[0]], [paths[1]], paths];
export const sha = (s) => createHash("sha256").update(s).digest("hex");
const fixture = (path) => readFileSync(join("fixture", path), "utf8");
export const task = fixture("USER-TASK.md").trim();
const parse = (s) =>
  JSON.parse(
    s
      .trim()
      .replace(/^```(?:json)?\s*/, "")
      .replace(/\s*```$/, ""),
  );

export function checkSelection(models, draft, state) {
  assert.equal(models.length, 4);
  assert.equal(new Set(models).size, 4);
  assert.equal(draft.length, 4);
  for (const [i, p] of providers.entries()) {
    assert.ok(
      typeof models[i] === "string" && models[i].trim() && state.models[p].includes(models[i]),
    );
    const m = draft[i];
    assert.deepEqual(
      [m.role, m.provider, m.modelId, m.pathsText.split("\n")],
      [roles[i], p, models[i], scopes[i]],
    );
  }
  checkIsolation(state);
}

// A hypothetical health label is useful for offline verifier fixtures only.
// The live runner also requires a matching production bundle before launch.
const isolation = /^(?:ACP 接続済み・)?(?:操作の)?隔離(?:を)?確認済み。?$/;
export function checkIsolation(state) {
  assert.match(state.health.antigravity ?? "", isolation);
}

// Mirror scripts/build.mjs main entry without writing dist or using replay.
// Bind the packaged guard to the actual checked-out product, not a label
// supplied by the caller or an allow-list of previously checked builds.
export function productionMain() {
  return Buffer.from(
    buildSync({
      bundle: true,
      minify: true,
      legalComments: "eof",
      entryPoints: ["host/main.ts"],
      platform: "node",
      external: ["electron"],
      format: "cjs",
      outfile: "dist/main.cjs",
      write: false,
      define: { "import.meta.dirname": "__dirname", TEST_PROJECT: '""' },
    }).outputFiles[0].contents,
  );
}

export function decodeMain(bytes) {
  return bytes
    .toString()
    .replace(/\\u([\da-f]{4})/gi, (_, s) => String.fromCharCode(Number.parseInt(s, 16)));
}

let checkedBuild;
export function preflight(keyPresent, bytes) {
  checkedBuild ??= sha(productionMain());
  const main = decodeMain(bytes);
  const denied = main.includes("Antigravity は操作の隔離を確認できないため実行できません");
  const candidateOnly = main.includes("ACP 接続済み・候補のみ。");
  return [
    ...(!keyPresent ? ["GEMINI_API_KEY 未設定"] : []),
    ...(sha(bytes) !== checkedBuild ? ["本番ソースと配布版が不一致"] : []),
    ...(denied ? ["Antigravity 本番実行拒否（操作の隔離未確認）"] : []),
    ...(candidateOnly ? ["Antigravity は候補取得のみ"] : []),
    ...(!denied && !candidateOnly && !main.split('"').some((s) => isolation.test(s))
      ? ["Antigravity 隔離の肯定表示なし"]
      : []),
    ...(main.includes("TH2_FIXTURE") ? ["試験用ビルド"] : []),
  ];
}

// Reconstruct the host's full-file patch from the two actual output files.
function patch(files) {
  const hunk = (s, prefix) =>
    s
      .replace(/\n$/, "")
      .split("\n")
      .map((line) => `${prefix}${line}\n`)
      .join("") + (s.endsWith("\n") ? "" : "\\ No newline at end of file\n");
  const size = (s) => s.replace(/\n$/, "").split("\n").length;
  return paths
    .map((p, i) => {
      const old = fixture(p),
        updated = files[i];
      assert.ok(updated.trim() && old !== updated);
      if (i === 1) assert.ok(updated.startsWith(old) && updated.slice(old.length).trim());
      return (
        "--- a/" +
        p +
        "\n+++ b/" +
        p +
        "\n@@ -1," +
        size(old) +
        " +1," +
        size(updated) +
        " @@\n" +
        hunk(old, "-") +
        hunk(updated, "+")
      );
    })
    .join("");
}

// Input is a fresh session's DB rows and the on-disk files, not a prior
// script's summary flags. Only the redacted projection is written by the UI runner.
export function verifyFour({ models, draft, state, session, events, runs, deliveries, files }) {
  checkSelection(models, draft, state);
  assert.equal(session.status, "succeeded");
  assert.ok(
    session.id && [...events, ...runs, ...deliveries].every((r) => r.sessionId === session.id),
  );
  assert.equal(new Set(runs.map((r) => r.id)).size, 5);
  assert.equal(session.task, task);
  const members = JSON.parse(session.members);
  assert.equal(members.length, 4);
  for (const [i, p] of providers.entries()) {
    assert.deepEqual(members[i].target, {
      provider: p,
      connectionId: p,
      modelId: models[i],
    });
    assert.equal(members[i].role, roles[i]);
    assert.deepEqual(members[i].paths, scopes[i]);
  }
  assert.deepEqual(
    runs.map((r) => [r.agent, r.attempt, r.status]).sort(([a], [b]) => a - b),
    [0, 0, 1, 2, 3].map((i) => [i, 1, "succeeded"]),
  );
  assert.deepEqual(
    deliveries.map((d) => [d.agent, d.delivered]).sort(([a], [b]) => a - b),
    [
      [1, 1],
      [2, 1],
      [3, 1],
    ],
  );
  for (const d of deliveries) {
    const run = runs.find((r) => r.id === d.run);
    assert.equal(run.agent, d.agent);
    assert.deepEqual(JSON.parse(d.message), [d.agent, "succeeded", run.result]);
  }
  const active = new Map(),
    finished = [];
  const order = [];
  for (const [i, e] of events.entries()) {
    assert.equal(e.seq, i + 1);
    assert.ok([0, 1, 2, 3].includes(e.agent));
    if (["stream", "budget", "waiting_approval"].includes(e.kind)) continue;
    const a = e.agent;
    if (e.kind === "running") {
      assert.equal(e.text, `${providers[a]} / ${models[a]} · #1`);
      assert.ok(!active.has(a));
      active.set(a, false);
    } else if (e.kind === "usage") {
      assert.equal(active.get(a), false);
      active.set(a, true);
    } else if (e.kind === "succeeded") {
      assert.equal(active.get(a), true);
      active.delete(a);
      finished.push(e);
    } else assert.ok(["user", "diff", "command", "review", "applied"].includes(e.kind));
    if (e.kind !== "usage") order.push(`${a}:${e.kind}`);
  }
  assert.deepEqual(order.slice(0, 3), ["0:user", "0:running", "0:succeeded"]);
  assert.deepEqual(order.slice(3, 5).sort(), ["1:running", "2:running"]);
  assert.deepEqual(order.slice(5, 7).sort(), ["1:succeeded", "2:succeeded"]);
  assert.deepEqual(order.slice(7), [
    "0:diff",
    "0:command",
    "0:command",
    "3:review",
    "3:running",
    "3:succeeded",
    "0:applied",
    "0:running",
    "0:succeeded",
  ]);
  for (const reply of finished) {
    assert.ok(reply.text.trim());
    assert.equal(runs.filter((r) => r.agent === reply.agent && r.result === reply.text).length, 1);
  }
  // The production planner accepts the exact delegated index list only.
  assert.deepEqual(parse(finished[0].text), { jobs: [1, 2, 3] });
  const verdict = parse(finished[3].text);
  assert.ok(verdict.ok === true && typeof verdict.summary === "string" && verdict.summary.trim());
  const get = (kind) => events.find((e) => e.kind === kind).text;
  assert.equal(get("user"), task);
  const diff = patch(files),
    hash = sha(diff);
  assert.equal(get("diff"), diff);
  assert.equal(get("review"), hash);
  assert.equal(get("applied"), hash);
  const outputs = events.filter((e) => e.kind === "command").map((e) => e.text);
  const commands = outputs.map((s) => s.split("\n")[0]);
  assert.deepEqual(commands, ["旧実装 + 新テスト exit 1", "node --test exit 0"]);
  assert.match(outputs[0], /ERR_ASSERTION/);
  const totals =
    /^(ℹ|#) tests ([1-9]\d*)\r?\n\1 suites \d+\r?\n\1 pass \2\r?\n\1 fail 0\r?\n\1 cancelled 0\r?\n\1 skipped 0\r?\n\1 todo 0\r?$/m;
  assert.match(outputs[1], totals);
  const summary = finished[4].text;
  const prefix = `【ホスト実測】\n${commands[0]}\n統合版 ${commands[1]}\nレビュー済み差分 SHA-256 ${hash}\n${diff}\n【親モデルの回答】\n`;
  assert.ok(summary.startsWith(prefix));
  const report = summary.slice(prefix.length);
  assert.deepEqual(parentReport(report), {
    summaryHasControl: true,
    summaryHasExit: true,
  });
  assert.match(report, /trim|前後の空白/);
  return {
    members,
    commands,
    modelReportsExits: true,
    delivered: deliveries.length,
    hashes: {
      diff: hash,
      review: get("review"),
      applied: get("applied"),
      files: files.map(sha),
      summary: sha(summary),
    },
    parentIncludesDiff: true,
    reviewApproved: true,
    parallel: true,
    events: events
      .filter((e) => e.kind !== "stream")
      .map(({ seq, agent, kind }) => ({ seq, agent, kind })),
  };
}
