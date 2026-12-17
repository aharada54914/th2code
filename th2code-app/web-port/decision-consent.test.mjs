import * as NodeAssert from "node:assert/strict";
import * as NodeTest from "node:test";
import { sendLocal, teamDraft } from "./commands.ts";

const assert = NodeAssert.default;
const test = NodeTest.default;

const request = {
  project: "/demo",
  instanceId: "codex",
  model: "main",
  sessionId: null,
  text: "task",
};
const plan = {
  project: request.project,
  members: [{ role: "lead", model: "" }],
  enabled: true,
  documents: "sample",
  media: false,
  auto: false,
  pool: [],
  light: "",
};

function setup(t) {
  const starts = [];
  globalThis.window = {
    th2: {
      async send(command) {
        if (command.type === "state")
          return {
            project: request.project,
            models: { codex: ["main"] },
            sessions: [],
            asks: [],
            retries: [],
          };
        assert.equal(command.type, "start");
        starts.push(command);
        throw Error("start rejected");
      },
    },
  };
  teamDraft.set(plan);
  t.after(() => {
    teamDraft.set(null);
    delete globalThis.window;
  });
  return starts;
}

test("rejected start cannot reuse Decision consent on retry", async (t) => {
  const starts = setup(t);
  const send = () =>
    sendLocal(
      request,
      async () => true,
      () => true,
    );
  await assert.rejects(send(), /start rejected/);
  assert.equal(teamDraft.get(), null);
  await assert.rejects(send(), /start rejected/);
  assert.deepEqual(
    starts.map((s) => s.decision?.documents),
    [["sample"], undefined],
  );
});

test("cancel revokes Decision without starting", async (t) => {
  const starts = setup(t);
  assert.equal(
    await sendLocal(
      request,
      async () => false,
      () => true,
    ),
    null,
  );
  assert.equal(teamDraft.get(), null);
  assert.equal(starts.length, 0);
});

test("a changed draft invalidates confirmation and survives cleanup", async (t) => {
  const starts = setup(t);
  const next = { ...plan, documents: "new" };
  assert.equal(
    await sendLocal(
      request,
      async () => {
        teamDraft.set(next);
        return true;
      },
      () => true,
    ),
    null,
  );
  assert.equal(teamDraft.get(), next);
  assert.equal(starts.length, 0);
});

test("preflight media error leaves settings editable", async (t) => {
  const starts = setup(t);
  teamDraft.set({ ...plan, media: true });
  await assert.rejects(
    sendLocal(
      request,
      async () => true,
      () => true,
    ),
    /添付には/,
  );
  assert.equal(teamDraft.get().media, true);
  assert.equal(starts.length, 0);
});
