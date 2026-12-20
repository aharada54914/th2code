import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test, { type TestContext } from "node:test";
import { verifiedAgy } from "../adapters/agy.ts";
import type { Context, Job } from "../contract.ts";

// session/new deliberately advertises a stale choice. Only the selection
// response describes the thought levels available for that particular model.
const peer = String.raw`
const fs = require("node:fs");
const scenario = process.env.SCENARIO;
const sessionId = "synthetic";
const select = (id,currentValue,values) => ({
 id,category:id,type:"select",currentValue,options:values.map(value=>({value,name:value}))
});
let model = select("model","alpha",["alpha","beta"]);
let thought = select("thought_level","medium",["medium"]);
let mode = select("mode","default",["default","auto"]);
if(scenario==="alias")model.id="llm_model";
if(scenario==="modeAsModel"){model.id="mode";model.currentValue="default";mode=null;}
if(scenario==="duplicate")thought.id=model.id;
if(scenario==="sharedRole"){model.id="thought_level";thought=null;}
const config = () => [model,thought,mode].filter(Boolean);
const send = o => process.stdout.write(JSON.stringify({jsonrpc:"2.0",...o})+"\n");
require("node:readline").createInterface({input:process.stdin}).on("line",line=>{
 const {id,method,params}=JSON.parse(line);
 const {configId,value}=params;
 fs.appendFileSync("calls",[method,configId,value].filter(Boolean).join(" ")+"\n");
 if(method==="initialize")return send({id,result:{protocolVersion:1}});
 if(method==="session/new")return send({id,result:{sessionId,configOptions:config()}});
 if(params.sessionId!==sessionId)return send({id,error:{code:-32602,message:"session"}});
 if(method==="session/set_config_option"){
  if(configId==="model" || configId==="llm_model"){
   model.currentValue=scenario==="wrongInitialModel"?"alpha":value;
   thought=value==="alpha" ? select("thought_level","low",["low"]) :
      select("thought_level","high",["medium","high"]);
   if(scenario==="unsupported")thought=select("thought_level","high",["high"]);
   if(scenario==="absent")thought=null;
   if(scenario==="modeAsEffort"){thought.id="mode";thought.currentValue="default";mode=null;}
   if(scenario==="collision")thought.id=model.id;
   if(scenario==="spoofUpdate")send({method:"session/update",params:{sessionId,update:{
    sessionUpdate:"config_option_update",configOptions:[model,{...thought,id:"mode",currentValue:"default"}]
   }}});
  }else if(configId==="thought_level"){
   if(scenario==="rejected")return send({id,error:{code:-32602,message:"unsupported"}});
   thought.currentValue=scenario==="wrongEffort"?"high":value;
   if(scenario==="wrongModel")model.currentValue="alpha";
   if(scenario==="wrongMode")mode.currentValue="auto";
   if(scenario==="lostMode")mode=null;
   if(scenario==="lostEffort")thought=null;
   if(scenario==="lostModel")model=null;
  }
  return send({id,result:{configOptions:config()}});
 }
 if(method==="session/prompt"){
  send({method:"session/update",params:{sessionId,update:{sessionUpdate:"agent_message_chunk",content:{type:"text",text:"ok"}}}});
  return send({id,result:{stopReason:"end_turn"}});
 }
 send({id,error:{code:-32601,message:"unexpected method"}});
});
`;

