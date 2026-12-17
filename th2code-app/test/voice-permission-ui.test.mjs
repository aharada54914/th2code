import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { runInNewContext } from "node:vm";
import { build } from "esbuild";

// Expose private renderer helpers only in the in-memory test bundle.
async function renderer(name, helper, globals = {}) {
  const source = readFileSync("renderer/" + name + ".tsx", "utf8");
  const { outputFiles } = await build({
    stdin: {
      contents: source.split("document.documentElement.lang =")[0] + "\nexport { " + helper + " };",
      loader: "tsx", resolveDir: process.cwd() + "/renderer",
    },
    bundle: true, write: false, format: "iife", globalName: "ui",
    loader: { ".css": "empty" },
    define: { "process.env.NODE_ENV": '"production"' },
  });
  return runInNewContext(outputFiles[0].text + "\nui." + helper, globals);
}

test("許可待ちを取り消し、再録音中に届いた古い許可は破棄する", async () => {
  const prompts = [Promise.withResolvers(), Promise.withResolvers()];
  let requests = 0;
  const timers = new Set();
  const processor = { connect() {} };
  const record = await renderer("voice", "record", {
    window: {
      th2: { startVoice: async () => {} },
      setTimeout(fn, ms) { assert.equal(ms, 60000); timers.add(fn); return fn; },
      clearTimeout(fn) { timers.delete(fn); },
    },
    navigator: { mediaDevices: { getUserMedia() {
      const prompt = Promise.withResolvers();
      prompts[requests++].resolve(prompt);
      return prompt.promise;
    } } },
    AudioContext: class {
      sampleRate = 16000;
      createMediaStreamSource() { return { connect() {} }; }
      createScriptProcessor() { return processor; }
      async resume() {}
      async close() {}
    },
  });
  function stream() {
    const track = { stopped: false, stop() { this.stopped = true; } };
    return { track, getTracks: () => [track], getAudioTracks: () => [track] };
  }
  const old = new AbortController();
  const stale = record(old.signal, () => assert.fail("取消済み"));
  const first = await prompts[0].promise;
  old.abort();
  const ready = Promise.withResolvers();
  const recording = record(new AbortController().signal, ready.resolve);
  const second = await prompts[1].promise;
  assert.equal(requests, 2);
  assert.equal(timers.size, 0);
  const current = stream();
  second.resolve(current);
  const stop = await ready.promise;
  assert.equal(timers.size, 1);
  const late = stream();
  first.resolve(late);
  await assert.rejects(stale, { name: "AbortError" });
  assert.equal(late.track.stopped, true);
  assert.equal(current.track.stopped, false);
  assert.equal(timers.size, 1);
  processor.onaudioprocess({ inputBuffer: { getChannelData: () => new Float32Array(2048).fill(0.25) } });
  stop();
  assert.ok((await recording).length > 44);
  assert.equal(current.track.stopped, true);
  assert.equal(timers.size, 0);
});

test("プロジェクト名と承認対象の省略で複合絵文字や濁点を分断しない", async () => {
  const truncate = await renderer("main", "truncate");
  for (const max of [24, 36]) {
    const prefix = "a".repeat(max - 1);
    for (const glyph of ["👩‍💻", "🇯🇵", "👍🏽", "か\u3099"]) {
      assert.equal(truncate(prefix + glyph + "b", max), prefix + "…");
    }
    assert.equal(truncate(prefix + "😀", max), prefix + "😀");
    assert.equal(truncate(prefix + "😀b", max), prefix + "😀…");
  }
});

test("主ボタンとオンのスイッチは明暗両テーマで背景と区別できる内枠を持つ", () => {
  const css = readFileSync("renderer/style.css", "utf8");
  const rules = css.split("}");
  for (const selector of ['[data-slot="button"].btn-primary', '[data-slot="switch"][data-checked]']) {
    assert.ok(rules.some(rule => rule.includes(selector + ":focus-visible") &&
      rule.includes("box-shadow: inset 0 0 0 2px var(--primary-text)")));
  }
  function luminance(hex) {
    const rgb = hex.match(/../g).map(pair => parseInt(pair, 16) / 255)
      .map(v => v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4);
    return 0.2126 * rgb[0] + 0.7152 * rgb[1] + 0.0722 * rgb[2];
  }
  const themes = rules.filter(rule => rule.includes(":root"));
  assert.ok(themes.length >= 2);
  for (const theme of themes) {
    const fill = luminance(theme.match(/--primary:\s*#([\da-f]{6})/i)[1]);
    const ring = luminance(theme.match(/--primary-text:\s*#([\da-f]{6})/i)[1]);
    assert.ok((Math.max(fill, ring) + 0.05) / (Math.min(fill, ring) + 0.05) >= 3);
  }
});
