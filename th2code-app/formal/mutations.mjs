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
      console.log(property, phase, "detected");
    }
  }
  verify(cases, source, "store", "outbox");
  writeFileSync(join(dir, "host/store.ts"), source);
  mkdirSync(join(dir, "scripts"));
  for (const file of [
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
        "root.signal.throwIfAborted();\n\t\t\t\twork.apply();",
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
} finally {
  rmSync(dir, { recursive: true, force: true });
}
