import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { rmSync } from "node:fs";
import test from "node:test";
import type { Member, Provider } from "../contract.ts";
import { Engine } from "../host/engine.ts";
import { Store } from "../host/store.ts";
import { fixture } from "../scripts/fixture.mjs";
import { registry } from "./replay.ts";

const member = (provider: Provider, role: Member["role"], paths: string[] = []): Member => ({
  role,
  paths,
  seconds: 10,
  target: { provider, connectionId: provider, modelId: provider + "-local" },
});

test("A02 host retains exact reviewed diff and measured exits even when the parent omits them", async (t) => {
  const cwd = fixture();
  const store = new Store(":memory:");
  t.after(() => {
    store.db.close();
    rmSync(cwd, { recursive: true, force: true });
  });
  const model = "回答に測定値なし";
  const engine = new Engine(store, {
    ...registry,
    codex: {
      ...registry.codex,
      async run(job, ctx) {
        if (job.task.startsWith("Plan")) return registry.codex.run(job, ctx);
        return model;
      },
    },
  });
  const paths = ["src/label.js", "test/label.test.js"];
  await engine.execute(cwd, "trim", [
    member("codex", "lead", paths),
    member("claude-code", "implement", [paths[0]]),
    member("gemini-api", "test", [paths[1]]),
    member("antigravity", "review", paths),
  ]);
  assert.equal(store.sessions()[0].status, "succeeded");
  const events = store.events();
  const diff = events.find((e) => e.kind === "diff")!.text;
  const hash = createHash("sha256").update(diff).digest("hex");
  assert.equal(events.find((e) => e.kind === "review")!.text, hash);
  assert.equal(events.find((e) => e.kind === "applied")!.text, hash);
  const commands = events.filter((e) => e.kind === "command").map((e) => e.text.split("\n")[0]);
  assert.deepEqual(commands, ["旧実装 + 新テスト exit 1", "node --test exit 0"]);
  const final = events.filter((e) => e.kind === "succeeded" && e.agent === 0).at(-1)!.text;
  assert.equal(
    final,
    `【ホスト実測】\n${commands[0]}\n統合版 ${commands[1]}\nレビュー済み差分 SHA-256 ${hash}\n${diff}\n【親モデルの回答】\n${model}`,
  );
  assert.equal(
    store.db.prepare("SELECT result FROM runs WHERE agent=0 ORDER BY rowid DESC LIMIT 1").get()
      ?.result,
    final,
  );
});

test("A02 unchanged response when there is no patch", async (t) => {
  const store = new Store(":memory:");
  t.after(() => store.db.close());
  const engine = new Engine(store, {
    ...registry,
    codex: {
      ...registry.codex,
      async run() {
        return "通常回答";
      },
    },
  });
  await engine.execute("", "plain", [member("codex", "lead")]);
  assert.equal(store.events().at(-1)?.text, "通常回答");
});
