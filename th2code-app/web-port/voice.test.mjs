import * as NodeModule from "node:module";
import * as NodeAssert from "node:assert/strict";
import * as NodeTest from "node:test";
import * as NodeEvents from "node:events";
import { VoiceInputController } from "../../packages/client-runtime/src/voice-input/controller.ts";
import { localVoice, startTestVoice } from "./voice.tsx";

const { createRequire } = NodeModule;
const assert = NodeAssert.default;
const { test } = NodeTest;
const { getEventListeners } = NodeEvents;

test(
  "voice sessions release on cancellation, disposal, completion and device loss",
  { timeout: 3000 },
  async (t) => {
    const win = new EventTarget();
    let cancellations = 0;
    let processor;
    const runtime = createRequire(
      new URL("../../packages/client-runtime/package.json", import.meta.url),
    );
    const { initializeGT } = await import(runtime.resolve("gt-i18n"));
    initializeGT({ defaultLocale: "en", locales: ["en"] });
    const finished = Promise.withResolvers();
    const commits = [];
    const prompt = Promise.withResolvers();
    const requested = Promise.withResolvers();
    const pending = Promise.withResolvers();
    const transcribing = Promise.withResolvers();
    let track;
    const stream = () => {
      const audio = {
        stop() {
          this.stopped = true;
        },
      };
      track = audio;
      return { getTracks: () => [audio], getAudioTracks: () => [audio] };
    };
    let first = true;
    Object.assign(win, {
      setTimeout,
      clearTimeout,
      th2: {
        startVoice: async () => {},
        cancelVoice: async () => {
          cancellations++;
        },
        transcribe: async () => {
          transcribing.resolve();
          return pending.promise;
        },
      },
    });
    const globals = {
      window: win,
      navigator: {
        language: "ja",
        mediaDevices: {
          getUserMedia: async () => {
            if (!first) return stream();
            first = false;
            requested.resolve();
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
          return (processor = { connect() {} });
        }
        async resume() {}
        async close() {}
      },
    };
    for (const [key, value] of Object.entries(globals)) {
      const old = Object.getOwnPropertyDescriptor(globalThis, key);
      Object.defineProperty(globalThis, key, { value, configurable: true });
      t.after(() => (old ? Object.defineProperty(globalThis, key, old) : delete globalThis[key]));
    }
    const platform = localVoice(
      async () => "",
      () => {},
      () => {
        finished.resolve(controller.stop());
      },
      () => controller.cancel(),
    );
    const controller = new VoiceInputController({
      recorder: platform.recorder,
      deleteRecording: platform.deleteRecording,
      getTranscriber: () => platform.transcriber,
      requestPermission: async () => ({ granted: true, canAskAgain: true }),
      configureRecording: async () => {},
      releaseRecording: async () => {},
      readDraft: () => ({ ownerKey: "draft", text: "", selection: { start: 0, end: 0 } }),
      commitDraft: (text) => commits.push(text),
      onStateChange: () => {},
    });
    const checkReleased = () => {
      assert.equal(platform.recorder.uri, null);
      assert.equal(getEventListeners(win, "pagehide").length, 0);
    };
    const start = controller.start();
    await requested.promise;
    win.dispatchEvent(new Event("pagehide"));
    await start;
    checkReleased();
    const stale = stream();
    await controller.start();
    assert.equal(controller.currentState.phase, "recording");
    prompt.resolve(stale);
    const feed = (amplitude = 0.2) =>
      processor.onaudioprocess({
        inputBuffer: { getChannelData: () => new Float32Array(2048).fill(amplitude) },
      });
    feed();
    const stopping = controller.stop();
    await transcribing.promise;
    assert.equal(stale.getTracks()[0].stopped, true);
    assert.equal(track.stopped, true);
    assert.throws(() => startTestVoice(), /使用中/);
    controller.dispose();
    await stopping;
    checkReleased();
    const mic = startTestVoice();
    await mic.ready;
    mic.release();
    win.th2.transcribe = async () => "完了";
    await controller.start();
    mic.release();
    pending.resolve("破棄");
    feed();
    await controller.stop();
    assert.deepEqual(commits, ["完了"]);
    checkReleased();
    await controller.start();
    track.onended();
    await finished.promise;
    assert.equal(controller.currentState.phase, "error");
    assert.equal(track.stopped, true);
    assert.equal(processor.onaudioprocess, null);
    checkReleased();
    assert.equal(cancellations, 5);

    const transcribe = t.mock.method(win.th2, "transcribe");
    await controller.start();
    assert.equal(controller.currentState.phase, "recording");
    feed(0);
    await controller.stop();
    assert.equal(controller.currentState.errorCode, "no-speech");
    assert.equal(transcribe.mock.callCount(), 0);
    assert.deepEqual(commits, ["完了"]);
    assert.equal(track.stopped, true);
    checkReleased();
    assert.equal(cancellations, 6);

    const events = [];
    win.th2.startVoice = async () => {
      events.push("granted");
    };
    navigator.mediaDevices.getUserMedia = async () => {
      events.push("rejected");
      throw new DOMException("Permission denied", "NotAllowedError");
    };
    await controller.start();
    assert.deepEqual(events, ["granted", "rejected"]);
    assert.equal(controller.currentState.errorCode, "microphone-blocked");
    assert.equal(transcribe.mock.callCount(), 0);
    assert.deepEqual(commits, ["完了"]);
    checkReleased();
    assert.equal(cancellations, 7);
  },
);
