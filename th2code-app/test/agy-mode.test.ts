import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import {
  verifiedAgy,
  isAntigravitySignInRequiredError,
  AgySignInRequiredError,
} from "../adapters/agy.ts";
import type { Context, Job } from "../contract.ts";

const peer = String.raw`
const fs = require("node:fs");
const scenario = process.env.SCENARIO;
const model = {id:"model",category:"model",type:"select",currentValue:"local",options:[{value:"local"}]};
const mode = {id:"mode",category:"mode",type:"select",currentValue:"default"};
const configOptions = [model,mode];
const sessionId = "local";
const send = obj => process.stdout.write(JSON.stringify({jsonrpc:"2.0",...obj})+"\n");
const update = obj => ({method:"session/update",params:{sessionId,update:obj}});
const chunk = text => update({sessionUpdate:"agent_message_chunk",content:{type:"text",text}});
require("node:readline").createInterface({input:process.stdin}).on("line", line => {
 const {id,method,params}=JSON.parse(line);
 fs.appendFileSync("calls",method+" "+(params.configId||"")+"\n");
 if(method==="initialize") return send({id,result:{protocolVersion:1}});
 if(method==="session/new"){
  if(scenario.startsWith("auth")) return send({id,error:{code:scenario==="auth"?-32000:-32603,message:(scenario==="authBrowser"?"No browser is available here":"unexpected")+" private-marker",data:"private-marker"}});
  return send({id,result:{sessionId,...(scenario==="missing"?{configOptions:[model]}:{modes:{currentModeId:scenario==="unsafe"?"auto":"default"},configOptions})}});
 }
 if(method==="session/set_config_option"){
  if(scenario==="ordered")send(chunk("before"));
  if(scenario==="changed")mode.currentValue="accept-edits";
  send({id,result:{configOptions:scenario==="lost"?[model]:configOptions}});
  return;
 }
 if(method==="session/prompt"){
  if(scenario==="ordered"){
   const toolCallId="53b47ec9-8aa0-43b7-a86d-a029abdbb77e:child";
   const tools=["tool_call","tool_call_update","tool_call_content_chunk"].map(sessionUpdate =>
    update({sessionUpdate,toolCallId,content:{type:"text",text:"tool"}}));
   const unscoped=chunk("unscoped");
   delete unscoped.params.sessionId;
   const batch=[chunk("A"),...tools,unscoped,chunk("B"),{id,result:{stopReason:"end_turn"}},chunk("after")];
   return process.stdout.write(batch.map(msg=>JSON.stringify({jsonrpc:"2.0",...msg})+"\n").join(""));
  }
  if(scenario==="incomplete")return send({id,result:{}});
  if(scenario==="notify")send(update({sessionUpdate:"current_mode_update",currentModeId:"yolo"}));
  if(scenario==="config")send(update({sessionUpdate:"config_option_update",configOptions:[model,{...mode,currentValue:"auto"}]}));
  send(update({sessionUpdate:"agent_message_chunk",content:{type:"text",text:"ok"}}));
  send({id,result:{stopReason:"end_turn"}});
 }
});
`;
const job: Job = {
  sessionId: "s",
  agentId: "a",
  parentAgentId: null,
  runId: "r",
  attempt: 1,
  target: { provider: "antigravity", connectionId: "agy", modelId: "local" },
  role: "implement",
  task: "sample",
  baseRevision: "base",
  workspaceId: "ws",
  scopeId: "scope",
  contextManifestId: "manifest",
  budgetId: "budget",
};
for (const scenario of [
  "normal",
  "ordered",
  "incomplete",
  "missing",
  "unsafe",
  "changed",
  "lost",
  "notify",
  "config",
  "auth",
  "authBrowser",
  "authInternal",
]) {
  test("verifiedAgy " + scenario, async (t) => {
    const dir = mkdtempSync(join(tmpdir(), "agy-default-"));
    t.after(() => rmSync(dir, { recursive: true, force: true }));
    const win = process.platform === "win32";
    const file = join(dir, win ? "acp" : "agy");
    writeFileSync(file, win ? peer : "#!" + process.execPath + "\n" + peer, {
      mode: 0o700,
    });
    const emitted: string[] = [];
    const ctx: Context = {
      cwd: dir,
      env: {
        PATH: process.env.PATH,
        SystemRoot: process.env.SystemRoot,
        SCENARIO: scenario,
        TH2CODE_AGY_BIN: win ? process.execPath : file,
      },
      signal: AbortSignal.timeout(8000),
      emit: (text) => emitted.push(text),
      ask: async () => {
        throw Error("ask");
      },
      tool: async () => {
        throw Error("tool");
      },
    };
    if (scenario === "normal") assert.equal(await verifiedAgy.run(job, ctx), "ok");
    else if (scenario === "ordered") assert.equal(await verifiedAgy.run(job, ctx), "AB");
    else if (scenario === "incomplete")
      await assert.rejects(verifiedAgy.run(job, ctx), /stopReason/);
    else if (scenario.startsWith("auth"))
      await assert.rejects(verifiedAgy.models(ctx), (err) => {
        assert.ok(err instanceof Error);
        assert.equal(err instanceof AgySignInRequiredError, scenario !== "authInternal");
        assert.equal(isAntigravitySignInRequiredError(err), scenario !== "authInternal");
        assert.doesNotMatch(err.message, /private-marker/);
        return true;
      });
    else await assert.rejects(verifiedAgy.run(job, ctx), /標準権限/);
    const log = readFileSync(join(dir, "calls"), "utf8");
    assert.doesNotMatch(log, /set_mode|set_config_option mode\b/);
    assert.equal(
      log.includes("session/prompt"),
      ["normal", "ordered", "incomplete", "notify", "config"].includes(scenario),
    );
    assert.deepEqual(
      emitted,
      scenario === "ordered" ? ["A", "B"] : scenario === "normal" ? ["ok"] : [],
    );
  });
}
test("sign-in requires the exact ACP code and prefix", () => {
  for (const error of [
    { code: "-32000" },
    { code: -32603, message: "x No browser is available here" },
    { code: -32602, message: "No browser is available here" },
    null,
  ])
    assert.equal(isAntigravitySignInRequiredError(error), false);
});
