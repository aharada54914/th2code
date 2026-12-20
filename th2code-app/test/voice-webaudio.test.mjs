// Opt-in after npm run build. Uses synthetic Japanese speech and a local model.
import assert from "node:assert/strict";
import { test } from "node:test";
import { cpSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { _electron as electron } from "playwright";

test("Web Audio stream through real recording and local recognition only updates the draft", async (t) => {
  const { TH2_WHISPER_CLI, TH2_WHISPER_MODEL, TH2_VOICE_SAMPLE } = process.env;
  assert.ok(TH2_WHISPER_CLI && TH2_WHISPER_MODEL && TH2_VOICE_SAMPLE);
  const home = mkdtempSync(join(tmpdir(), "voice-webaudio-"));
  t.after(() => rmSync(home, { recursive: true, force: true, maxRetries: 3 }));
  cpSync("dist", join(home, "dist"), { recursive: true });
  const app = await electron.launch({
    args: [
      "--use-fake-device-for-media-stream",
      "--user-data-dir=" + join(home, "profile"),
      join(home, "dist/main.cjs"),
    ],
    chromiumSandbox: true,
    env: {
      HOME: home,
      PATH: process.env.PATH,
      TH2_WHISPER_CLI,
      TH2_WHISPER_MODEL,
    },
  });
  try {
    const page = await app.firstWindow();
    page.setDefaultTimeout(20000);
    const group = page.getByRole("group", { name: "依頼内容の音声入力" });
    const task = page.getByPlaceholder(/例: label.js/);
    const state = () =>
      page.evaluate(async () => (await window.th2.send({ type: "state" })).sessions.length);
    await task.fill("テスト");
    assert.equal(await state(), 0);
    const run = async (silent) => {
      await page.evaluate(
        async ({ b64, silent }) => {
          const ctx = new AudioContext();
          const samples = await ctx.decodeAudioData(
            Uint8Array.from(atob(b64), (c) => c.charCodeAt(0)).buffer,
          );
          const source = ctx.createBufferSource();
          source.buffer = silent ? ctx.createBuffer(1, ctx.sampleRate, ctx.sampleRate) : samples;
          const dest = ctx.createMediaStreamDestination();
          source.connect(dest);
          window.exercise = { calls: 0, ended: false, stream: dest.stream };
          source.onended = () => {
            window.exercise.ended = true;
          };
          navigator.mediaDevices.getUserMedia = async (constraints) => {
            if (!constraints.audio || constraints.video || window.exercise.calls++)
              throw Error("Unexpected media request");
            await ctx.resume();
            source.start(ctx.currentTime + 0.35);
            return dest.stream;
          };
        },
        { b64: readFileSync(TH2_VOICE_SAMPLE).toString("base64"), silent },
      );
      const start = group.getByRole("button", { name: "録音開始" });
      await start.click();
      const stop = group.getByRole("button", { name: "録音停止" });
      await stop.waitFor();
      await page.waitForFunction(() => window.exercise.ended);
      await page.waitForTimeout(250);
      await stop.click();
      await start.waitFor();
      assert.match(
        await group.getByRole("status").innerText(),
        silent ? /無音のため文字起こしを行いませんでした/ : /下書きに追記/,
      );
      assert.equal(await state(), 0);
      assert.deepEqual(
        await page.evaluate(() => [
          window.exercise.calls,
          ...window.exercise.stream.getTracks().map((t) => t.readyState),
        ]),
        [1, "ended"],
      );
    };
    await run(true);
    assert.equal(await task.inputValue(), "テスト");
    t.diagnostic("Silence rejected. Draft unchanged, no sessions, track ended.");
    await run(false);
    const draft = await task.inputValue();
    assert.equal(draft.replace(/[。、「」！？\s]/g, ""), "テストこんにちは今日はいい天気です");
    t.diagnostic(JSON.stringify({ draft, sessions: 0, track: "ended" }));
  } finally {
    await app.close();
  }
});
