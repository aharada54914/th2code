// node --test test/voice-ui.mjs (set TH2_TEST_CHROMIUM to use a local Chromium)
import assert from "node:assert/strict";
import test from "node:test";
import { build } from "esbuild";
import { chromium } from "playwright";

test("音声入力は録音時のみマイクを使い、指定された下書きだけに追記する", async (t) => {
  const { outputFiles } = await build({
    entryPoints: ["renderer/main.tsx"],
    bundle: true,
    write: false,
    outfile: "ui.js",
    define: { "process.env.NODE_ENV": '"production"' },
  });
  const browser = await chromium.launch({
    executablePath: process.env.TH2_TEST_CHROMIUM,
    args: ["--use-fake-device-for-media-stream", "--use-fake-ui-for-media-stream"],
  });
  t.after(() => browser.close());
  const page = await browser.newPage();
  page.setDefaultTimeout(5000);
  const errors = [];
  page.on("pageerror", (e) => errors.push(e.message));
  await page.route("**/*", (route) =>
    route.fulfill({ contentType: "text/html", body: '<div id="root"></div>' }),
  );
  await page.goto("https://voice.invalid/");
  await page.evaluate(() => {
    window.commands = [];
    window.tracks = [];
    window.waves = [];
    window.cancels = 0;
    window.starts = 0;
    const open = navigator.mediaDevices.getUserMedia.bind(navigator.mediaDevices);
    navigator.mediaDevices.getUserMedia = async (options) => {
      const stream = await open(options);
      window.tracks.push(...stream.getTracks());
      if (window.delay) await new Promise((resolve) => (window.release = resolve));
      return stream;
    };
    window.th2 = {
      send: async (cmd) => {
        if (cmd.type !== "state") window.commands.push(cmd.type);
        return {
          desktopOptIn: { freefall: false, localdive: false },
          models: {},
          sessions: [],
          events: [],
          asks: [],
          retries: [],
          project: "fixture",
        };
      },
      startVoice: async () => {
        window.starts++;
      },
      cancelVoice: async () => {
        window.cancels++;
      },
      transcribe: async (wav) => {
        if (window.tracks.some((track) => track.readyState !== "ended")) throw Error("mic active");
        window.waves.push(wav);
        return new Promise((resolve) => (window.finish = resolve));
      },
    };
  });
  await page.addScriptTag({ content: outputFiles.find((file) => file.path.endsWith(".js")).text });
  const group = (name) => page.getByRole("group", { name: name + "の音声入力" });
  const task = group("依頼内容");
  const pc = group("操作内容");
  const draft = page.getByPlaceholder(/label\.js/);
  const button = (scope, name) => scope.getByRole("button", { name, exact: true });
  await page.locator("summary").filter({ hasText: "PC操作" }).click();
  assert.equal(await page.evaluate(() => window.tracks.length), 0);
  await button(task, "録音開始").click();
  await button(task, "録音停止").waitFor();
  assert.equal(await button(pc, "録音開始").isDisabled(), true);
  await page.waitForTimeout(500);
  await button(task, "録音停止").click();
  await page.waitForFunction(() => window.waves.length === 1);
  const wav = Buffer.from(await page.evaluate(() => Array.from(window.waves[0])));
  assert.equal(wav.toString("ascii", 0, 4), "RIFF");
  assert.equal(wav.toString("ascii", 8, 16), "WAVEfmt ");
  assert.equal(wav.readUInt32LE(24), 16000);
  assert.equal(wav.readUInt16LE(20), 1);
  assert.equal(wav.readUInt16LE(22), 1);
  assert.equal(wav.readUInt16LE(34), 16);
  assert.equal(wav.readUInt32LE(40), wav.length - 44);
  assert.ok(wav.length > 44 && wav.length <= 1920044);
  await draft.fill("編集中");
  await draft.press("Control+Enter");
  assert.equal(await button(page, "この担当で実行開始").isDisabled(), true);
  assert.equal(await button(page, "選択して実際に操作").isDisabled(), true);
  await page.evaluate(() => window.finish("確認"));
  await task.getByText(/追記しました/).waitFor();
  assert.equal(await draft.inputValue(), "編集中\n確認");
  const file = pc.locator("input[type=file]");
  const load = (buffer) => file.setInputFiles({ name: "test.wav", mimeType: "audio/wav", buffer });
  await load(Buffer.alloc(1920046));
  await pc.getByText(/60秒以内/).waitFor();
  await load(wav);
  await page.waitForFunction(() => window.waves.length === 2);
  await page.evaluate(() => window.finish("画面\n確認"));
  const goal = page.getByLabel("操作内容", { exact: true });
  await pc.getByText(/追記しました/).waitFor();
  assert.equal(await goal.inputValue(), "画面 確認");
  assert.equal(await page.evaluate(() => window.starts), 1);
  await load(wav);
  await page.waitForFunction(() => window.waves.length === 3);
  await button(pc, "取消").click();
  await page.evaluate(() => window.finish("取消分"));
  await button(pc, "録音開始").click();
  await button(pc, "録音停止").waitFor();
  await page.keyboard.press("Escape");
  await page.waitForFunction(() => window.tracks[1].readyState === "ended");
  await page.evaluate(() => (window.delay = true));
  await button(task, "録音開始").click();
  await page.waitForFunction(() => !!window.release);
  await button(task, "取消").click();
  await page.evaluate(() => window.release());
  await page.waitForFunction(() => window.tracks[2].readyState === "ended");
  assert.equal(await goal.inputValue(), "画面 確認");
  assert.equal(await draft.inputValue(), "編集中\n確認");
  assert.deepEqual(
    await page.evaluate(() => [window.waves.length, window.cancels, window.commands]),
    [3, 3, []],
  );
  assert.deepEqual(errors, []);
});
