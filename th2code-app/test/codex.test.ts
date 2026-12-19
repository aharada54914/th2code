import test from "node:test";
import assert from "node:assert/strict";
import { codex } from "../adapters/codex.ts";
import { mkdtempSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { command } from "../host/engine.ts";
import { levelsFor } from "../web-port/commands.ts";
import type { Job, Context, State } from "../contract.ts";

test(
  "A16 Codex stdio pagination, final message, rejection, no fallback and seven protocol traces",
  {
    skip: process.platform === "win32",
  },
  async (t) => {
    const cwd = mkdtempSync(join(tmpdir(), "codex-test-"));
    t.after(() => rmSync(cwd, { recursive: true, force: true }));
    writeFileSync(
      join(cwd, "codex"),
      `#!/usr/bin/env node
if(process.argv.slice(2).some(arg=>/^(analytics[.]|feedback[.]|otel[.]|check_for_update_on_startup=)/.test(arg)))process.exit(1)
const send=x=>console.log(JSON.stringify(x))
require('readline').createInterface({input:process.stdin}).on('line',s=>{
 const {method:m,id,params:p,result:r}=JSON.parse(s)
 const reply=result=>send({id,result})
 const ids={threadId:'a',turnId:'b'}
 if(m==='initialize') reply({})
 if(m==='account/read') reply({account:{type:'chatgpt',planType:process.env.PLAN}})
 if(m==='model/list' && process.env.PLAN==='enterprise'){
   if(p.includeHidden!==false)process.exit(1)
   const levels=p.cursor?['low','max']:['low','medium','high','xhigh','max','ultra','persistent']
   return reply({data:[{model:p.cursor?'work-b':'work-a',supportedReasoningEfforts:levels.map(reasoningEffort=>({reasoningEffort}))},{model:'internal',hidden:true}],nextCursor:p.cursor?null:'next'})
 }
 if(m==='config/read') reply({config:{...process.env.STATS_ENABLED ? {analytics:{enabled:true},feedback:{enabled:true},otel:{exporter:'otlp-http'}} : {},mcp_servers:{},web_search:'disabled',agents:{enabled:false},features:Object.fromEntries(process.argv.slice(2).flatMap((a,i)=>a==='--disable'?[[process.argv[i+3],false]]:[]))}})
 if(m==='model/list') reply({data:[{model:p.cursor?'two':'one',supportedReasoningEfforts:[{reasoningEffort:'low'}]}],nextCursor:p.cursor?null:'n'})
 if(m==='thread/start')reply({model:p.model,thread:{id:'a'},modelProvider:'openai',sandbox:{type:'readOnly',networkAccess:false}})
 if(m==='turn/start'){
 if(process.env.PLAN==='enterprise' && p.effort!=='persistent')process.exit(1)
 if(p.input[0].text==='effort' && p.effort!=='low')process.exit(1)
 if('approvalPolicy' in p)process.exit(1)
 reply({turn:{id:'b'}})
 if(p.input[0].text.startsWith('trace:')){
  for(const token of p.input[0].text.slice(6).split(',')){
   if(token==='disconnect')return process.stdin.destroy()
   if(token==='broken')return console.log('{')
   if(token==='end'||token==='staleEnd')send({method:'turn/completed',params:{threadId:'a',turn:{id:token==='end'?'b':'old',status:'completed'}}})
   else send({method:'item/completed',params:{threadId:token==='foreign'?'other':'a',turnId:token==='old'?'old':'b',item:{id:'message',type:'agentMessage',text:token}}})
  }
  return
 }
 send({method:'item/agentMessage/delta',params:{...ids,delta:'ok'}})
 if(p.input[0].text==="interrupt")return
 send({method:'item/commandExecution/requestApproval',id:55,params:{...ids,command:'echo unsafe'}})
 }
 if(!m&&id===55&&r.decision==='decline')send({method:'item/fileChange/requestApproval',id:56,params:ids})
 if(!m&&id===56&&r.decision==='decline')send({method:'item/permissions/requestApproval',id:57,params:ids})
 if(!m&&id===57&&r.scope==='turn'&&Object.keys(r.permissions).length===0){
 send({method:'item/completed',params:{...ids,item:{type:'agentMessage',text:'final'}}})
 for(const [turnId,totalTokens] of [['b',6],['b',12],['b',12],['wrong',70]])send({method:'thread/tokenUsage/updated',params:{...ids,turnId,tokenUsage:{total:{totalTokens},last:{totalTokens:3}}}})
 send({method:'turn/completed',params:{threadId:'a',turn:{id:'b',status:'completed'}}})
 }
})
`,
      { mode: 0o700 },
    );
    const chunks: string[] = [];
    const reports: number[] = [];
    let refusals = 0;
    // Each CLI invocation gets its own deadline. A slow earlier replay must
    // not turn an explicit cancellation into a pre-spawn TimeoutError.
    const env = { PATH: cwd + ":" + dirname(process.execPath) };
    const context = (): Context => ({
      invalidatePermission: () => {
        refusals++;
      },
      reportTokens: (n) => reports.push(n),
      cwd,
      env,
      signal: AbortSignal.timeout(5000),
      emit: (s) => chunks.push(s),
      ask: async () => assert.fail("unsafe grants"),
      tool: async () => assert.fail(),
    });
    assert.deepEqual(await codex.models(context()), ["one", "two"]);
    await t.test("ChatGPT Enterprise の表示モデルごとに推論レベルを選択・送信する", async () => {
      const offered: Record<string, string[]> = {};
      const enterprise = (): Context => ({
        ...context(),
        env: { ...env, PLAN: "enterprise" },
        reportEfforts(model, levels) {
          offered[model] = levels;
        },
        emit() {},
        reportTokens: undefined,
        invalidatePermission: undefined,
      });
      assert.deepEqual(await codex.models(enterprise()), ["work-a", "work-b"]);
      const state = { efforts: { codex: offered } } as State;
      const target = {
        provider: "codex",
        connectionId: "codex",
        modelId: "work-a",
        effort: "persistent",
      } as const;
      assert.deepEqual(levelsFor(state, target), [
        "low",
        "medium",
        "high",
        "xhigh",
        "max",
        "ultra",
        "persistent",
      ]);
      const other = { ...target, modelId: "work-b" };
      assert.deepEqual(levelsFor(state, other), ["low", "max"]);
      const start = (connectionId: string) => ({
        type: "start",
        task: "enterprise",
        members: [{ role: "lead", target: { ...target, connectionId }, paths: [], seconds: 10 }],
      });
      assert.equal(command.safeParse(start("claude-code")).success, false);
      const cmd = command.parse(start("codex"));
      assert.ok(cmd.type === "start");
      const job = { target: cmd.members[0]!.target, task: cmd.task } as Job;
      assert.equal(await codex.run(job, enterprise()), "final");
      await assert.rejects(
        codex.run({ ...job, target: other }, enterprise()),
        /指定した推論レベルを利用できません/,
      );
    });
    await t.test("統計・フィードバック・OTel の有効設定でも接続できる", async () => {
      assert.deepEqual(await codex.models({ ...context(), env: { ...env, STATS_ENABLED: "1" } }), [
        "one",
        "two",
      ]);
    });
    await t.test("model/list の supportedReasoningEfforts をモデル別に報告する", async () => {
      const seen: [string, string[]][] = [];
      await codex.models({ ...context(), reportEfforts: (m, e) => seen.push([m, e]) });
      assert.deepEqual(seen, [
        ["one", ["low"]],
        ["two", ["low"]],
      ]);
    });
    const job = {
      target: { modelId: "two", provider: "codex", connectionId: "codex" },
      task: "a",
    } as Job;
    assert.equal(await codex.run(job, context()), "final");
    assert.ok(chunks.includes("ok"));
    assert.deepEqual(reports, [12]);
    assert.equal(refusals, 3);
    assert.equal(
      await codex.run(
        { ...job, task: "effort", target: { ...job.target, effort: "low" } },
        context(),
      ),
      "final",
    );
    await assert.rejects(
      codex.run({ ...job, target: { ...job.target, effort: "high" } }, context()),
      /Codex では指定した推論レベルを利用できません/,
    );
    // Synthetic stdio records. The first terminal event closes the reference turn.
    for (const trace of [
      ["final", "end"],
      ["foreign", "old", "staleEnd", "final", "final", "end", "end"],
      ["final", "old", "foreign", "end"],
      ["end", "final"],
      ["foreign", "old", "end"],
      ["final", "disconnect"],
      ["final", "broken"],
    ]) {
      const terminal = trace.findIndex((x) => ["end", "broken", "disconnect"].includes(x));
      const expected = trace[terminal] === "end" && trace.slice(0, terminal).includes("final");
      const replay = codex.run({ ...job, task: "trace:" + trace.join(",") }, context());
      if (expected) assert.equal(await replay, "final", trace.join(","));
      else
        await assert.rejects(
          replay,
          trace[terminal] === "broken"
            ? SyntaxError
            : trace[terminal] === "disconnect"
              ? /切断/
              : /応答未完了/,
        );
    }
    const ctrl = new AbortController();
    const interrupt = context();
    await assert.rejects(
      codex.run(
        { ...job, task: "interrupt" },
        {
          ...interrupt,
          signal: AbortSignal.any([interrupt.signal, ctrl.signal]),
          emit: () => ctrl.abort(),
        },
      ),
      { name: "AbortError" },
    );
    job.target.modelId = "gone";
    await assert.rejects(codex.run(job, context()), /モデル/);
  },
);
