import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync, readFileSync, mkdirSync, rmSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Forge, supportsNode } from "../host/forge.ts";

function stub(t: { after(fn: () => void): void }, status: string, version = "6.0.0") {
  const project = mkdtempSync(join(tmpdir(), "検証 forge "));
  t.after(() => rmSync(project, { recursive: true, force: true }));
  mkdirSync(join(project, "bin"));
  const file = join(project, "bin", "forge.mjs");
  writeFileSync(
    file,
    `import fs from 'node:fs'
 import {basename} from 'node:path'
 const [verb,opt]=process.argv.slice(2)
 if(opt!=='--json'||process.env.MOCK_FORGE_KEY||process.env.ELECTRON_RUN_AS_NODE)process.exit(78)
 fs.appendFileSync('calls',verb+' ')
 if(verb==='--version') console.log(JSON.stringify({version:'${version}'}))
 else if(verb==='status'){${status}} else process.exit(1)`,
  );
  return { project, file, log: join(project, "calls") };
}
const now = new Date().toISOString();
const sample = {
  schema: "forge-dashboard/v1",
  read_only_authority: true,
  presentation: {
    parent_host: "local",
    surface: "local-loopback",
    connection_state: "live",
  },
  design_system: {
    baseline: "digital-agency-design-system",
    tokens_version: "2.1.0",
    wcag_level: "AA",
    jis_x_8341_3: true,
  },
  error: null,
  revision: "a".repeat(64),
  freshness: {
    checked_at: now,
    last_success_at: now,
    attempted_at: now,
    changed_at: null,
    stale: false,
  },
  data: {
    project: "project",
    views: [
      "board",
      "backlog",
      "timeline",
      "features",
      "quality",
      "observations",
      "spec-decisions",
    ],
    features: [],
    observations: [],
    spec_decisions: [],
    wfi_summary: {
      draft: 0,
      human_pending: 0,
      human_blocked: 0,
      approved: 0,
      applied: 0,
      verified: 0,
      rejected: 0,
    },
    quality_summary: {
      mechanical_pass_rate: null,
      independent_verdict_pass_rate: null,
      drift_layers: {
        spec: "not-run",
        domain: "not-run",
        sql: "not-run",
        cloud: "not-run",
      },
      evidence_digests: {},
      hotfix_reconciliation_overdue: 0,
    },
    items: [
      {
        id: "CHG-012",
        title: "test",
        kind: "bugfix",
        state: "FAILED",
        risk_tier: "tier-1",
        approval_verified: false,
        next_command: "ignored",
      },
    ],
  },
};
const print = (obj: unknown) =>
  "console.log(JSON.stringify(" +
  JSON.stringify(obj).replace('"project":"project"', '"project":basename(process.cwd())') +
  "))";
test("A18 disabled, explicit read, filtered credentials and unverified commit", async (t) => {
  const { project, file, log } = stub(t, print(sample));
  const f = new Forge();
  f.disconnect();
  await assert.rejects(f.read(project, "forge"));
  assert.equal(existsSync(log), false);
  process.env.MOCK_FORGE_KEY = "dummy";
  try {
    const text = await f.read(project, file, process.execPath);
    assert.match(text, /CHG-012 FAILED/);
    assert.match(text, /未照合/);
    assert.equal(readFileSync(log, "utf8"), "--version status ");
  } finally {
    delete process.env.MOCK_FORGE_KEY;
  }
});
test("A18 incompatible version never runs status", async (t) => {
  const { project, file, log } = stub(t, "", "5.9.0");
  await assert.rejects(new Forge().read(project, file, process.execPath), /互換/);
  assert.equal(readFileSync(log, "utf8"), "--version ");
});
test("A18 failures", async (t) => {
  for (const [status, expected] of [
    ["process.exit(1)", /失敗/],
    ["process.exit(2)", /ブロック/],
    ["process.exit(3)", /不明/],
    ["process.exit(78)", /認証/],
    ['console.log("{")', /JSON/],
    ['console.log("a".repeat(1200000))', /サイズ/],
    ...[
      { schema: "unknown" },
      { read_only_authority: false },
      { error: {} },
      { data: {} },
      { freshness: { ...sample.freshness, stale: true } },
      {
        freshness: {
          ...sample.freshness,
          last_success_at: "2000-01-01T00:00:00Z",
        },
      },
      {
        presentation: {
          ...sample.presentation,
          connection_state: "disconnected",
        },
      },
    ].map((v) => [print({ ...sample, ...v }), /状態|期限/] as const),
  ] as const) {
    const { project, file } = stub(t, status);
    await assert.rejects(new Forge().read(project, file, process.execPath), expected);
  }
});
test("A18 timeout, disconnect, switch projects", async (t) => {
  const a = stub(t, "setInterval(()=>{},1000)"),
    b = stub(t, print(sample));
  await assert.rejects(new Forge(250).read(a.project, a.file, process.execPath), /時間/);
  const f = new Forge();
  const first = assert.rejects(f.read(a.project, a.file, process.execPath), /切断/);
  f.disconnect();
  await first;
  const old = assert.rejects(f.read(a.project, a.file, process.execPath), /切断/);
  assert.match(await f.read(b.project, b.file, process.execPath), /CHG-012/);
  await old;
});

test("A18 external Node required and mismatched project rejected", async (t) => {
  const { project, file, log } = stub(
    t,
    print({ ...sample, data: { ...sample.data, project: "other" } }),
  );
  const f = new Forge();
  await assert.rejects(f.read(project, file), /Node/);
  await assert.rejects(f.read(project, file, "node"), /絶対パス/);
  await assert.rejects(f.read(project, file, file), /Node/);
  assert.equal(existsSync(log), false);
  await assert.rejects(f.read(project, file, process.execPath), /プロジェクト不一致/);
  assert.equal(readFileSync(log, "utf8"), "--version status ");
});
test("A18 Forge v6 Node engine bounds", () => {
  for (const v of ["v24.22.2", "v25.9.0", "v26.13.0", "v27.0.0", "v28.0.0-rc.1", "invalid"])
    assert.equal(supportsNode(v), false, v);
  for (const v of ["v24.22.3", "v24.23.0", "v26.13.1", "v26.14.0", "v28.0.0", "v29.1.0"])
    assert.equal(supportsNode(v), true, v);
});
test(
  "A18 unsupported Node cannot start Forge",
  {
    skip: process.platform === "win32",
  },
  async (t) => {
    const { project, file, log } = stub(t, print(sample));
    const node = join(project, "node");
    writeFileSync(node, "#!/bin/sh\necho v26.13.0\n", { mode: 0o700 });
    await assert.rejects(new Forge().read(project, file, node), /非互換 Node/);
    assert.equal(existsSync(log), false);
  },
);
