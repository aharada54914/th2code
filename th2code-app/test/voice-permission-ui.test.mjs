import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { createRequire } from "node:module";
import { runInNewContext } from "node:vm";
import { build } from "esbuild";

// Expose private renderer helpers only in the in-memory test bundle.
async function renderer(name, helper, globals = {}) {
  const source = readFileSync("renderer/" + name + ".tsx", "utf8");
  // The main module initializes the theme and listens to window events at import time.
  const helpers = name === "main" ? source.slice(source.indexOf("const graphemes =")) : source;
  const { outputFiles } = await build({
    stdin: {
      contents:
        helpers.split("document.documentElement.lang =")[0] + "\nexport { " + helper + " };",
      loader: "tsx",
      resolveDir: process.cwd() + "/renderer",
    },
    bundle: true,
    write: false,
    format: "iife",
    globalName: "ui",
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
      setTimeout(fn, ms) {
        assert.equal(ms, 60000);
        timers.add(fn);
        return fn;
      },
      clearTimeout(fn) {
        timers.delete(fn);
      },
    },
    navigator: {
      mediaDevices: {
        getUserMedia() {
          const prompt = Promise.withResolvers();
          prompts[requests++].resolve(prompt);
          return prompt.promise;
        },
      },
    },
    AudioContext: class {
      sampleRate = 16000;
      createMediaStreamSource() {
        return { connect() {} };
      }
      createScriptProcessor() {
        return processor;
      }
      state = "running";
      async resume() {}
      async close() {}
    },
  });
  function stream() {
    const track = {
      stopped: false,
      stop() {
        this.stopped = true;
      },
    };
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
  processor.onaudioprocess({
    inputBuffer: { getChannelData: () => new Float32Array(2048).fill(0.25) },
  });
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
  for (const selector of [
    '[data-slot="button"].bg-primary',
    '[data-slot="switch"][data-checked]',
  ]) {
    assert.ok(
      rules.some(
        (rule) =>
          rule.includes(selector + ":focus-visible") &&
          rule.includes("box-shadow: inset 0 0 0 2px var(--primary-foreground)"),
      ),
    );
  }
  // Use the Web client's existing OKLCH parser for both built-in appearances.
  const web = createRequire(new URL("../../apps/web/package.json", import.meta.url));
  const { wcagContrast } = web("culori");
  const theme = readFileSync("renderer/theme.css", "utf8");
  assert.match(theme, /--primary-foreground:\s*var\(--color-white\)/);
  const fills = [...theme.matchAll(/--primary:\s*(oklch\([^)]+\))/g)];
  assert.equal(fills.length, 2);
  for (const [, fill] of fills) assert.ok(wcagContrast(fill, "white") >= 3);
});
