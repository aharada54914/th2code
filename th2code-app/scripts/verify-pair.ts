import { Engine } from "../host/engine.ts";
import { Store } from "../host/store.ts";
import { registry } from "../host/providers.ts";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { writeFileSync, mkdtempSync, rmSync } from "node:fs";
import assert from "node:assert/strict";
const follow = process.argv[2] === "--follow";
const models = process.argv.slice(follow ? 3 : 2);
assert.equal(models.length, 2);
assert.notEqual(models[0], models[1]);
const providers = models.map((id) =>
  ["opus", "sonnet", "haiku", "fable"].includes(id) ? ("claude-code" as const) : ("codex" as const),
);
const mixed = providers.includes("claude-code");
const budget = { maxRuns: 3, maxTurns: 3, maxSeconds: 270, maxTokens: 100000 };
const dir = mkdtempSync(join(tmpdir(), "th2-pair-"));
const file = join(dir, "session.db");
let store = new Store(file);
try {
  await new Engine(store, registry).execute(
    "",
    "No tools. Planner must obey the JSON plan format. Consultant only: compute 91 times 37, answer with just digits. Final parent summary must include the numeric result.",
    models.map((modelId, i) => ({
      role: i ? "custom" : "lead",
      target: { connectionId: providers[i], provider: providers[i], modelId },
      paths: [],
      seconds: 90,
    })),
    budget,
  );
  const status = store.sessions()[0].status;
  const replies = store.events().filter((e) => e.kind === "succeeded");
  const summary = replies.map((e) => ({
    agent: e.agent,
    correct: e.text.replaceAll(",", "").includes("3367"),
  }));
  const usage = store
    .events()
    .filter((e) => e.kind === "usage")
    .map(({ agent, text }) => ({ agent, text }));
  writeFileSync(
    mixed
      ? "artifacts/verification/mixed-" + providers[0] + ".json"
      : follow
        ? "artifacts/verification/follow-pair.json"
        : "artifacts/verification/live-pair.json",
    JSON.stringify({ providers, models, budget, usage, status, summary, files: 0 }, null, 2),
  );
  if (status !== "succeeded") console.error(store.events().at(-1)?.text.slice(0, 120));
  assert.equal(status, "succeeded");
  assert.deepEqual(
    summary.map((e) => e.agent),
    [0, 1, 0],
  );
  assert.ok(summary[1].correct && summary[2].correct);

  assert.deepEqual(
    usage.map((e) => e.agent),
    [0, 1, 0],
  );
  let cumulative = 0;
  for (const event of usage) {
    const match = /^トークン (\d+)・累計 (\d+)$/.exec(event.text);
    assert.ok(match);
    assert.ok(Number(match[1]) > 0);
    cumulative += Number(match[1]);
    assert.equal(Number(match[2]), cumulative);
  }
  assert.ok(cumulative < budget.maxTokens);

  if (follow) {
    const id = store.sessions()[0].id;
    const previous = store.events().length;
    store.db.close();
    store = new Store(file);
    assert.equal(store.sessions()[0].id, id);
    assert.equal(store.sessions()[0].members[1].target.modelId, models[1]);
    await new Engine(store, registry).follow(
      "",
      id,
      1,
      "Add 18 to your previous numeric answer. Output only digits. No tools.",
      budget,
    );
    const events = store.events().slice(previous);
    const answer = events.filter((e) => e.kind === "succeeded");
    const usage = events
      .filter((e) => e.kind === "usage")
      .map(({ agent, text }) => ({ agent, text }));
    const result = {
      models,
      reopened: true,
      status: store.sessions()[0].status,
      agents: [...new Set(events.map((e) => e.agent))],
      usage,
      correct: answer.length === 1 && answer[0].text.trim() === "3385",
      files: 0,
    };
    writeFileSync("artifacts/verification/live-follow.json", JSON.stringify(result, null, 2));
    assert.equal(result.status, "succeeded");
    assert.deepEqual(result.agents, [1]);
    assert.equal(usage.length, 1);
    assert.ok(result.correct);
  }
} finally {
  if (store.db.isOpen) store.db.close();
  rmSync(dir, { force: true, recursive: true });
}
