import type { Bridge } from "../../contract.ts";

import { PcmResampler } from "./pcmResampler.ts";

declare global {
  interface Window {
    th2?: Bridge;
  }
}

export const samples = 16_000 * 60;
export const headerSize = 44;

// T3 Code packages/shared/src/speech.ts (revision and MIT notice in pcmResampler.ts).
const WAV_TAG_RIFF = 0x52494646;
const WAV_TAG_WAVE = 0x57415645;
const WAV_TAG_FMT = 0x666d7420;
const WAV_TAG_DATA = 0x64617461;
function encodeSpeechPcm16(pcm: Float32Array): Uint8Array<ArrayBuffer> {
  const samples = new Int16Array(pcm.length);
  for (let i = 0; i < pcm.length; i++) {
    const sample = Math.max(-1, Math.min(1, pcm[i]!));
    samples[i] = Math.round(sample < 0 ? sample * 32768 : sample * 32767);
  }
  return new Uint8Array(samples.buffer);
}
function encodeSpeechWav(samples: Float32Array | { readonly s16le: Uint8Array }) {
  const pcm = samples instanceof Float32Array ? encodeSpeechPcm16(samples) : samples.s16le;
  const buffer = new ArrayBuffer(44 + pcm.byteLength);
  const view = new DataView(buffer);
  view.setUint32(0, WAV_TAG_RIFF, false);
  view.setUint32(4, buffer.byteLength - 8, true);
  view.setUint32(8, WAV_TAG_WAVE, false);
  view.setUint32(12, WAV_TAG_FMT, false);
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true);
  view.setUint16(22, 1, true);
  view.setUint32(24, 16_000, true);
  view.setUint32(28, 32_000, true);
  view.setUint16(32, 2, true);
  view.setUint16(34, 16, true);
  view.setUint32(36, WAV_TAG_DATA, false);
  view.setUint32(40, buffer.byteLength - 44, true);
  new Uint8Array(buffer, 44).set(pcm);
  return new Uint8Array(buffer);
}

// T3 Code pcmWorklet.ts accumulates squared samples; native.ts uses 512-sample
// frames. Our 1-LSB RMS floor detects digital silence, not Silero speech scores.
export function isSilent(wav: Uint8Array) {
  const data = new DataView(wav.buffer, wav.byteOffset, wav.byteLength);
  if (
    wav.length <= headerSize ||
    wav.length % 2 ||
    data.getUint32(0) !== WAV_TAG_RIFF ||
    data.getUint32(4, true) !== wav.length - 8 ||
    data.getUint32(8) !== WAV_TAG_WAVE ||
    data.getUint32(12) !== WAV_TAG_FMT ||
    data.getUint32(16, true) !== 16 ||
    data.getUint16(20, true) !== 1 ||
    data.getUint16(22, true) !== 1 ||
    data.getUint32(24, true) !== 16000 ||
    data.getUint32(28, true) !== 32000 ||
    data.getUint16(32, true) !== 2 ||
    data.getUint16(34, true) !== 16 ||
    data.getUint32(36) !== WAV_TAG_DATA ||
    data.getUint32(40, true) !== wav.length - headerSize
  )
    throw new Error("Invalid WAV");
  for (let start = headerSize; start < wav.length; start += 512 * 2) {
    const end = Math.min(start + 512 * 2, wav.length);
    let energy = 0;
    for (let i = start; i < end; i += 2) {
      const sample = data.getInt16(i, true);
      energy += sample * sample;
    }
    // RMS > 1 iff total energy exceeds the number of samples, including a partial last frame.
    if (energy > (end - start) / 2) return false;
  }
  return true;
}

// Adapted from T3 Code browserPcmCapture.ts (fcd1669580). A device can briefly mute
// while renegotiating. Only a persistent mute should discard the recording.
const MUTE_GRACE_MS = 1000;

export class MicrophoneError extends Error {
  readonly code: "microphone-failed" | "microphone-disconnected";
  constructor(code: MicrophoneError["code"]) {
    super(
      code === "microphone-disconnected"
        ? "マイクが切断されたか、ミュートされています。"
        : "マイクの音声処理が停止しました。録音をやり直してください。",
    );
    this.code = code;
  }
}

// Adapted from T3 Code requestMicrophone.ts (same revision and MIT notice as pcmResampler.ts).
export async function record(
  signal: AbortSignal,
  ready: (stop: () => void) => void,
  options?: { deviceId: string; level: (value: number) => void },
) {
  signal.throwIfAborted();
  await window.th2!.startVoice();
  signal.throwIfAborted();
  const stream = await navigator.mediaDevices.getUserMedia({
    audio: options?.deviceId ? { deviceId: { exact: options.deviceId } } : true,
  });
  let context: AudioContext | undefined;
  let timer: number | undefined;
  let muteTimer: number | undefined;
  let processor: ScriptProcessorNode | undefined;
  let track: MediaStreamTrack | undefined;
  let abort: (() => void) | undefined;
  try {
    signal.throwIfAborted();
    context = new AudioContext();
    const source = context.createMediaStreamSource(stream);
    // Keep the existing script-src 'self' policy without loading a blob worklet.
    const node = context.createScriptProcessor(2048, 1, 1);
    processor = node;
    const converter = new PcmResampler(context.sampleRate);
    const pcm = new Float32Array(samples);
    let count = 0;
    const append = (block: Float32Array, size: number) => {
      const n = Math.min(size, samples - count);
      pcm.set(block.subarray(0, n), count);
      count += n;
    };
    await new Promise<void>((resolve, reject) => {
      abort = () => reject(signal.reason);
      signal.addEventListener("abort", abort, { once: true });
      track = stream.getAudioTracks()[0];
      const disconnected = () => reject(new MicrophoneError("microphone-disconnected"));
      if (!track || track.readyState === "ended") return disconnected();
      track.onended = disconnected;
      track.onmute = () => {
        muteTimer ??= window.setTimeout(disconnected, MUTE_GRACE_MS);
      };
      track.onunmute = () => {
        window.clearTimeout(muteTimer);
        muteTimer = undefined;
      };
      if (track.muted) muteTimer = window.setTimeout(disconnected, MUTE_GRACE_MS);
      node.onaudioprocess = (event) => {
        const block = event.inputBuffer.getChannelData(0);
        if (options) {
          let energy = 0;
          for (const value of block) energy += value * value;
          options.level(Math.min(1, Math.sqrt(energy / block.length) * 6));
        }
        converter.pushInto(block, append);
        if (count === samples) resolve();
      };
      source.connect(node);
      node.connect(context!.destination);
      timer = window.setTimeout(resolve, 60_000);
      const audio = context!;
      const failed = () => reject(new MicrophoneError("microphone-failed"));
      void audio.resume().then(() => {
        // A stop or cancellation can win the race with resume().
        if (!node.onaudioprocess || signal.aborted) return;
        if (audio.state !== "running") return failed();
        audio.onstatechange = () => {
          if (audio.state !== "running") failed();
        };
      }, failed);
      ready(resolve);
    });
    signal.throwIfAborted();
    if (!count) throw new Error("empty");
    const tail = converter.flush();
    append(tail, tail.length);
    return encodeSpeechWav(pcm.subarray(0, count));
  } finally {
    if (abort) signal.removeEventListener("abort", abort);
    window.clearTimeout(muteTimer);
    if (track) track.onended = track.onmute = track.onunmute = null;
    if (context) context.onstatechange = null;
    if (processor) processor.onaudioprocess = null;
    window.clearTimeout(timer);
    stream.getTracks().forEach((track) => track.stop());
    void context?.close().catch(() => {});
  }
}
