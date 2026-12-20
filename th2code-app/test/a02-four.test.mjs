import assert from "node:assert/strict";
import { readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import { Engine } from "../host/engine.ts";
import { Store } from "../host/store.ts";
import { fixture } from "../scripts/fixture.mjs";
import {
  checkIsolation,
  decodeMain,
  preflight,
  productionMain,
  sha,
  task,
  verifyFour,
} from "../scripts/a02-four.mjs";
import { registry } from "./replay.ts";

test("A02 production enables official agy permissions only on macOS and Windows x64", (t) => {
  const bytes = productionMain();
  const main = decodeMain(bytes);
  // Bind the status, team guard and Decision 2 guard to the same OS check.
  const status =
    /\.length\?\w+==="antigravity"\?(\w+)\?"ACP 接続済み・公式 CLI の権限で実行":"ACP 接続済み・候補のみ。"\+(\w+):"候補取得済み・利用権未確認"/.exec(
      main,
    );
  assert.ok(status, "both platform-specific health labels");
  const [, allowed, reason] = status;
  assert.match(
    main,
    new RegExp(
      "\\b" +
        allowed +
        '=process\\.platform==="darwin"\\|\\|process\\.platform==="win32"&&process\\.arch==="x64"[,;]',
    ),
  );
  assert.ok(
    main.includes(reason + '="Antigravity の実行は macOS と Windows x64 に対応しています。"'),
  );
  const team =
    /if\(!(\w+)&&\w+\.some\((\w+)=>\2\.target\?\.provider==="antigravity"\)\)throw Error\((\w+)\)/.exec(
      main,
    );
  assert.ok(team, "start and follow reject any agy member on unsupported platforms");
  assert.equal(team[1], allowed);
  assert.equal(team[3], reason);
  const light =
    /if\((\w+)&&\(\w+\(\1\.provider,\1\.connectionId\),!(\w+)&&\1\.provider==="antigravity"\|\|!\w+\[\1\.connectionId\]\?\.includes\(\1\.modelId\)\)\)throw Error\("軽量モデルが利用できません"\)/.exec(
      main,
    );
  assert.ok(light, "Decision 2 rejects agy on unsupported platforms");
  assert.equal(light[2], allowed);
  // Legacy four-provider proof still requires isolation on every platform.
  const reasons = preflight(true, bytes);
  assert.deepEqual(reasons, ["Antigravity は候補取得のみ"]);
  t.diagnostic(
    JSON.stringify({
      main: sha(bytes),
      keyPresentControl: true,
      blockers: reasons,
    }),
  );
});

test("A02 official CLI permissions do not attest isolation", () => {
  assert.throws(
    () =>
      checkIsolation({
        health: { antigravity: "ACP 接続済み・公式 CLI の権限で実行" },
      }),
    assert.AssertionError,
  );
});

test("A02 missing key, candidate-only host, forged positive and replay cannot start", () => {
  const forged = "ACP 接続済み・隔離確認済み";
  assert.ok(preflight(true, forged).includes("本番ソースと配布版が不一致"));
  assert.ok(preflight(false, forged).includes("GEMINI_API_KEY 未設定"));
  assert.ok(preflight(true, "ACP 接続済み・候補のみ。").includes("Antigravity は候補取得のみ"));
  assert.ok(
    preflight(true, "Antigravity は操作の隔離を確認できないため実行できません。").includes(
      "Antigravity 本番実行拒否（操作の隔離未確認）",
    ),
  );
  assert.ok(preflight(true, `${forged}process.env.TH2_FIXTURE`).includes("試験用ビルド"));
  const bytes = productionMain();
  const tampered = bytes
    .toString()
    .replaceAll('process.platform==="darwin"', 'process.platform==="linux"');
  assert.notEqual(tampered, bytes.toString());
  assert.ok(preflight(true, tampered).includes("本番ソースと配布版が不一致"));
  const replaced = decodeMain(bytes)
    .replaceAll("ACP 接続済み・公式 CLI の権限で実行", forged)
    .replaceAll("ACP 接続済み・候補のみ。", forged)
    .replaceAll("Antigravity は操作の隔離を確認できないため実行できません。", forged);
  assert.deepEqual(preflight(true, replaced), ["本番ソースと配布版が不一致"]);
});

test("A02 synthetic verifier contract only", async (t) => {
  const project = fixture();
  const db = new Store(":memory:");
  t.after(() => {
    db.db.close();
    rmSync(project, { recursive: true, force: true });
  });
  const providers = ["codex", "claude-code", "gemini-api", "antigravity"];
  const models = providers.map((p) => `${p}-local`);
  const paths = ["src/label.js", "test/label.test.js"];
  const members = ["lead", "implement", "test", "review"].map((role, i) => ({
    role,
    paths: i === 1 ? [paths[0]] : i === 2 ? [paths[1]] : paths,
    seconds: 10,
    target: {
      provider: providers[i],
      connectionId: providers[i],
      modelId: models[i],
    },
  }));
  const draft = members.map((m) => ({
    role: m.role,
    provider: m.target.provider,
    modelId: m.target.modelId,
    pathsText: m.paths.join("\n"),
  }));
  const state = {
    health: { antigravity: "ACP 接続済み・隔離確認済み" },
    models: Object.fromEntries(providers.map((p, i) => [p, [models[i]]])),
  };
  const engine = new Engine(db, {
    ...registry,
    codex: {
      ...registry.codex,
      async run(job, c) {
        if (job.task.startsWith("Plan")) return registry.codex.run(job, c);
        return "trim を追加。旧実装 exit 1。統合版 exit 0。";
      },
    },
  });
  await engine.execute(project, task, members);
  const rows = (q) => db.db.prepare(q).all();
  const data = {
    models,
    draft,
    state,
    session: rows("select * from sessions")[0],
    events: db.events(),
    runs: rows("select * from runs order by rowid"),
    deliveries: rows(
      "select runs.agent,outbox.* from outbox left join runs on runs.id=outbox.run order by agent",
    ),
    files: paths.map((p) => readFileSync(join(project, p), "utf8")),
  };
  const proof = verifyFour(data);
  assert.equal(proof.delivered, 3);
  assert.ok(proof.parallel && proof.reviewApproved && proof.parentIncludesDiff);
  await t.test("row order and TAP do not change verdict", () => {
    const copy = structuredClone(data);
    copy.runs.reverse();
    copy.deliveries.reverse();
    const output = copy.events.filter((e) => e.kind === "command")[1];
    output.text = output.text
      .replace(/^ℹ /gm, "# ")
      .replaceAll("\n", "\r\n")
      .replace("exit 0\r\n", "exit 0\n");
    assert.deepEqual(verifyFour(copy), proof);
  });
  const changeMember = (d, i, change) => {
    const team = JSON.parse(d.session.members);
    change(team[i]);
    d.session.members = JSON.stringify(team);
  };
  const event = (d, k) => d.events.find((e) => e.kind === k);
  const modifySummary = (d, fn) => {
    const e = d.events.at(-1);
    e.text = fn(e.text);
    d.runs.at(-1).result = e.text;
  };
  const invalid = {
    "incomplete integrated suite": (d) => {
      d.events.filter((e) => e.kind === "command")[1].text = "node --test exit 0\n# fail 0";
    },
    "duplicate parent plan instead of result": (d) => {
      d.runs.at(-1).result = d.runs[0].result;
    },
    "two providers even with distinct models": (d) => {
      for (const i of [2, 3])
        changeMember(d, i, (m) => {
          m.target.provider = m.target.connectionId = providers[i - 2];
        });
    },
    "wrong role": (d) =>
      changeMember(d, 2, (m) => {
        m.role = "custom";
      }),
    "secondary connection": (d) =>
      changeMember(d, 2, (m) => {
        m.target.connectionId = "gemini-secondary";
      }),
    "wrong model": (d) =>
      changeMember(d, 3, (m) => {
        m.target.modelId = "other";
      }),
    "review scope missing test": (d) =>
      changeMember(d, 3, (m) => {
        m.paths.pop();
      }),
    "draft differs": (d) => {
      d.draft[1].provider = "codex";
    },
    "candidate only": (d) => {
      d.state.health.antigravity = "ACP 接続済み・候補のみ。";
    },
    "unoffered model": (d) => {
      d.state.models.codex = [];
    },
    "session mismatch": (d) => {
      d.events[0].sessionId = "other";
    },
    "outbox undelivered": (d) => {
      d.deliveries[0].delivered = 0;
    },
    "wrong runtime route": (d) => {
      event(d, "running").text = "claude-code / wrong · #1";
    },
    "serial children": (d) => {
      const start = d.events.findIndex((e) => e.agent === 2 && e.kind === "running");
      const [entry] = d.events.splice(start, 1);
      d.events.splice(
        d.events.findIndex((e) => e.agent === 1 && e.kind === "succeeded") + 1,
        0,
        entry,
      );
      d.events.forEach((e, i) => {
        e.seq = i + 1;
      });
    },
    "wrong old exit": (d) => {
      event(d, "command").text = "旧実装 + 新テスト exit 0\nERR_ASSERTION";
    },
    "wrong integrated exit": (d) => {
      d.events.filter((e) => e.kind === "command")[1].text = "node --test exit 1\nℹ fail 0";
    },
    "test suite not updated": (d) => {
      d.files[1] = readFileSync(join("fixture", paths[1]), "utf8");
    },
    "review hash": (d) => {
      event(d, "review").text = "0".repeat(64);
    },
    "applied hash": (d) => {
      event(d, "applied").text = "0".repeat(64);
    },
    "review before tests": (d) => {
      const a = event(d, "command"),
        b = event(d, "review");
      [a.kind, b.kind] = [b.kind, a.kind];
    },
    "review rejected": (d) => {
      const e = d.events.find((e) => e.agent === 3 && e.kind === "succeeded");
      e.text = d.runs[3].result = '{"ok":false,"summary":"reject"}';
      d.deliveries[2].message = JSON.stringify([3, "succeeded", e.text]);
    },
    "summary without patch": (d) => modifySummary(d, (s) => s.replace(event(d, "diff").text, "")),
    "wrong model report": (d) =>
      modifySummary(d, (s) => s.replace("旧実装 exit 1", "旧実装 exit 0")),
    "wrong host report": (d) =>
      modifySummary(d, (s) => s.replace("新テスト exit 1", "新テスト exit 0")),
  };
  for (const [name, mutate] of Object.entries(invalid))
    await t.test(name, () => {
      const copy = structuredClone(data);
      mutate(copy);
      copy.runs.reverse();
      copy.deliveries.reverse();
      assert.throws(() => verifyFour(copy), assert.AssertionError);
    });
});
