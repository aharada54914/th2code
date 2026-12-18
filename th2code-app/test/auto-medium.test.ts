import { test } from "node:test";
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { PassThrough } from "node:stream";
import { Engine, command, providers } from "../host/engine.ts";
import { Store } from "../host/store.ts";
import { createClaude, type Spawn } from "../adapters/claude.ts";
import type { Adapter, Context, Job, Member, Provider, Target } from "../contract.ts";

const target = (provider: Provider, modelId = "m"): Target => ({
  provider,
  connectionId: provider,
  modelId,
});
const medium = (provider: Provider, modelId = "m"): Target => ({
  ...target(provider, modelId),
  effort: "medium",
});
const lead = (t: Target): Member => ({ role: "lead", target: t, paths: [], seconds: 10 });
const child = (t: Target): Member => ({ role: "custom", target: t, paths: [], seconds: 10 });
const start = (decision: Record<string, unknown>, members = [lead(target("codex"))]) =>
  command.parse({
    type: "start",
    task: "x",
    members,
    decision: { documents: [], media: false, ...decision },
  });

test("IPC: decision.auto は 1..16 件の targetSchema、重複と light 併用を拒否", () => {
  const pool = [target("claude-code"), target("antigravity"), target("codex")];
  const parsed = start({ auto: pool });
  assert.ok(parsed.type === "start");
  assert.deepEqual(parsed.decision?.auto, pool);
  assert.equal(start({}).type, "start");
  assert.throws(() => start({ auto: [] }));
  const many = (n: number) => Array.from({ length: n }, (_, i) => target("codex", "m" + i));
  assert.equal(start({ auto: many(16) }).type, "start");
  assert.throws(() => start({ auto: many(17) }));
  assert.throws(() => start({ auto: [target("codex"), target("codex")] }), /重複/);
  assert.throws(
    () => start({ auto: [target("codex"), { ...target("codex"), provider: "claude-code" }] }),
    /重複/,
  );
  assert.throws(() => start({ auto: [target("codex")], light: target("claude-code") }), /light/);
  assert.equal(start({ light: target("claude-code") }).type, "start");
  // プール要素は effort や未知キーを持てない（strict targetSchema）。
  assert.throws(() => start({ auto: [medium("claude-code")] }));
  assert.throws(() => start({ auto: [{ ...target("claude-code"), extra: 1 }] }));
  assert.throws(() => start({ auto: [{ ...target("codex"), provider: "other" }] }));
  assert.throws(() => start({ auto: [{ ...target("codex"), modelId: " " }] }));
  assert.throws(() => start({ auto: target("codex") }));
});

test("IPC: 各プロバイダーで手動の medium を受け付ける", () => {
  for (const provider of providers) {
    assert.equal(start({}, [lead(medium(provider))]).type, "start");
  }
});

function harness(advertised?: (t: Target) => readonly string[]) {
  const jobs: Job[] = [];
  const adapter: Adapter = {
    async models() {
      return [];
    },
    async run(job) {
      jobs.push(job);
      return job.task.startsWith("Plan only") ? '{"jobs":[1]}' : "ok";
    },
  };
  const store = new Store(":memory:");
  const ports = Object.fromEntries(providers.map((p) => [p, adapter])) as Record<Provider, Adapter>;
  const engine = advertised ? new Engine(store, ports, 0, advertised) : new Engine(store, ports);
  return { engine, store, jobs };
}
const offersMedium = (t: Target) => (t.modelId === "m" ? ["low", "medium", "high"] : []);
const noMedia = { accepted: [], media: [] };

for (const provider of ["claude-code", "antigravity"] as const)
  test(`engine: 自動選択 ${provider} medium はプール内かつ公式提示時に実行し、追加質問も通す`, async () => {
    const { engine, store, jobs } = harness(offersMedium);
    await engine.execute("", "task", [lead(medium(provider))], undefined, {
      ...noMedia,
      auto: [target("codex"), target(provider)],
    });
    const [session] = store.sessions();
    assert.equal(session.status, "succeeded");
    assert.deepEqual(
      jobs.map((j) => j.target),
      [medium(provider)],
    );
    await engine.follow("", session.id, 0, "more");
    assert.equal(jobs.length, 2);
    assert.deepEqual(jobs[1].target, medium(provider));
    assert.match(jobs[1].task, /follow-up/);
    assert.equal(store.sessions()[0].status, "succeeded");
  });

