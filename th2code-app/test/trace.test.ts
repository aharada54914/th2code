import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawnSync } from "node:child_process";
import { Store } from "../host/store.ts";

// Model one native confirmation on a child. No delivery after parent loss.
type Step = "ask" | "answer" | "expire" | "drop" | "complete" | "kill" | "open";
function reference(trace: Step[]) {
  let child = "running",
    permit = "none",
    session = "waiting_children",
    queued = 0;
  for (const op of trace) {
    if (op === "open") {
      if (session === "waiting_children") session = "interrupted";
      if (child === "running") child = "interrupted";
      if (permit === "pending") permit = "expired";
    }
    if (child !== "running") continue;
    if (op === "ask") permit = "pending";
    if (op === "answer" && permit === "pending") permit = "answered";
    if (op === "expire" && permit === "pending") permit = "expired";
    if (op === "complete" || op === "drop") {
      child = op === "complete" && permit === "answered" ? "succeeded" : "failed";
      if (permit === "pending") permit = "expired";
      queued = 1;
    }
  }
  return { child, permit, session, queued };
}
const scenarios: Step[][] = [
  ["ask", "kill"],
  ["ask", "answer", "kill"],
  ["ask", "expire", "kill"],
  ["ask", "drop", "kill"],
  ["ask", "expire", "complete", "kill"],
  ["ask", "answer", "complete", "kill"],
];
for (const trace of scenarios)
  test("A16 native approval trace " + trace.join(" "), () => {
    const dir = mkdtempSync(join(tmpdir(), "th2-trace-"));
    const file = join(dir, "db");
    try {
      const worker = spawnSync(
        process.execPath,
        [
          "--input-type=module",
          "-e",
          `
 import {writeSync} from 'node:fs';
 import {Engine} from './host/engine.ts';
 import {Store} from './host/store.ts';
 const store=new Store(process.argv[1]);
 const trace=JSON.parse(process.argv[2]);
 const checkpoint=()=>new Promise(()=>process.stdout.write("checkpoint",()=>process.kill(process.pid,"SIGKILL")));
 const finish=store.finish.bind(store);
 store.finish=(run,state,msg)=>{
 finish(run,state,msg);
 if(store.db.prepare("select agent from runs where id=?").get(run).agent===1){
 // Halt synchronously at the transaction boundary, before the parent can deliver.
 writeSync(1,"checkpoint");
 process.kill(process.pid,"SIGKILL");
 }
 };
 const engine=new Engine(store,{codex:{async run(job,c){
 if(job.role==="lead")return '{"jobs":[1]}';
 const ask=c.ask("native","allow?",["yes"]).catch(()=>null);
 const key=[...engine.pending.keys()][0];
 for(const op of trace){
 if(op==="answer"||op==="expire"){
 const original=Date.now;
 if(op==="expire")Date.now=()=>original()+61000;
 try{engine.reply(key,"yes")}finally{Date.now=original}
 await ask;
 try{engine.reply(key,"yes");throw Error("duplicate accepted")}catch(e){if(!String(e).includes("無効"))throw e}
 }
 if(op==="kill")return checkpoint();
 if(op==="drop")throw Error("connection lost");
 if(op==="complete")return "ok";
 }
 }}});
 await engine.execute("","trace",["lead","custom"].map(role=>({role,seconds:10,paths:[],target:{provider:"codex",connectionId:"codex",modelId:"test"}})));
 `,
          file,
          JSON.stringify(trace),
        ],
        {
          encoding: "utf8",
          timeout: 8000,
          env: { SystemRoot: process.env.SystemRoot, PATH: process.env.PATH },
        },
      );
      assert.equal(worker.error, undefined);
      assert.notEqual(worker.status, 0);
      assert.equal(worker.stdout, "checkpoint", worker.stderr);
      for (let n = 0; n < 2; n++) {
        const store = new Store(file);
        try {
          const session = store.sessions()[0];
          const row = (sql: string) => store.db.prepare(sql).get()!;
          assert.deepEqual(
            {
              child: row("select status from runs where agent=1").status,
              permit: row("select state from approvals").state,
              session: session.status,
              queued: row("select count(*) n from outbox where delivered=0").n,
            },
            reference([...trace, "open"]),
          );
          const original = store.events();
          const run = String(row("select id from runs where agent=1").id);
          store.finish(run, "succeeded", "stale");
          store.finish(run, "failed", "duplicate");
          assert.deepEqual(store.events(), original);
          assert.deepEqual(store.deliver(session.id), []);
          assert.equal(row("select count(*) n from runs").n, 2);
          assert.equal(row("pragma integrity_check").integrity_check, "ok");
        } finally {
          store.db.close();
        }
      }
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
