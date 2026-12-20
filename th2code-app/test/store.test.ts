import { test } from "node:test";
import assert from "node:assert/strict";
import { Store } from "../host/store.ts";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
test("A08 completed child retained once, uncertain parent interrupted on restart", () => {
  const db = join(mkdtempSync(join(tmpdir(), "db-")), "test.db");
  let s = new Store(db);
  s.open({
    id: "p",
    members: [],
    project: "repo",
    task: "x",
    status: "running",
  });
  s.begin("p", "r", 1, 1);
  s.finish("r", "succeeded", "one");
  s.finish("r", "succeeded", "duplicate");
  s.db.close();
  s = new Store(db);
  assert.equal(s.sessions()[0].status, "interrupted");
  assert.equal(s.events().filter((e) => e.kind === "succeeded").length, 1);
  assert.equal(s.deliver("p").length, 0);
  s.db.close();
});
