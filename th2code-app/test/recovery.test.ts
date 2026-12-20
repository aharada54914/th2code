import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawnSync } from "node:child_process";
import { Store } from "../host/store.ts";
const start = {
  id: "s",
  task: "t",
  project: "",
  members: [],
  status: "running",
};
function run(ops: number[]) {
  const store = new Store(":memory:");
  try {
    store.open(start);
    store.begin("s", "child", 1, 1);
    let live = true,
      done = false,
      reserved = false;
    for (const op of ops) {
      if (op === 0 || op === 1) {
        store.finish("child", op ? "failed" : "succeeded", "result");
        if (!done) reserved = live;
        done = true;
      } else if (op === 2) {
        assert.equal(store.deliver("s").length, Number(live && reserved));
        if (live) reserved = false;
      } else {
        store.status("s", "cancelling");
        live = false;
      }
      assert.equal(store.events().length, Number(done));
    }
  } finally {
    store.db.close();
  }
}
test("A14 A16 SQLite differential seed 20261216, 256 traces of 32 transitions", () => {
  let seed = 20261216;
  for (let i = 0; i < 256; i++) {
    let trace = Array.from({ length: 32 }, () => {
      seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
      return seed >>> 30;
    });
    try {
      run(trace);
    } catch (e) {
      for (let j = trace.length - 1; j >= 0; j--) {
        const reduced = trace.filter((_, k) => j !== k);
        try {
          run(reduced);
        } catch {
          trace = reduced;
        }
      }
      throw Error("seed=20261216 i=" + i + " reduced=" + JSON.stringify(trace), { cause: e });
    }
  }
});
for (const phase of ["reserved", "sending", "delivered"])
  test("A08 kill during " + phase, () => {
    const dir = mkdtempSync(join(tmpdir(), "th2-crash-"));
    try {
      const file = join(dir, "db");
      const child = spawnSync(
        process.execPath,
        [
          "--input-type=module",
          "-e",
          `
 import {Store} from './host/store.ts'
 const db=new Store(process.argv[1])
 db.open(${JSON.stringify(start)})
 db.begin('s','child',1,1)
 db.finish('child','succeeded','one')
 if(process.argv[2]==='sending')db.db.exec("BEGIN IMMEDIATE; UPDATE outbox SET delivered=1")
 if(process.argv[2]==='delivered')db.deliver('s')
 process.stdout.write('checkpoint',()=>process.kill(process.pid,'SIGKILL'))
 `,
          file,
          phase,
        ],
        {
          timeout: 8000,
          encoding: "utf8",
          env: { SystemRoot: process.env.SystemRoot },
        },
      );
      assert.equal(child.stdout, "checkpoint", child.stderr);
      assert.notEqual(child.status, 0);
      assert.equal(child.error, undefined);
      const store = new Store(file);
      try {
        assert.equal(store.sessions()[0].status, "interrupted");
        assert.equal(store.events().length, 1);
        assert.equal(
          store.db.prepare("select delivered from outbox").get()?.delivered,
          Number(phase === "delivered"),
        );
        assert.deepEqual(store.deliver("s"), []);
      } finally {
        store.db.close();
      }
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
for (const phase of ["replacing", "committed"]) {
  test("A09 A14 kill retry " + phase, () => {
    const dir = mkdtempSync(join(tmpdir(), "th2-retry-"));
    try {
      const file = join(dir, "db");
      const child = spawnSync(
        process.execPath,
        [
          "--input-type=module",
          "-e",
          `
import {Store} from "./host/store.ts";
import {writeSync} from "node:fs";
const db=new Store(process.argv[1]);
db.open(${JSON.stringify(start)});
db.status("s","waiting_children");
db.begin("s","first",1,1);
db.finish("first","failed","429");
db.begin("s","sibling",2,1);
db.finish("sibling","succeeded","kept");
function crash(where){writeSync(1,where);process.kill(process.pid,"SIGKILL");}
if(process.argv[2]==="replacing"){
 db.db.function("crashNow",()=>crash("replacing"));
 db.db.exec("CREATE TEMP TRIGGER stop_before_insert BEFORE INSERT ON runs WHEN NEW.attempt=2 AND (SELECT delivered FROM outbox WHERE run='first')=2 BEGIN SELECT crashNow(); END");
}
db.begin("s","second",1,2);
crash("committed");
`,
          file,
          phase,
        ],
        {
          timeout: 8000,
          encoding: "utf8",
          env: { SystemRoot: process.env.SystemRoot },
        },
      );
      assert.equal(child.error, undefined);
      assert.equal(child.stdout, phase, child.stderr);
      assert.notEqual(child.status, 0);
      const store = new Store(file);
      try {
        assert.equal(store.sessions()[0].status, "interrupted");
        const committed = phase === "committed";
        assert.equal(
          store.db.prepare("SELECT delivered FROM outbox WHERE run='first'").get()?.delivered,
          committed ? 2 : 0,
        );
        assert.equal(
          store.db.prepare("SELECT status FROM runs WHERE id='second'").get()?.status,
          committed ? "interrupted" : undefined,
        );
        store.finish("first", "succeeded", "late");
        assert.equal(
          store.db.prepare("SELECT result FROM runs WHERE id='first'").get()?.result,
          "429",
        );
        assert.equal(
          store.db.prepare("SELECT result FROM runs WHERE id='sibling'").get()?.result,
          "kept",
        );
        assert.equal(store.events().length, 2);
        assert.deepEqual(store.deliver("s"), []);
        assert.throws(() => store.begin("s", "resend", 1, 2));
      } finally {
        store.db.close();
      }
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
}
