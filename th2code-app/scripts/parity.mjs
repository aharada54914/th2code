// Read-only Opus 5.5 parity gate. Never forward arguments to the legacy ledger.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { readFileSync, realpathSync } from "node:fs";
import { dirname, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { gunzipSync } from "node:zlib";

const required = {
  A02: ["parallel"],
  A07: ["stop"],
  A10: ["t3Network", "t3Collection"],
  A11: ["macos", "windows", "linux"],
  A12: ["codex", "claude", "antigravity"],
  A15: ["macos", "windows", "linux"],
};
const sha = (buf) => createHash("sha256").update(buf).digest("hex");

function json(buf) {
  const text = buf.toString("utf8");
  // Reject conflicting duplicate keys, including escaped spellings of a key.
  let fields = 0;
  const data = JSON.parse(text, (_, value) => {
    if (value && typeof value === "object" && !Array.isArray(value))
      fields += Object.keys(value).length;
    return value;
  });
  const tokens = text.matchAll(/"(?:[^"\\]|\\.)*"\s*(:?)/g);
  assert.equal(Array.from(tokens).filter((m) => m[1]).length, fields, "duplicate JSON key");
  return data;
}

function keys(obj, names, label) {
  assert.ok(obj && typeof obj === "object" && !Array.isArray(obj), label);
  assert.deepEqual(Object.keys(obj).sort(), [...names].sort(), label);
}

function gate() {
  const { values } = parseArgs({ options: { build: { type: "string" } } });
  const verification = fileURLToPath(new URL("./acceptance.mjs", import.meta.url));
  const result = spawnSync(process.execPath, [verification], {
    maxBuffer: 16 * 1024 * 1024,
  });
  assert.equal(
    result.status,
    0,
    "legacy ledger verification failed, run node scripts/acceptance.mjs for details",
  );
  const legacy = JSON.parse(result.stdout);
  const root = realpathSync("artifacts/verification");
  function read(relative) {
    const path = resolve(root, relative);
    assert.ok(path.startsWith(root + sep) && realpathSync(path) === path, "unsafe evidence path");
    return readFileSync(path);
  }
  const inherited = ["A01", "A04", "A05"];
  for (const id of inherited) {
    const record = read(`${id}.json`);
    assert.equal(sha(record), legacy.ledger[id].sha256, id);
    assert.equal(json(record).status, "PASS", id);
  }
  const index = json(read("parity.json"));
  keys(index, ["build", "reviewer", "verdict", "sha256"], "parity.json");
  assert.match(index.build, /^[0-9a-f]{40}$/);
  if (values.build !== undefined) assert.equal(index.build, values.build, "target build");
  assert.equal(index.reviewer, "Opus 5.5");
  assert.match(index.verdict, /^[0-9a-f]{7}\/[a-zA-Z0-9_-]+\/verdict\.json$/);
  assert.ok(index.verdict.startsWith(`${index.build.slice(0, 7)}/`), "review directory");
  const dir = dirname(index.verdict);
  const metadata = json(read(`${dir}/metadata.json`));
  assert.equal(metadata.model, "claude-opus-5-5", "review model");
  const request = gunzipSync(read(`${dir}/request.txt.gz`), {
    maxOutputLength: 64 * 1024 * 1024,
  });
  assert.equal(sha(request), metadata.requestSha256, "review request digest");
  assert.ok(request.includes(index.build), "review request build");
  const raw = read(index.verdict);
  assert.equal(sha(raw), index.sha256, "verdict digest");
  const review = json(raw);
  const fields = ["build", "reviewer", "status", "checks"];
  if (Object.hasOwn(review, "detail")) {
    fields.push("detail");
    assert.equal(typeof review.detail, "string");
  }
  keys(review, fields, "verdict.json");
  assert.equal(review.build, index.build, "review build");
  assert.equal(review.reviewer, index.reviewer, "reviewer");
  keys(review.checks, Object.keys(required), "checks");
  const pending = [];
  for (const [id, parts] of Object.entries(required)) {
    keys(review.checks[id], parts, id);
    for (const part of parts) {
      if (review.checks[id][part] !== "PASS") pending.push(`${id}.${part}`);
    }
  }
  if (review.status !== "PASS") pending.push("status");
  assert.equal(pending.length, 0, `not passed: ${pending.join(", ")}`);
  console.log(
    JSON.stringify({
      gate: "parity",
      build: index.build,
      reviewer: index.reviewer,
      status: "PASS",
      inherited,
      checks: review.checks,
    }),
  );
}
try {
  gate();
} catch (error) {
  console.error("parity gate closed:", error.message);
  process.exitCode = 1;
}
