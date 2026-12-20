import assert from "node:assert/strict";
import { readFileSync, realpathSync, writeFileSync } from "node:fs";
import { resolve, sep } from "node:path";
import { createHash } from "node:crypto";
const root = realpathSync("artifacts/verification");
const indexPath = resolve(root, "acceptance-index.json");
const table = readFileSync("docs/acceptance.md");
const rows = table.toString("utf8").split(/\r?\n/);
const counts = { PASS: 0, FAIL: 0, BLOCKED: 0 };
const evidence = new Map();
const ledger = {};
const sha256 = (content) => createHash("sha256").update(content).digest("hex");

function readArtifact(relative) {
  const path = realpathSync(resolve(root, relative));
  assert.ok(path.startsWith(root + sep) && path !== indexPath, relative);
  const content = readFileSync(path);
  assert.ok(content.length > 0, relative);
  return content;
}

for (let i = 1; i <= 18; i++) {
  const id = "A" + String(i).padStart(2, "0");
  const record = readArtifact(id + ".json");
  const item = JSON.parse(record.toString("utf8"));
  assert.match(item.build, /^[a-f0-9]{40}$/, id);
  // The record digest also binds each supplemental run to its own build and files.
  ledger[id] = { build: item.build, sha256: sha256(record) };
  assert.equal(item.id, id);
  assert.ok(Object.hasOwn(counts, item.status), id);
  const prefix = "|[" + id + "](../artifacts/verification/" + id + ".json)|";
  assert.deepEqual(
    rows.filter((r) => r.startsWith(prefix)),
    [prefix + item.status + "|" + item.detail + "|"],
    id,
  );
  counts[item.status]++;
  assert.ok(Array.isArray(item.evidence) && item.evidence.length > 0, id);
  for (const run of Object.values(item)) {
    if (!run?.evidence) continue;
    for (const relative of run.evidence)
      assert.ok(item.evidence.includes(relative), id + " missing " + relative);
  }
  for (const relative of item.evidence) {
    if (!evidence.has(relative)) evidence.set(relative, sha256(readArtifact(relative)));
  }
}
const index = {
  counts,
  evidence: Object.fromEntries(evidence),
  ledger,
  tableSha256: sha256(table),
};
const output = JSON.stringify(index, null, 2);
if (process.argv.includes("--write-index")) {
  assert.ok(!process.argv.includes("--require-pass"), "write and verify separately");
  writeFileSync(indexPath, output + "\n");
} else {
  const stored = JSON.parse(readFileSync(indexPath, "utf8"));
  assert.deepEqual(stored, index, "acceptance-index.json mismatch");
}
console.log(output);
if (process.argv.includes("--require-pass") && counts.PASS !== 18) process.exitCode = 1;
