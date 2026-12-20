import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { Desktop } from "../host/desktop.ts";
import { command } from "../host/engine.ts";

test("MCP observation has no input, mode, remote endpoint or method override", () => {
  assert.deepEqual(command.parse({ type: "observeDesktop", source: "freefall" }), {
    type: "observeDesktop",
    source: "freefall",
  });
  for (const key of ["task", "mode", "method", "url", "dryRun"])
    assert.throws(() =>
      command.parse({
        type: "observeDesktop",
        source: "freefall",
        [key]: "drive",
      }),
    );
  assert.throws(() => new Desktop().observe("/bin/sh"));
});

test(
  "only the isolated observation is accepted, shared stop cancels it",
  {
    skip: process.platform === "win32",
  },
  async (t) => {
    const dir = mkdtempSync(join(tmpdir(), "th2-observe-"));
    const bin = join(dir, "freefall");
    const d = new Desktop();
    const overrides = {
      FREEFALL_LOG_SESSIONS: "1",
      FREEFALL_UPDATE_TEST_FEED: "sentinel",
      SENTRY_DSN: "sentinel",
      OTEL_EXPORTER_OTLP_ENDPOINT: "sentinel",
      OTEL_SDK_DISABLED: "false",
    };
    for (const [key, value] of Object.entries(overrides)) {
      const old = process.env[key];
      process.env[key] = value;
      t.after(() => {
        if (old === undefined) delete process.env[key];
        else process.env[key] = old;
      });
    }
    t.after(() => {
      d.stop();
      rmSync(dir, { recursive: true, force: true });
    });
    for (const mode of ["dry-run", "drive", "error", "stall", "bad-id", "bad-image"]) {
      writeFileSync(
        bin,
        `#!/usr/bin/env node
const mode=${JSON.stringify(mode)};
const env=process.env;
if(process.argv.slice(2).join()!=="mcp"||env.HOME!==process.cwd()||env.OPENAI_API_KEY||env.FREEFALL_PORT)process.exit(2);
if(env.FREEFALL_LOG_SESSIONS!=="0" || env.OTEL_SDK_DISABLED!=="true" || env.DO_NOT_TRACK!=="1" ||
   env.SENTRY_DSN || env.OTEL_EXPORTER_OTLP_ENDPOINT || env.FREEFALL_UPDATE_TEST_FEED)process.exit(4);
const lines=require('node:readline').createInterface({input:process.stdin});
lines.on('line',line=>{
const {method,id,params}=JSON.parse(line);
if(method==="notifications/initialized")return;
if(mode==="stall")return;
const result=id===1?{serverInfo:{name:"freefall"},protocolVersion:params.protocolVersion,capabilities:{tools:{}}}:
id===2?{tools:[{name:"freefall_observe"}]}:
{isError:mode==="error",content:[{type:"text",text:JSON.stringify({mode,label:"DO_NOT_STORE"})},{type:"image",mimeType:"image/jpeg",data:mode==="bad-image"?"bad":Buffer.from([255,216,...Array(32).fill(0),255,217]).toString("base64")}]};
if(id===3&&JSON.stringify(params)!==JSON.stringify({name:"freefall_observe",arguments:{}}))process.exit(3);
console.log(JSON.stringify({jsonrpc:"2.0",id:mode==="bad-id"?10:id,result}));
});`,
        { mode: 0o700 },
      );
      d.observe(bin);
      assert.throws(() => d.run(join(dir, "localdive"), "task", true), /実行中/);
      assert.throws(() => d.observe(bin), /実行中/);
      if (mode === "stall") d.stop();
      for (let i = 0; i < 200 && ["試行中", "停止中"].includes(d.status); i++) await delay(20);
      assert.equal(
        d.status,
        mode === "stall" ? "停止済み" : mode === "dry-run" ? "試行終了" : "画面取得失敗",
      );
      assert.equal(d.report.digest.length, mode === "dry-run" ? 64 : 0);
      assert.deepEqual(d.actions, mode === "dry-run" ? ["画面取得"] : []);
      assert.ok(!JSON.stringify(d.report).includes("DO_NOT_STORE"));
    }
  },
);