test("engine: 自動選択の根拠が欠けた medium は実行前に拒否", async () => {
  const reject = async (
    team: Member[],
    auto: Target[] | undefined,
    advertised: (t: Target) => readonly string[] = offersMedium,
  ) => {
    const { engine, jobs, store } = harness(advertised);
    await assert.rejects(
      engine.execute("", "task", team, undefined, { ...noMedia, ...(auto ? { auto } : {}) }),
      /medium/,
    );
    assert.equal(jobs.length, 0);
    assert.equal(store.sessions().length, 0);
  };
  // 手動でも未提示なら拒否
  await reject([lead(medium("claude-code"))], undefined, () => []);
  await reject([lead(medium("antigravity"))], undefined, () => []);
  // プール外のモデル・接続
  await reject([lead(medium("claude-code"))], [target("claude-code", "other")]);
  await reject([lead(medium("antigravity"))], [target("claude-code")]);
  // 公式未提示
  await reject([lead(medium("claude-code"))], [target("claude-code")], () => ["low", "high"]);
  await reject([lead(medium("antigravity"))], [target("antigravity")], () => []);
  // Gemini は対象外
  await reject([lead(medium("gemini-api"))], [target("gemini-api")], () => ["medium"]);
  // 承認プール外の子は medium 不可（親が承認済みでも）
  await reject(
    [lead(medium("claude-code")), child(medium("antigravity"))],
    [target("claude-code")],
  );
  await reject(
    [lead(target("codex")), child(medium("claude-code", "other"))],
    [target("claude-code")],
  );
  // プール自体が不正（重複・空）
  await reject([lead(medium("claude-code"))], [target("claude-code"), target("claude-code")]);
  await reject([lead(medium("claude-code"))], []);
  // advertised 未配線の既定は拒否
  const { engine, jobs } = harness();
  await assert.rejects(
    engine.execute("", "task", [lead(medium("claude-code"))], undefined, {
      ...noMedia,
      auto: [target("claude-code")],
    }),
    /medium/,
  );
  assert.equal(jobs.length, 0);
});

for (const provider of ["claude-code", "antigravity", "gemini-api"] as const)
  test("engine: " + provider + " の手動選択と追加質問では最新の提示を確認", async () => {
    let offered = ["medium", "xhigh"];
    const { engine, jobs, store } = harness(() => offered);
    await engine.execute("", "task", [lead(medium(provider))]);
    const id = store.sessions()[0].id;
    await engine.follow("", id, 0, "next");
    offered = ["xhigh"];
    await assert.rejects(engine.follow("", id, 0, "next"), /medium/);
    assert.equal(jobs.length, 2);
    await engine.execute("", "task", [lead({ ...target(provider), effort: "xhigh" })]);
    assert.equal(jobs[2].target.effort, "xhigh");
  });

test("engine: 明示 Codex medium はプール・公式提示の配線無しで従来どおり通る", async () => {
  const { engine, jobs, store } = harness();
  await engine.execute("", "task", [lead(medium("codex"))]);
  assert.equal(store.sessions()[0].status, "succeeded");
  assert.equal(jobs[0].target.effort, "medium");
  await engine.follow("", store.sessions()[0].id, 0, "more");
  assert.equal(jobs.length, 2);
});

test("engine: 追加質問は自動選択記録と現在の公式提示が無ければ medium を拒否", async () => {
  let offered = true;
  const { engine, store, jobs } = harness((t) => (offered ? offersMedium(t) : []));
  await engine.execute("", "task", [lead(medium("claude-code"))], undefined, {
    ...noMedia,
    auto: [target("claude-code")],
  });
  const id = store.sessions()[0].id;
  offered = false;
  await assert.rejects(engine.follow("", id, 0, "more"), /medium/);
  offered = true;

  const session = (sid: string) => ({
    id: sid,
    project: "",
    task: "t",
    members: [lead(medium("claude-code"))],
    status: "succeeded",
  });
  // 自動選択記録の無いセッション（旧形式・改竄）
  store.open(session("forged"));
  await assert.rejects(engine.follow("", "forged", 0, "more"), /medium/);
  // 記録と異なるモデル
  store.open(session("other"));
  store.event("other", 0, "auto", JSON.stringify(medium("claude-code", "x")));
  await assert.rejects(engine.follow("", "other", 0, "more"), /medium/);
  // 他エージェント（子）に付いた記録は親には使えない
  store.open(session("child"));
  store.event("child", 1, "auto", JSON.stringify(medium("claude-code")));
  await assert.rejects(engine.follow("", "child", 0, "more"), /medium/);
  assert.equal(jobs.length, 1);
});

