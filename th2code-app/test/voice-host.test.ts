import assert from "node:assert/strict";
import { test, type TestContext } from "node:test";
import {
  copyFileSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { transcribe, Voice } from "../host/voice.ts";

function wav(size = 2) {
  const b = Buffer.alloc(44 + size);
  b.write(
    "524946460000000057415645666d74201000000001000100803e0000007d0000020010006461746100000000",
    "hex",
  );
  b.writeUInt32LE(size + 36, 4);
  b.writeUInt32LE(size, 40);
  return b;
}

function sandbox(t: TestContext) {
  const dir = mkdtempSync(join(tmpdir(), "voice tests "));
  t.after(() => rmSync(dir, { recursive: true, force: true, maxRetries: 3 }));
  for (const k of ["TH2_WHISPER_CLI", "TH2_WHISPER_MODEL", "VOICE_TEST_SECRET"]) {
    const original = process.env[k];
    t.after(() => {
      if (original === undefined) delete process.env[k];
      else process.env[k] = original;
    });
  }
  process.env.TH2_WHISPER_CLI = join(dir, "whisper-cli");
  process.env.TH2_WHISPER_MODEL = join(dir, "model file.bin");
  process.env.VOICE_TEST_SECRET = "not-for-cli";
  writeFileSync(process.env.TH2_WHISPER_MODEL, "model");
  return dir;
}

test("reject malformed WAV and missing or relative paths without starting transcription", async (t) => {
  sandbox(t);
  for (const size of [0, 1, 1920002]) await assert.rejects(transcribe(wav(size)), /60秒/);
  await assert.rejects(transcribe({} as Uint8Array), /60秒/);
  for (let i = 0; i < 44; i++) {
    const b = wav();
    b[i] ^= 1;
    await assert.rejects(transcribe(b), /音声形式/);
  }
  await assert.rejects(transcribe(wav()), /絶対パス/);
  process.env.TH2_WHISPER_CLI = "whisper-cli";
  assert.throws(() => new Voice().start(), /絶対パス/);
});

test("permission is per window, revocable, single use and expires", (t) => {
  sandbox(t);
  process.env.TH2_WHISPER_CLI = process.execPath;
  const voice = new Voice();
  assert.equal(voice.allowAudio(), false);
  voice.start();
  assert.equal(new Voice().allowAudio(), false);
  assert.equal(voice.allowAudio(), true);
  assert.equal(voice.allowAudio(), false);
  voice.start();
  voice.stop();
  assert.equal(voice.allowAudio(), false);
  voice.start();
  const late = performance.now() + 6000;
  t.mock.method(performance, "now", () => late);
  assert.equal(voice.allowAudio(), false);
});

test(
  "stdin, 60s boundary, private environment, cancellation and timeout",
  {
    skip: process.platform === "win32",
  },
  async (t) => {
    const dir = sandbox(t);
    const stub = (code: string) =>
      writeFileSync(process.env.TH2_WHISPER_CLI!, `#!${process.execPath}\n${code}`, {
        mode: 0o700,
      });
    stub(`const assert=require("node:assert/strict");
 assert.deepEqual(process.argv.slice(2),["-m",${JSON.stringify(process.env.TH2_WHISPER_MODEL)},"-l","ja","-nt","-np","-of","transcript","-f","-"]);
 assert.equal(process.env.VOICE_TEST_SECRET,undefined);
 assert.equal(require("node:fs").readFileSync(0).length,1920044);
 console.log("  こんにちは。  ");`);
    const v = new Voice();
    assert.equal(await v.finish(wav(1920000)), "こんにちは。");
    assert.deepEqual(readdirSync(dir).sort(), ["model file.bin", "whisper-cli"]);
    stub('console.error("private");process.exit(2);');
    await assert.rejects(v.finish(wav()), {
      message: "ローカル文字起こしに失敗しました",
    });
    stub('console.log(" ");');
    await assert.rejects(v.finish(wav()), /認識できません/);
    stub("setInterval(()=>{},1000);");
    const running = v.finish(wav());
    assert.throws(() => v.start(), /文字起こし中/);
    await assert.rejects(v.finish(wav()), /文字起こし中/);
    v.stop();
    await assert.rejects(running, /失敗/);
    const timeout = AbortSignal.timeout.bind(AbortSignal);
    t.mock.method(AbortSignal, "timeout", (ms: number) => {
      assert.equal(ms, 120000);
      return timeout(100);
    });
    await assert.rejects(v.finish(wav()), /タイムアウト/);
  },
);

test(
  "real standalone whisper-cli writes neither WAV nor transcript",
  {
    skip: !process.env.TH2_VOICE_SAMPLE,
  },
  async (t) => {
    const { TH2_WHISPER_CLI, TH2_WHISPER_MODEL, TH2_VOICE_SAMPLE } = process.env;
    assert.ok(TH2_WHISPER_CLI && TH2_WHISPER_MODEL && TH2_VOICE_SAMPLE);
    const dir = sandbox(t);
    copyFileSync(TH2_WHISPER_CLI, process.env.TH2_WHISPER_CLI!);
    process.env.TH2_WHISPER_MODEL = TH2_WHISPER_MODEL;
    const before = readdirSync(dir);
    const text = await transcribe(readFileSync(TH2_VOICE_SAMPLE));
    assert.deepEqual(readdirSync(dir), before);
    assert.match(text, /こんにちは.*天気/);
  },
);
