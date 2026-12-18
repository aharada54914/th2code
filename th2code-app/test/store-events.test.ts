import * as NodeAssert from "node:assert/strict";
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import * as NodeSqlite from "node:sqlite";
import * as NodeTest from "node:test";
import { Store } from "../host/store.ts";

function compareReads(store: Store) {
  const expected = store.db
    .prepare("SELECT sessionId,agent,seq,kind,text FROM events ORDER BY rowid")
    .all();
  for (let i = 0; i < 4; i++) {
    const rows = store.events();
    NodeAssert.deepEqual(rows, expected);
    if (rows.length) {
      rows[0].text = "changed by a caller";
      rows.at(-1)!.kind = "also changed";
    }
    rows.pop();
  }
}

NodeTest.test(
  "repeated event reads preserve order, caller isolation and transaction boundaries",
  (t) => {
    const store = new Store(":memory:");
    t.after(() => store.db.close());
    compareReads(store);
    store.event("a", 1, "out", "one");
    store.event("b", 0, "out", "two");
    store.event("a", 0, "out", "three");
    compareReads(store);
    NodeAssert.throws(
      () =>
        store.tx(() => {
          store.event("a", 1, "out", "rolled back");
          compareReads(store);
          throw Error("rollback");
        }),
      /rollback/,
    );
    compareReads(store);
    store.tx(() => {
      store.db.exec("UPDATE events SET text='edited' WHERE sessionId='a' AND seq=1");
      compareReads(store);
    });
    compareReads(store);
    store.db.exec("DELETE FROM events WHERE sessionId='b'");
    compareReads(store);
  },
);

NodeTest.test(
  "observe edits committed by another connection even if the event count is unchanged",
  (t) => {
    const root = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "event-read-"));
    const file = NodePath.join(root, "sessions.db");
    const store = new Store(file);
    const writer = new NodeSqlite.DatabaseSync(file);
    t.after(() => {
      writer.close();
      store.db.close();
      NodeFS.rmSync(root, { recursive: true, force: true });
    });
    store.event("a", 0, "out", "old");
    compareReads(store);
    writer.exec("BEGIN IMMEDIATE; UPDATE events SET text='updated'");
    compareReads(store);
    writer.exec("COMMIT");
    compareReads(store);
    store.event("a", 1, "out", "pending append");
    writer.exec("UPDATE events SET text='concurrent' WHERE seq=1");
    compareReads(store);
    writer.exec("DELETE FROM events");
    compareReads(store);
  },
);

NodeTest.test("large snapshots retain every event and the existing per-event text limit", (t) => {
  const store = new Store(":memory:");
  t.after(() => store.db.close());
  const payload = "あ".repeat(64001);
  store.tx(() => {
    for (let i = 0; i < 65; i++) store.event("a", 0, "out", payload);
  });
  for (let i = 0; i < 3; i++) NodeAssert.equal(store.events().length, 65);
  store.event("a", 0, "out", payload);
  for (let i = 0; i < 3; i++) {
    const rows = store.events();
    NodeAssert.equal(rows.length, 66);
    NodeAssert.ok(rows.every((e) => e.text.length === 64000));
  }
  store.db.exec(`DELETE FROM events;
    WITH RECURSIVE series(n) AS (VALUES(1) UNION ALL SELECT n+1 FROM series WHERE n<16384)
    INSERT INTO events SELECT n, 'a', 0, n, 'out', 'short' FROM series`);
  for (let i = 0; i < 3; i++) NodeAssert.equal(store.events().length, 16384);
  store.event("a", 0, "out", "over the row boundary");
  for (let i = 0; i < 3; i++) {
    const rows = store.events();
    NodeAssert.equal(rows.length, 16385);
    NodeAssert.equal(rows.at(-1)?.seq, 16385);
  }
});

NodeTest.test(
  "interleaved appends and edits always match a full read, including truncation",
  (t) => {
    const store = new Store(":memory:");
    t.after(() => store.db.close());
    compareReads(store);
    for (let n = 0; n < 12; n++) {
      store.event("a", 1, "out", n === 0 ? "a".repeat(63999) + "🙂" : String(n));
      store.event("b", 0, "out", String(n));
      if (n === 3) store.db.exec("UPDATE events SET text='fixed' WHERE seq=1");
      if (n === 6) store.db.exec("DELETE FROM events WHERE seq=2");
      if (n === 9) {
        NodeAssert.throws(
          () =>
            store.tx(() => {
              store.event("a", 1, "out", "discarded");
              throw Error("rollback");
            }),
          /rollback/,
        );
      }
      compareReads(store);
    }
  },
);