test("engine: 親と子をそれぞれ自動選択 medium で実行し、各自の記録で追加質問を通す", async () => {
  const { engine, store, jobs } = harness(offersMedium);
  const team = [lead(medium("claude-code")), child(medium("antigravity"))];
  await engine.execute("", "task", team, undefined, {
    ...noMedia,
    auto: [target("claude-code"), target("antigravity")],
  });
  const [session] = store.sessions();
  assert.equal(session.status, "succeeded");
  assert.deepEqual(
    [...new Set(jobs.map((j) => JSON.stringify(j.target)))].sort(),
    [medium("antigravity"), medium("claude-code")].map((t) => JSON.stringify(t)).sort(),
  );
  const before = jobs.length;
  await engine.follow("", session.id, 1, "more");
  assert.deepEqual(jobs[before].target, medium("antigravity"));
  await engine.follow("", session.id, 0, "more");
  assert.deepEqual(jobs[before + 1].target, medium("claude-code"));
});

test("engine: 子の追加質問は子自身の自動選択記録が無ければ medium を拒否", async () => {
  const { engine, store, jobs } = harness(offersMedium);
  store.open({
    id: "s",
    project: "",
    task: "t",
    members: [lead(medium("claude-code")), child(medium("antigravity"))],
    status: "succeeded",
  });
  store.event("s", 0, "auto", JSON.stringify(medium("claude-code")));
  // 子の記録が親（agent 0）に付いていても子には使えない
  store.event("s", 0, "auto", JSON.stringify(medium("antigravity")));
  await assert.rejects(engine.follow("", "s", 1, "more"), /medium/);
  // 追加質問でも全メンバーの記録を検証するため、親宛ても拒否される
  await assert.rejects(engine.follow("", "s", 0, "more"), /medium/);
  assert.equal(jobs.length, 0);
});

class FakeChild extends EventEmitter {
  stdin = new PassThrough();
  stdout = new PassThrough();
  stderr = new PassThrough();
  kill() {
    return true;
  }
}

test("Claude adapter: medium を --effort medium として CLI に渡し、契約外は拒否", async () => {
  const calls: string[][] = [];
  const spawn: Spawn = (_command, args) => {
    calls.push(args);
    const child = new FakeChild();
    setImmediate(() => {
      child.stdout.end(
        JSON.stringify({ type: "result", subtype: "success", is_error: false, result: "done" }) +
          "\n",
      );
      child.stderr.end();
      setImmediate(() => child.emit("close", 0, null));
    });
    return child;
  };
  const c: Context = {
    cwd: process.cwd(),
    env: {},
    signal: AbortSignal.timeout(5000),
    emit() {},
    ask: async () => assert.fail("ask"),
    tool: async () => assert.fail("tool"),
  };
  const job = (effort: string) =>
    ({ task: "x", target: { ...target("claude-code", "opus"), effort } }) as Job;
  assert.equal(await createClaude({ spawn }).run(job("medium"), c), "done");
  assert.deepEqual(calls[0].slice(-2), ["--effort", "medium"]);
  await assert.rejects(
    createClaude({ spawn }).run(job("max"), c),
    /Claude では指定した推論レベルを利用できません/,
  );
  assert.equal(calls.length, 1);
  for (const effort of ["xhigh", "max"]) {
    assert.equal(
      await createClaude({ spawn }).run(job(effort), { ...c, supportedEfforts: [effort] }),
      "done",
    );
    assert.deepEqual(calls.at(-1)?.slice(-2), ["--effort", effort]);
  }
});
