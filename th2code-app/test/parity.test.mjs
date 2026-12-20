import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { test } from "node:test";
import { gzipSync } from "node:zlib";

const sha = (input) => createHash("sha256").update(input).digest("hex");
const build = "a".repeat(40);
const reviewer = "Opus 5.5";
const dir = "aaaaaaa/opus";
const verdict = `${dir}/verdict.json`;
function fixture(t, blocked) {
  const cwd = mkdtempSync(join(tmpdir(), "parity-"));
  t.after(() => rmSync(cwd, { recursive: true, force: true }));
  const root = join(cwd, "artifacts/verification");
  mkdirSync(join(root, dir), { recursive: true });
  mkdirSync(join(cwd, "docs"));
  const write = (name, content) => writeFileSync(join(root, name), content);
  const rows = [];
  write("proof.txt", "evidence");
  for (let n = 1; n <= 18; n++) {
    const id = `A${String(n).padStart(2, "0")}`;
    const status =
      id === blocked
        ? "BLOCKED"
        : id === "A12"
          ? "FAIL"
          : ["A01", "A04", "A05"].includes(id)
            ? "PASS"
            : "BLOCKED";
    write(
      `${id}.json`,
      JSON.stringify({
        id,
        build,
        status,
        detail: "legacy",
        evidence: ["proof.txt"],
      }),
    );
    rows.push("|[" + id + "](../artifacts/verification/" + id + ".json)|" + status + "|legacy|");
  }
  writeFileSync(join(cwd, "docs/acceptance.md"), rows.join("\n"));
  execFileSync(process.execPath, [resolve("scripts/acceptance.mjs"), "--write-index"], { cwd });
  const before = readFileSync(join(root, "acceptance-index.json"));
  const request = `review ${build}`;
  write(`${dir}/request.txt.gz`, gzipSync(request));
  const metadata = { model: "claude-opus-5-5", requestSha256: sha(request) };
  write(`${dir}/metadata.json`, JSON.stringify(metadata));
  const systems = { macos: "PASS", windows: "PASS", linux: "PASS" };
  const review = {
    build,
    reviewer,
    status: "PASS",
    detail: '引用 "a": b',
    checks: {
      A02: { parallel: "PASS" },
      A07: { stop: "PASS" },
      A10: { t3Network: "PASS", t3Collection: "PASS" },
      A11: { ...systems },
      A12: { codex: "PASS", claude: "PASS", antigravity: "PASS" },
      A15: { ...systems },
    },
  };
  function save(raw = JSON.stringify(review), override = {}) {
    write(verdict, raw);
    write(
      "parity.json",
      JSON.stringify({
        build,
        reviewer,
        verdict,
        sha256: sha(raw),
        ...override,
      }),
    );
  }
  function run(expected, ...args) {
    const result = spawnSync(process.execPath, [resolve("scripts/parity.mjs"), ...args], {
      cwd,
      encoding: "utf8",
    });
    assert.equal(result.status, expected, result.stderr || result.stdout);
    assert.deepEqual(readFileSync(join(root, "acceptance-index.json")), before);
    if (expected) assert.match(result.stderr, /parity gate closed/);
    else assert.equal(JSON.parse(result.stdout).status, "PASS");
  }
  save();
  return { review, save, run, write, metadata, root };
}

test("legacy blockers outside the inherited scope stay intact", (t) => {
  const { run, write } = fixture(t);
  run(0, "--build", build);
  run(1, "--build", "b".repeat(40));
  run(1, "--write-index");
  write("proof.txt", "changed");
  run(1);
});
for (const id of ["A01", "A04", "A05"])
  test(`requires inherited PASS ${id}`, (t) => fixture(t, id).run(1));

test("all parts are individually required and cannot be waived by overall PASS", (t) => {
  const { review, save, run } = fixture(t);
  for (const group of Object.values(review.checks)) {
    for (const part of Object.keys(group)) {
      delete group[part];
      save();
      run(1);
      group[part] = "BLOCKED";
      save();
      run(1);
      group[part] = "PASS";
    }
  }
  review.status = "FAIL";
  save();
  run(1);
  review.status = "PASS";
  review.checks.A12.antigravity = true;
  save();
  run(1);
  delete review.checks.A12.antigravity;
  review.checks.A12.gemini = "PASS";
  save();
  run(1);
  delete review.checks.A12;
  save();
  run(1);
});
test("rejects stale, malformed or ambiguous formal decisions", (t) => {
  const { review, save, run, write, root } = fixture(t);
  const raw = JSON.stringify(review);
  save(raw.replace('"status":', '"status":"FAIL","status":'));
  run(1);
  save(raw, { verdict: "aaaaaaa/../verdict.json" });
  run(1);
  save(raw, { sha256: "b".repeat(64) });
  run(1);
  save(raw, { reviewer: "different" });
  run(1);
  for (const delta of [{ build: "b".repeat(40) }, { reviewer: "other" }, { detail: {} }]) {
    save(JSON.stringify({ ...review, ...delta }));
    run(1);
  }
  save();
  write(verdict, `${raw} `);
  run(1);
  rmSync(join(root, verdict));
  run(1);
  rmSync(join(root, "parity.json"));
  run(1);
});
test("checks metadata and original request", (t) => {
  const { metadata, write, run } = fixture(t);
  write(`${dir}/metadata.json`, JSON.stringify({ ...metadata, model: "other" }));
  run(1);
  write(`${dir}/metadata.json`, JSON.stringify(metadata));
  write(`${dir}/request.txt.gz`, gzipSync("other build"));
  run(1);
  write(`${dir}/metadata.json`, JSON.stringify({ ...metadata, requestSha256: sha("other build") }));
  run(1);
});
