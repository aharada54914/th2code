import assert from "node:assert/strict";
import { getEventListeners } from "node:events";
import test from "node:test";
import { joinCodex } from "../adapters/codex.ts";

function supervisor() {
  const sent: unknown[] = [];
  const proc = {
    kill(signal?: string | number) {
      sent.push(signal);
      return true;
    },
  };
  let exit!: () => void;
  const stopped = new Promise<void>((resolve) => {
    exit = resolve;
  });
  return { proc, sent, stopped, exit };
}

test("Windows stop after Codex EOF terminates only the requested Job and still joins it", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const jobs = [supervisor(), supervisor()];
  const controllers = jobs.map(() => new AbortController());
  const finished: number[] = [];
  const waits = jobs.map(({ proc, stopped }, i) =>
    joinCodex(proc, stopped, controllers[i].signal).then(() => finished.push(i)),
  );
  t.mock.timers.tick(500);
  assert.deepEqual(jobs[0].sent, []);
  controllers[0].abort();
  assert.deepEqual(jobs[0].sent, ["SIGKILL"]);
  assert.deepEqual(jobs[1].sent, []);
  await Promise.resolve();
  assert.deepEqual(finished, []);
  jobs[0].exit();
  await waits[0];
  assert.deepEqual(finished, [0]);
  jobs[1].exit();
  await waits[1];
  assert.equal(getEventListeners(controllers[1].signal, "abort").length, 0);
  controllers[1].abort();
  t.mock.timers.tick(1500);
  assert.deepEqual(jobs[0].sent, ["SIGKILL"]);
  assert.deepEqual(jobs[1].sent, []);
});

test("Windows abort at handoff reaches the Job and leaves fallback armed until exit", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const job = supervisor();
  const stop = new AbortController();
  stop.abort();
  const wait = joinCodex(job.proc, job.stopped, stop.signal);
  assert.deepEqual(job.sent, ["SIGKILL"]);
  t.mock.timers.tick(1499);
  assert.equal(job.sent.length, 1);
  t.mock.timers.tick(1);
  assert.deepEqual(job.sent, ["SIGKILL", "SIGKILL"]);
  job.exit();
  await wait;
  assert.equal(getEventListeners(stop.signal, "abort").length, 0);
});

test("Without stop the Codex fallback still fires at exactly 1500ms", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  for (const signal of [new AbortController().signal, undefined]) {
    const job = supervisor();
    const wait = joinCodex(job.proc, job.stopped, signal);
    t.mock.timers.tick(1499);
    assert.deepEqual(job.sent, []);
    t.mock.timers.tick(1);
    assert.deepEqual(job.sent, ["SIGKILL"]);
    job.exit();
    await wait;
  }
});
