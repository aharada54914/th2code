import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { command } from "../host/engine.ts";
import { codex } from "../adapters/codex.ts";
import type { Job, Context } from "../contract.ts";

// Decision 2: Codex fake CLI 境界で turn/start の effort を独立検証する（A16 とは別のフェイク）。
// フェイクは受け取った turn/start と thread/start の params を最終メッセージとして返す。
const fake = `#!/usr/bin/env node
const send=x=>console.log(JSON.stringify(x))
require('readline').createInterface({input:process.stdin}).on('line',s=>{
 const {method:m,id,params:p}=JSON.parse(s)
 const reply=result=>send({id,result})
 if(m==='initialize')reply({})
 if(m==='config/read')reply({config:{mcp_servers:{},web_search:'disabled',agents:{enabled:false},features:Object.fromEntries(process.argv.slice(2).flatMap((a,i)=>a==='--disable'?[[process.argv[i+3],false]]:[]))}})
 if(m==='account/read')reply({account:{type:'chatgpt'}})
 if(m==='model/list')reply({data:[
  ...(process.env.OFFER_MEDIUM ? [{model:'astra',supportedReasoningEfforts:[{reasoningEffort:'medium'}]}] : []),
  {model:'both',supportedReasoningEfforts:[{reasoningEffort:'low'},{reasoningEffort:'high'}]},
  {model:'lowonly',supportedReasoningEfforts:[{reasoningEffort:'low'}]},
  {model:'none'}
 ],nextCursor:null})
 if(m==='thread/start'){globalThis.thread=p;reply({model:p.model,thread:{id:'t'},modelProvider:'openai',sandbox:{type:'readOnly',networkAccess:false}})}
 if(m==='turn/start'){
  if(process.env.OFFER_MEDIUM)require('node:fs').appendFileSync('turns',JSON.stringify(p.effort))
  reply({turn:{id:'u'}})
  const seen={hasEffort:'effort' in p,effort:p.effort??null,threadEffort:'effort' in globalThis.thread||'reasoningEffort' in globalThis.thread}
  send({method:'item/completed',params:{threadId:'t',turnId:'u',item:{type:'agentMessage',text:JSON.stringify(seen)}}})
  send({method:'turn/completed',params:{threadId:'t',turn:{id:'u',status:'completed'}}})
 }
})
`;

test(
  "Decision 2 Codex effort: low/high は turn/start に渡り、省略時は effort を送らない",
  {
    skip: process.platform === "win32",
  },
  async (t) => {
    const cwd = mkdtempSync(join(tmpdir(), "codex-effort-"));
    t.after(() => rmSync(cwd, { recursive: true, force: true }));
    writeFileSync(join(cwd, "codex"), fake, { mode: 0o700 });
    const c: Context = {
      cwd,
      env: { PATH: cwd + ":" + dirname(process.execPath) },
      signal: AbortSignal.timeout(10000),
      emit() {},
      ask: async () => assert.fail("ask"),
      tool: async () => assert.fail("tool"),
    };
    const run = async (modelId: string, effort?: "low" | "high") =>
      JSON.parse(
        await codex.run(
          {
            task: "x",
            target: {
              provider: "codex",
              connectionId: "codex",
              modelId,
              ...(effort ? { effort } : {}),
            },
          } as Job,
          c,
        ),
      );

    await t.test("モデル別の対応 effort を報告する", async () => {
      const seen: [string, string[]][] = [];
      assert.deepEqual(await codex.models({ ...c, reportEfforts: (m, e) => seen.push([m, e]) }), [
        "both",
        "lowonly",
        "none",
      ]);
      assert.deepEqual(seen, [
        ["both", ["low", "high"]],
        ["lowonly", ["low"]],
        ["none", []],
      ]);
    });
    await t.test("low", async () => {
      assert.deepEqual(await run("both", "low"), {
        hasEffort: true,
        effort: "low",
        threadEffort: false,
      });
    });
    await t.test("high", async () => {
      assert.deepEqual(await run("both", "high"), {
        hasEffort: true,
        effort: "high",
        threadEffort: false,
      });
    });
    await t.test("省略", async () => {
      assert.deepEqual(await run("both"), {
        hasEffort: false,
        effort: null,
        threadEffort: false,
      });
      // 対応 effort 未提示のモデルでも省略なら実行でき、effort を送らない
      assert.deepEqual(await run("none"), {
        hasEffort: false,
        effort: null,
        threadEffort: false,
      });
    });
    await t.test("未対応 effort は turn/start 前に拒否する", async () => {
      await assert.rejects(run("lowonly", "high"), /Codex では指定した推論レベルを利用できません/);
      await assert.rejects(run("none", "low"), /Codex では指定した推論レベルを利用できません/);
    });
  },
);

function mediumStart(provider: string, connectionId = provider, modelId = "astra") {
  return command.parse({
    type: "start",
    task: "synthetic",
    members: [
      {
        role: "lead",
        target: { provider, connectionId, modelId, effort: "medium" },
        paths: [],
        seconds: 10,
      },
    ],
  });
}

test("明示 medium はプロバイダーと一致する接続だけに限定する", () => {
  assert.equal(mediumStart("codex").type, "start");
  assert.equal(mediumStart("gemini-api", "gemini-secondary").type, "start");
  for (const provider of ["claude-code", "gemini-api", "antigravity"]) {
    assert.equal(mediumStart(provider).type, "start");
    assert.throws(() => mediumStart(provider, "codex"), /接続先/);
  }
  assert.throws(() => mediumStart("codex", "gemini-secondary"), /接続先/);
});

test(
  "明示 medium は選択モデルが提示した場合だけ start から turn/start に渡る",
  {
    skip: process.platform === "win32",
  },
  async (t) => {
    const cwd = mkdtempSync(join(tmpdir(), "codex-medium-"));
    t.after(() => rmSync(cwd, { recursive: true, force: true }));
    writeFileSync(join(cwd, "codex"), fake, { mode: 0o700 });
    const offered = new Map<string, string[]>();
    const c: Context = {
      cwd,
      env: { PATH: cwd + ":" + dirname(process.execPath), OFFER_MEDIUM: "1" },
      signal: AbortSignal.timeout(10000),
      reportEfforts: (model, levels) => offered.set(model, levels),
      emit() {},
      ask: async () => assert.fail("ask"),
      tool: async () => assert.fail("tool"),
    };
    await codex.models(c);
    assert.deepEqual(offered.get("astra"), ["medium"]);
    const run = async (modelId: string) => {
      const cmd = mediumStart("codex", "codex", modelId);
      assert.ok(cmd.type === "start");
      return codex.run({ task: cmd.task, target: cmd.members[0].target } as Job, c);
    };
    assert.deepEqual(JSON.parse(await run("astra")), {
      hasEffort: true,
      effort: "medium",
      threadEffort: false,
    });
    for (const model of ["both", "none"]) {
      await assert.rejects(run(model), /Codex では指定した推論レベルを利用できません/);
    }
    assert.equal(readFileSync(join(cwd, "turns"), "utf8"), '"medium"');
  },
);
