import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { test, type TestContext } from "node:test";

function fixture(t: TestContext, blocked = false) {
  const cwd = mkdtempSync(join(tmpdir(), "acceptance-"));
  t.after(() => rmSync(cwd, { recursive: true, force: true }));
  const root = join(cwd, "artifacts/verification");
  mkdirSync(root, { recursive: true });
  mkdirSync(join(cwd, "docs"));
  const write = (name: string, content: string) => writeFileSync(join(root, name), content);
  const read = (name: string) => readFileSync(join(root, name), "utf8");
  const rows = [];
  write("proof.txt", "original");
  for (let i = 1; i <= 18; i++) {
    const id = "A" + String(i).padStart(2, "0");
    const status = blocked && i === 18 ? "BLOCKED" : "PASS";
    write(
      id + ".json",
      JSON.stringify({
        id,
        status,
        detail: "check",
        build: "a".repeat(40),
        evidence: ["proof.txt"],
        latestRun: { build: "b".repeat(40), evidence: ["proof.txt"] },
      }),
    );
    rows.push(`|[${id}](../artifacts/verification/${id}.json)|${status}|check|`);
  }
  writeFileSync(join(cwd, "docs/acceptance.md"), rows.join("\n"));
  function run(...args: string[]) {
    return spawnSync(process.execPath, [resolve("scripts/acceptance.mjs"), ...args], {
      cwd,
      encoding: "utf8",
    });
  }
  const generated = run("--write-index");
  assert.equal(generated.status, 0, generated.stderr);
  assert.equal(run().status, 0);
  return { read, write, run };
}

test("a matching index does not waive outstanding acceptance checks", (t) => {
  const { run } = fixture(t, true);
  const result = run("--require-pass");
  assert.equal(result.status, 1);
  assert.equal(JSON.parse(result.stdout).counts.BLOCKED, 1);
});

test("verification rejects evidence replacement without rewriting the index", (t) => {
  const { run, read, write } = fixture(t);
  assert.equal(run("--require-pass").status, 0);
  const before = read("acceptance-index.json");
  write("proof.txt", "replaced");
  assert.match(run().stderr, /acceptance-index.json mismatch/);
  assert.equal(read("acceptance-index.json"), before);
});

test("a stale tally fails even if all evidence hashes still match", (t) => {
  const { run, read, write } = fixture(t);
  const index = JSON.parse(read("acceptance-index.json"));
  index.counts = { PASS: 3, FAIL: 0, BLOCKED: 15 };
  write("acceptance-index.json", JSON.stringify(index));
  assert.match(run().stderr, /acceptance-index.json mismatch/);
});

test("an unchanged proof cannot be reassigned to another build", (t) => {
  const { run, read, write } = fixture(t);
  const record = JSON.parse(read("A01.json"));
  record.latestRun.build = "c".repeat(40);
  write("A01.json", JSON.stringify(record));
  assert.match(run("--require-pass").stderr, /acceptance-index.json mismatch/);
});
