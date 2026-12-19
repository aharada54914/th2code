import {
  mkdtempSync,
  readFileSync,
  writeFileSync,
  rmSync,
  mkdirSync,
  copyFileSync,
  cpSync,
} from "node:fs";
import { join } from "node:path";

import { spawnSync } from "node:child_process";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
const source = readFileSync("host/store.ts", "utf8");
const cases = [
  [
    "Current",
    "retry",
    "if (!v) return;",
    'if (!v) { this.db.prepare("UPDATE runs SET result=? WHERE attempt=2").run(message); return; }',
  ],
  ["AtomicOutbox", "complete", "if (v.agent)", "if (false)"],
  ["UniqueDelivery", "delivered", "SET delivered=1 WHERE", "SET delivered=0 WHERE"],
  [
    "Once",
    "delivered",
    "PRAGMA user_version=1;",
    "UPDATE outbox SET delivered=0 WHERE delivered=1; PRAGMA user_version=1;",
  ],
  [
    "NoResume",
    "complete",
    "UPDATE sessions SET status='interrupted'",
    "UPDATE sessions SET status='waiting_children'",
  ],
  [
    "NoAutoResend",
    "running",
    "UPDATE runs SET status='interrupted'",
    "UPDATE runs SET status='running'",
  ],
];
const detected = new Set();
const dir = mkdtempSync(join(process.cwd(), ".th2-mutations-"));
try {
  mkdirSync(join(dir, "host"));
  mkdirSync(join(dir, "test"));
  copyFileSync("test/outbox.test.ts", join(dir, "test/outbox.test.ts"));
  writeFileSync(join(dir, "package.json"), '{"type":"module"}');
  function run(code, phase, target = "store", suite = "outbox") {
    writeFileSync(join(dir, "host", target + ".ts"), code);
    const r = spawnSync(
      process.execPath,
      [
        "--test",
        "--test-reporter=tap",
        ...(phase ? ["--test-name-pattern=boundary " + phase + "$"] : []),
        "test/" + suite + ".test.ts",
      ],
      {
        cwd: dir,
        encoding: "utf8",
        timeout: 15000,
        env: {
          PATH: process.env.PATH,
          GIT_CONFIG_NOSYSTEM: "1",
          GIT_CONFIG_GLOBAL: process.platform === "win32" ? "NUL" : "/dev/null",
          SystemRoot: process.env.SystemRoot,
        },
      },
    );
    assert.ifError(r.error);
    assert.equal(r.status, phase ? 1 : 0, r.stdout + r.stderr);
    return r.stdout;
  }
  console.log("store sha256", createHash("sha256").update(source).digest("hex"));
  assert.match(run(source), /# pass 5\b/);
  console.log("baseline PASS 5");
  function verify(cases, source, target, suite) {
    for (const [property, phase, from, to] of cases) {
      assert.equal(source.split(from).length, 2, property);
      const result = run(source.replace(from, to), phase, target, suite);
      assert.match(result, /# fail 1\b/);
      assert.match(result, new RegExp("error: (?:[|>][-]?\\s+|')?" + property + "\\b"), result);
      assert.ok(!detected.has(property), "duplicate " + property);
      detected.add(property);
      console.log(property, phase, "detected");
    }
  }
  verify(cases, source, "store", "outbox");
  writeFileSync(join(dir, "host/store.ts"), source);
  mkdirSync(join(dir, "scripts"));
  mkdirSync(join(dir, "web-port/shared"), { recursive: true });
  for (const file of [
    "web-port/shared/efforts.ts",
    "host/guards.ts",
    "host/files.ts",
    "host/budget.ts",
    "test/delegation.test.ts",
    "test/replay.ts",
    "scripts/fixture.mjs",
  ])
    copyFileSync(file, join(dir, file));
  cpSync("fixture", join(dir, "fixture"), { recursive: true });
  const engine = readFileSync("host/engine.ts", "utf8");
  console.log("engine sha256", createHash("sha256").update(engine).digest("hex"));
  assert.match(run(engine, undefined, "engine", "delegation"), /# pass 7\b/);
  console.log("engine baseline PASS 7");
  verify(
    [
      [
        "Capacity",
        "capacity",
        "queue.slice(offset, offset + 2)",
        "queue.slice(offset, offset + 3)",
      ],
      [
        "NoLateWrite",
        "delivered",
        "root.signal.throwIfAborted();\n        work.apply();",
        "work.apply();",
      ],
      ["GrantedBeforeWrite", "pending", "if (asks.size)", "if (false)"],
      ["NoStaleWrite", "expired", "if (invalidated)", "if (false)"],
      [
        "NoWriteAfterStop",
        "stop",
        "if (!index || i === index) a.abort",
        "if (index && i === index) a.abort",
      ],
    ],
    engine,
    "engine",
    "delegation",
  );
  // Compare only violations actually witnessed by TLC and by the isolated
  // implementation tests. A missing assertion or a generic crash cannot pass.
  if (process.argv.length > 2) {
    const expected = new Set();
    for (const path of process.argv.slice(2)) {
      const report = JSON.parse(readFileSync(path, "utf8"));
      for (const { expected_violation: property, trace } of report.cases) {
        if (!property) continue;
        assert.ok(trace.length > 0 && !expected.has(property), property);
        expected.add(property);
      }
    }
    assert.deepEqual(detected, expected);
    console.log("TLC and implementation violations matched", detected.size);
  }
} finally {
  rmSync(dir, { recursive: true, force: true });
}
