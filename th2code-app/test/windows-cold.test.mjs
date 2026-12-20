import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { mkdirSync, mkdtempSync, renameSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import test from "node:test";
import { Store } from "../host/store.ts";
import { checkCold } from "../scripts/windows-cold.mjs";

function fixture(t, change) {
  const home = mkdtempSync(join(tmpdir(), "cold-test-"));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  const profile = join(home, "profile");
  const file = join(profile, "sessions.db");
  let calls = 0;
  return {
    profile,
    run: () =>
      checkCold(profile, async (dir) => {
        const proc = new EventEmitter();
        return {
          process: () => proc,
          ready() {
            mkdirSync(dir, { recursive: true });
            calls++;
            if (change === "missing") return;
            if (change === "replacement" && calls === 2) renameSync(file, `${file}.old`);
            if (change === "v0") {
              new DatabaseSync(file).close();
              return;
            }
            const { db } = new Store(file);
            try {
              if (change === "row" && calls === 2) db.exec("INSERT INTO sessions(id) VALUES ('x')");
              if (change === "schema") db.exec("DROP TABLE approvals");
            } finally {
              db.close();
            }
          },
          close: () => proc.emit("exit", change === "crash" ? 1 : 0),
        };
      }),
  };
}
test("empty Store remains the same file after restart", async (t) => {
  const result = await fixture(t).run();
  assert.equal(result.first.dbBeforeLaunch, false);
  assert.equal(result.restart.dbBeforeLaunch, true);
  assert.deepEqual(result.first.afterClose, result.restart.afterClose);
  assert.equal(result.sameFile, true);
});
test("reject preexisting profile", async (t) => {
  const f = fixture(t);
  mkdirSync(f.profile);
  await assert.rejects(f.run(), { code: "ERR_ASSERTION" });
});
for (const change of ["missing", "replacement", "v0", "row", "schema", "crash"]) {
  test(`reject ${change}`, async (t) => {
    await assert.rejects(fixture(t, change).run(), {
      code: change === "missing" ? "ENOENT" : "ERR_ASSERTION",
    });
  });
}
