import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { parentReport } from "./parent-report.mjs";

const raw = readFileSync(process.argv[2]);
const r = JSON.parse(raw);
assert.equal(r.status, "succeeded");
assert.deepEqual(r.commands, ["旧実装 + 新テスト exit 1", "node --test exit 0"]);
assert.deepEqual(
  r.members.map((m) => m.role),
  ["lead", "implement", "test", "review"],
);
assert.deepEqual(
  r.members.map((m) => m.target.provider),
  r.providers,
);
assert.deepEqual(
  r.members.map((m) => m.target.connectionId),
  r.providers,
);
assert.deepEqual(
  r.members.map((m) => m.target.modelId),
  r.models,
);
assert.equal(new Set(r.models).size, 4);
assert.ok(r.parallel && r.reviewedAfterTests && r.match && r.updated);
assert.match(r.hashes.diff, /^[a-f0-9]{64}$/);
assert.equal(r.hashes.review, r.hashes.diff);
assert.equal(r.hashes.applied, r.hashes.diff);
assert.match(r.summary, /trim|前後の空白/);
const pass = { summaryHasControl: true, summaryHasExit: true };
assert.deepEqual(parentReport(r.summary), pass);
assert.deepEqual(parentReport("旧実装 + 新テスト exit 1。統合版の終了コードは0。"), pass);
for (const bad of [
  r.summary.replace("`1`", "`0`"),
  r.summary.replace("`0`", "`1`"),
  r.summary.replace("終了コード", "件数"),
  r.summary.replace("旧実装", "統合版"),
  "旧版の終了コードは10。統合版の終了コードは0。",
  "旧版 exit 1。統合版 exit 0。統合版 exit 1。",
  "テスト1件、失敗0件",
])
  assert.notDeepEqual(parentReport(bad), pass);
console.log(
  JSON.stringify(
    {
      sourceSha256: createHash("sha256").update(raw).digest("hex"),
      ...parentReport(r.summary),
      rejected: 7,
      mode: "saved report only",
    },
    null,
    2,
  ),
);