function fixture(t: TestContext, scenario = "normal") {
  const dir = mkdtempSync(join(tmpdir(), "agy-effort-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const win = process.platform === "win32";
  const bin = join(dir, win ? "acp" : "agy");
  writeFileSync(bin, win ? peer : "#!" + process.execPath + "\n" + peer, {
    mode: 0o700,
  });
  const ctx: Context = {
    cwd: dir,
    env: {
      PATH: process.env.PATH,
      SystemRoot: process.env.SystemRoot,
      TH2CODE_AGY_BIN: win ? process.execPath : bin,
      SCENARIO: scenario,
    },
    signal: AbortSignal.timeout(8000),
    emit() {},
    ask: async () => assert.fail("unexpected permission request"),
    tool: async () => assert.fail("unexpected tool request"),
  };
  const calls = () => readFileSync(join(dir, "calls"), "utf8").trim().split("\n");
  return { ctx, calls };
}

const job: Job = {
  sessionId: "s",
  agentId: "a",
  parentAgentId: null,
  runId: "r",
  attempt: 1,
  target: {
    provider: "antigravity",
    connectionId: "agy",
    modelId: "beta",
    effort: "medium",
  },
  role: "implement",
  task: "synthetic",
  baseRevision: "base",
  workspaceId: "ws",
  scopeId: "scope",
  contextManifestId: "manifest",
  budgetId: "budget",
};
const start = ["initialize", "session/new"];
const model = "session/set_config_option model beta";
const effort = "session/set_config_option thought_level medium";

test("verifiedAgy lists models without probing levels when no reporter is present", async (t) => {
  const { ctx, calls } = fixture(t);
  assert.deepEqual(await verifiedAgy.models(ctx), ["alpha", "beta"]);
  assert.deepEqual(calls(), start);
});

test("verifiedAgy reports only the levels returned for each selected model", async (t) => {
  const { ctx, calls } = fixture(t);
  const reports: Record<string, string[]> = {};
  ctx.reportEfforts = (id, levels) => {
    reports[id] = levels;
  };
  assert.deepEqual(await verifiedAgy.models(ctx), ["alpha", "beta"]);
  assert.deepEqual(reports, { alpha: ["low"], beta: ["medium", "high"] });
  assert.deepEqual(
    calls()
      .filter((c) => c.startsWith("session/set_"))
      .sort(),
    ["session/set_config_option model alpha", model],
  );
  assert.ok(!calls().includes("session/prompt"));
});

test("verifiedAgy confirms model then thought level before the only prompt", async (t) => {
  const { ctx, calls } = fixture(t);
  assert.equal(await verifiedAgy.run(job, ctx), "ok");
  assert.deepEqual(calls(), [...start, model, effort, "session/prompt"]);
});

for (const scenario of [
  "unsupported",
  "absent",
  "wrongInitialModel",
  "rejected",
  "wrongEffort",
  "lostEffort",
  "wrongModel",
  "lostModel",
  "wrongMode",
  "lostMode",
]) {
  test("verifiedAgy refuses to prompt on " + scenario, async (t) => {
    const { ctx, calls } = fixture(t, scenario);
    await assert.rejects(verifiedAgy.run(job, ctx));
    const beforeEffort = ["unsupported", "absent", "wrongInitialModel"].includes(scenario);
    assert.deepEqual(calls(), [...start, model, ...(beforeEffort ? [] : [effort])]);
  });
}

test("verifiedAgy preserves a distinct model alias", async (t) => {
  const { ctx, calls } = fixture(t, "alias");
  assert.equal(await verifiedAgy.run(job, ctx), "ok");
  assert.deepEqual(calls(), [
    ...start,
    "session/set_config_option llm_model beta",
    effort,
    "session/prompt",
  ]);
});

for (const scenario of [
  "modeAsModel",
  "duplicate",
  "sharedRole",
  "modeAsEffort",
  "collision",
  "spoofUpdate",
]) {
  test("verifiedAgy blocks conflicting IDs before write: " + scenario, async (t) => {
    const { ctx, calls } = fixture(t, scenario);
    await assert.rejects(verifiedAgy.run(job, ctx), /設定 ID/);
    const allowed = ["modeAsModel", "duplicate", "sharedRole"].includes(scenario)
      ? start
      : [...start, model];
    assert.deepEqual(
      calls().filter((c) => c !== "session/cancel"),
      allowed,
    );
  });
}

test("effort discovery stops if an update impersonates mode", async (t) => {
  const { ctx, calls } = fixture(t, "spoofUpdate");
  ctx.reportEfforts = () => assert.fail("invalid discovery");
  await assert.rejects(verifiedAgy.models(ctx), /設定 ID/);
  assert.deepEqual(
    calls().filter((c) => c !== "session/cancel"),
    [...start, "session/set_config_option model alpha"],
  );
});
