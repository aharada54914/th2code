import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { Store } from "../host/store.ts";

for (const phase of ["running", "failed", "complete", "delivered", "retry"]) {
  test("A14 durable boundary " + phase, (t) => {
    const dir = mkdtempSync(join(tmpdir(), "th2-outbox-"));
    const path = join(dir, "db");
    let store = new Store(path);
    t.after(() => {
      store.db.close();
      rmSync(dir, { recursive: true, force: true });
    });
    store.open({
      id: "s",
      members: [],
      project: "",
      task: "",
      status: "waiting_children",
    });
    store.begin("s", "one", 1, 1);
    if (phase === "retry" || phase === "failed") {
      store.finish("one", "failed", "429");
      if (phase === "retry") {
        store.begin("s", "two", 1, 2);
        store.finish("one", "succeeded", "stale");
        assert.equal(store.events().length, 1, "Current");
        assert.equal(
          store.db.prepare("SELECT result FROM runs WHERE id='two'").get()?.result,
          null,
          "Current",
        );
        store.finish("two", "succeeded", "new");
        assert.deepEqual(store.deliver("s"), [JSON.stringify([1, "succeeded", "new"])], "Current");
      }
    } else if (phase !== "running") {
      store.finish("one", "succeeded", "ok");
      assert.equal(
        store.db.prepare("select delivered from outbox where run='one'").get()?.delivered,
        0,
        "AtomicOutbox",
      );
      if (phase === "delivered") {
        assert.equal(store.deliver("s").length, 1);
        assert.equal(store.deliver("s").length, 0, "UniqueDelivery");
      }
    }
    store.db.close();
    store = new Store(path);
    assert.equal(store.sessions()[0].status, "interrupted", "NoResume");
    if (phase === "running")
      assert.equal(
        store.db.prepare("select status from runs where id='one'").get()?.status,
        "interrupted",
        "NoAutoResend",
      );
    if (phase === "delivered")
      assert.equal(
        store.db.prepare("select delivered from outbox where run='one'").get()?.delivered,
        1,
        "Once",
      );
    assert.deepEqual(store.deliver("s"), [], "NoResume");
    assert.throws(() => store.begin("s", "another", 1, 2));
  });
}
