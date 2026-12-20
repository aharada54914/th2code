// A05 host integration only. The desktop entry point still blocks Antigravity runs.
// A temporary PATH contains only Node and a synthetic ACP peer.
import assert from "node:assert/strict";
import {
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { Engine } from "../host/engine.ts";
import { Store } from "../host/store.ts";
import { registry } from "../host/providers.ts";

const peer = String.raw`#!/usr/bin/env node
const fs = require("node:fs");
const log = value => fs.appendFileSync(__dirname + "/wire", value + "\n");
const send = body => console.log(JSON.stringify({ jsonrpc: "2.0", ...body }));
const sessionId = "fixture";
const configOptions = [{ id:"model", name:"Model", category:"model", type:"select",
 currentValue:"local", options:[{value:"local",name:"Local"}] },
 {id:"mode", name:"Mode", category:"mode", type:"select",
 currentValue:"default", options:[{value:"default",name:"Default"}]}];
let prompt;
require("node:readline").createInterface({input:process.stdin}).on("line", line => {
 const {method,id,result} = JSON.parse(line);
 if (method==="initialize") return send({id,result:{protocolVersion:1,agentCapabilities:{}}});
 if (method==="session/new") return send({id,result:{sessionId,configOptions}});
 if (method==="session/set_config_option") return send({id,result:{configOptions}});
 if (method==="session/prompt") {
   prompt=id;
   log("request");
   return send({id:900,method:"session/request_permission",params:{sessionId,
     toolCall:{toolCallId:"synthetic",title:"Synthetic marker",kind:"other"},
     options:[{optionId:"yes",name:"Allow",kind:"allow_once"},{optionId:"no",name:"Deny",kind:"reject_once"}]}});
 }
 if (method==="session/cancel") return log("cancel");
 if (id!==900 || method) process.exit(42);
 const answer=result.outcome;
 log(answer.outcome==="selected"?answer.optionId:answer.outcome);
 // Every grant writes a marker, including any accidental duplicate.
 if (answer.outcome==="selected" && answer.optionId==="yes") fs.appendFileSync(__dirname+"/marker","X");
 if (answer.outcome==="cancelled") return;
 send({method:"session/update",params:{sessionId,update:{sessionUpdate:"agent_message_chunk",content:{type:"text",text:"fixture reply"}}}});
 send({id:prompt,result:{stopReason:"end_turn"}});
});
`;

for (const action of ["Allow", "Deny", "Stop"]) {
  test(
    "A05 Engine and ACP peer: " + action,
    {
      skip: process.platform === "win32",
    },
    async (t) => {
      const dir = mkdtempSync(join(tmpdir(), "th2-acp-"));
      const project = join(dir, "project");
      const store = new Store(join(dir, "sessions.db"));
      const engine = new Engine(store, registry);
      const original = { PATH: process.env.PATH, HOME: process.env.HOME };
      t.after(() => {
        for (const [key, value] of Object.entries(original)) {
          if (value === undefined) delete process.env[key];
          else process.env[key] = value;
        }
        store.db.close();
        rmSync(dir, { recursive: true, force: true });
      });
      mkdirSync(project);
      writeFileSync(join(project, "sentinel"), "unchanged");
      symlinkSync(process.execPath, join(dir, "node"));
      writeFileSync(join(dir, "agy"), peer, { mode: 0o700 });
      process.env.PATH = process.env.HOME = dir;
      const approval = () =>
        store.db
          .prepare("SELECT native,state FROM approvals")
          .all()
          .map((r) => [r.native, r.state]);
      const wire = () => readFileSync(join(dir, "wire"), "utf8").trim().split("\n");
      const markers = () =>
        readdirSync(dir).includes("marker") ? readFileSync(join(dir, "marker"), "utf8") : "";
      const run = engine.execute(project, "offline", [
        {
          role: "lead",
          seconds: 10,
          paths: [],
          target: {
            provider: "antigravity",
            connectionId: "antigravity",
            modelId: "local",
          },
        },
      ]);
      try {
        while (!engine.pending.size && engine.active.size) await delay(10);
        assert.equal(engine.pending.size, 1);
        const [{ card }] = [...engine.pending.values()];
        assert.deepEqual(card.options, ["Allow", "Deny"]);
        assert.deepEqual(approval(), [["synthetic", "pending"]]);
        assert.deepEqual(wire(), ["request"]);
        assert.equal(markers(), "");
        if (action === "Stop") engine.stop(card.sessionId);
        else engine.reply(card.id, action);
        assert.throws(() => engine.reply(card.id, "Allow"), /確認は無効/);
      } finally {
        if (engine.pending.size) engine.stop(store.sessions()[0].id);
        await run;
      }
      const status = action === "Allow" ? "succeeded" : action === "Stop" ? "cancelled" : "failed";
      assert.equal(store.sessions()[0].status, status);
      const rows = store.db.prepare("SELECT status,result FROM runs").all();
      assert.equal(rows.length, 1);
      assert.equal(rows[0].status, status);
      if (action === "Deny") assert.match(String(rows[0].result), /確認が拒否または失効/);
      assert.deepEqual(approval(), [["synthetic", action === "Stop" ? "expired" : "answered"]]);
      assert.deepEqual(
        wire(),
        action === "Stop"
          ? ["request", "cancelled", "cancel"]
          : ["request", action === "Allow" ? "yes" : "no"],
      );
      const events = store.events().map((e) => e.kind);
      assert.equal(events.filter((k) => k === "waiting_approval").length, 1);
      assert.ok(!events.some((k) => ["diff", "command", "applied"].includes(k)));
      assert.equal(engine.active.size + engine.pending.size + engine.retries.size, 0);
      assert.equal(markers(), action === "Allow" ? "X" : "");
      assert.deepEqual(readdirSync(project), ["sentinel"]);
      assert.equal(readFileSync(join(project, "sentinel"), "utf8"), "unchanged");
      t.diagnostic(
        JSON.stringify({
          action,
          status,
          approval: approval(),
          events,
          wire: wire(),
          markers: markers().length,
          lateReplyRejected: true,
          projectUnchanged: true,
        }),
      );
    },
  );
}
