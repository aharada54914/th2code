// Opt-in Electron exercise with a synthetic input file and an installed offline model.
import assert from "node:assert/strict";
import { test } from "node:test";
import { readdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { tmpdir } from "node:os";
import { build } from "esbuild";
import { _electron as electron } from "playwright";

test("only an explicit audio request can open the virtual microphone", async (t) => {
  const home = mkdtempSync(join(tmpdir(), "th2-voice-"));
  t.after(() => rmSync(home, { recursive: true, force: true, maxRetries: 3 }));
  const { TH2_WHISPER_CLI, TH2_WHISPER_MODEL, TH2_VOICE_SAMPLE } = process.env;
  assert.ok(TH2_WHISPER_CLI && TH2_WHISPER_MODEL && TH2_VOICE_SAMPLE);
  const outputs = () =>
    readdirSync(dirname(TH2_WHISPER_CLI)).filter(
      (name) => name.startsWith("transcript") || name.startsWith("-."),
    );
  assert.deepEqual(outputs(), []);
  for (const name of ["main", "preload"]) {
    await build({
      entryPoints: ["host/" + name + ".ts"],
      platform: "node",
      external: ["electron"],
      format: "cjs",
      bundle: true,
      define: { TEST_PROJECT: '""', "import.meta.dirname": "__dirname" },
      outfile: join(home, name + ".cjs"),
    });
  }
  writeFileSync(join(home, "index.html"), '<button>record</button><script src="ui.js"></script>');
  writeFileSync(
    join(home, "ui.js"),
    `
 const media=async constraints=>{
  try{
   const stream=await navigator.mediaDevices.getUserMedia(constraints);
   const kinds=stream.getTracks().map(t=>t.kind);
   stream.getTracks().forEach(t=>t.stop());
   return kinds.join(",");
  }catch(e){return e.name}
 };
 window.before=Promise.all([
  window.th2.startVoice().then(()=>true,()=>false),
  window.th2.send("startVoice").then(()=>true,()=>false),
  media({audio:true})
 ]);
 document.querySelector("button").onclick=async()=>{
  try{
   await window.th2.startVoice();
   window.result=[await media({video:true}),await media({video:true,audio:true}),await media({audio:true}),await media({audio:true})];
  }catch(e){window.result=String(e)}
 };
 `,
  );
  const launch = () =>
    electron.launch({
      args: [
        "--use-fake-device-for-media-stream",
        "--use-file-for-fake-audio-capture=" + resolve(TH2_VOICE_SAMPLE),
        "--user-data-dir=" + join(home, "profile"),
        join(home, "main.cjs"),
      ],
      chromiumSandbox: true,
      env: {
        HOME: home,
        PATH: process.env.PATH,
        TH2_WHISPER_MODEL,
        TH2_WHISPER_CLI,
      },
    });
  const app = await launch();
  try {
    const page = await app.firstWindow();
    assert.deepEqual(await page.evaluate(() => window.before), [false, false, "NotAllowedError"]);
    await page.getByRole("button").click();
    await page.waitForFunction(() => window.result, undefined, {
      timeout: 10000,
    });
    assert.deepEqual(await page.evaluate(() => window.result), [
      "NotAllowedError",
      "NotAllowedError",
      "audio",
      "NotAllowedError",
    ]);
  } finally {
    await app.close();
  }

  await build({
    entryPoints: ["renderer/main.tsx"],
    bundle: true,
    define: { "process.env.NODE_ENV": '"production"' },
    outfile: join(home, "ui.js"),
  });
  writeFileSync(
    join(home, "index.html"),
    `<!DOCTYPE html><html lang="ja"><head><meta charset="UTF-8"><meta http-equiv="Content-Security-Policy" content="default-src 'none'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src data:; connect-src 'none'; base-uri 'none'; form-action 'none'; frame-src 'none'"><link rel="stylesheet" href="./ui.css"></head><body><div id="root"></div><script src="./ui.js"></script></body></html>`,
  );
  const ui = await launch();
  try {
    const page = await ui.firstWindow();
    page.setDefaultTimeout(20000);
    const group = page.getByRole("group", { name: "依頼内容の音声入力" });
    const start = group.getByRole("button", { name: "録音開始" });
    const stop = group.getByRole("button", { name: "録音停止" });
    await start.click();
    await stop.waitFor();
    await page.waitForTimeout(3000);
    await stop.click();
    await start.waitFor();
    assert.match(await group.getByRole("status").innerText(), /下書きに追記/);
    const text = await page.getByPlaceholder(/例: label.js/).inputValue();
    assert.match(text, /こんにちは|天気/);
    assert.equal(
      await page.evaluate(async () => (await window.th2.send({ type: "state" })).sessions.length),
      0,
    );
    assert.deepEqual(outputs(), []);
    t.diagnostic("No transcript file. Japanese synthetic speech recognized. No session created.");
  } finally {
    await ui.close();
  }
});
