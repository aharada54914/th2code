import { useLayoutEffect, useRef, useState } from "react";
import { Button } from "~/ui/button";
import { PcmResampler } from "./pcmResampler.ts";

const samples = 16_000 * 60;
const format = "標準WAV（16 kHz、モノラル、PCM 16 bit、60秒以内）";
const headerSize = 44;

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
function isSilent(wav: Uint8Array) {
  const data = new DataView(wav.buffer, wav.byteOffset, wav.byteLength);
  if (wav.length <= headerSize || wav.length % 2 ||
      data.getUint32(0) !== WAV_TAG_RIFF || data.getUint32(4, true) !== wav.length - 8 ||
      data.getUint32(8) !== WAV_TAG_WAVE || data.getUint32(12) !== WAV_TAG_FMT ||
      data.getUint32(16, true) !== 16 || data.getUint16(20, true) !== 1 ||
      data.getUint16(22, true) !== 1 || data.getUint32(24, true) !== 16000 ||
      data.getUint32(28, true) !== 32000 || data.getUint16(32, true) !== 2 ||
      data.getUint16(34, true) !== 16 || data.getUint32(36) !== WAV_TAG_DATA ||
      data.getUint32(40, true) !== wav.length - headerSize) throw new Error("Invalid WAV");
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

// Adapted from T3 Code requestMicrophone.ts (same revision and MIT notice as pcmResampler.ts).
async function record(signal: AbortSignal, ready: (stop: () => void) => void) {
  await window.th2!.startVoice();
  signal.throwIfAborted();
  const stream = await navigator.mediaDevices.getUserMedia({audio: true});
  let context: AudioContext | undefined;
  let timer: number | undefined;
  try {
    signal.throwIfAborted();
    context = new AudioContext();
    const source = context.createMediaStreamSource(stream);
    // Keep the existing script-src 'self' policy without loading a blob worklet.
    const node = context.createScriptProcessor(2048, 1, 1);
    const converter = new PcmResampler(context.sampleRate);
    const pcm = new Float32Array(samples);
    let count = 0;
    const append = (block: Float32Array, size: number) => {
      const n = Math.min(size, samples - count);
      pcm.set(block.subarray(0, n), count);
      count += n;
    };
    await new Promise<void>((resolve, reject) => {
      signal.addEventListener("abort", () => reject(signal.reason), {once: true});
      stream.getAudioTracks()[0].onended = () => reject(new Error("ended"));
      node.onaudioprocess = event => {
        converter.pushInto(event.inputBuffer.getChannelData(0), append);
        if (count === samples) resolve();
      };
      source.connect(node);
      node.connect(context!.destination);
      timer = window.setTimeout(resolve, 60_000);
      void context!.resume().catch(reject);
      ready(resolve);
    });
    node.onaudioprocess = null;
    if (!count) throw new Error("empty");
    const tail = converter.flush();
    append(tail, tail.length);
    return encodeSpeechWav(pcm.subarray(0, count));
  } finally {
    window.clearTimeout(timer);
    stream.getTracks().forEach(track => track.stop());
    void context?.close().catch(() => {});
  }
}

type Phase = "待機" | "マイクを準備中" | "録音中" | "端末内で文字起こし中";
type Props = {
  label: string;
  value: string;
  update: (value: string) => void;
  disabled: boolean;
  lock: (active: boolean) => void;
  singleLine?: boolean;
};

export function VoiceInput({label, value, update, disabled, lock, singleLine}: Props) {
  const file = useRef<HTMLInputElement>(null);
  const latest = useRef(value);
  const active = useRef<AbortController | null>(null);
  const stop = useRef<(() => void) | null>(null);
  const [phase, setPhase] = useState<Phase>("待機");
  const [notice, setNotice] = useState("");
  useLayoutEffect(() => { latest.current = value; }, [value]);

  function cancel() {
    if (!active.current) return;
    void window.th2?.cancelVoice?.().catch(() => {});
    reset();
  }

  function reset() {
    if (!active.current) return;
    active.current.abort();
    active.current = null;
    stop.current = null;
    lock(false);
    setPhase("待機");
  }

  useLayoutEffect(() => {
    const escape = (e: KeyboardEvent) => { if (e.key === "Escape" && !e.isComposing) cancel(); };
    window.addEventListener("keydown", escape);
    window.addEventListener("pagehide", cancel);
    return () => {
      window.removeEventListener("keydown", escape);
      window.removeEventListener("pagehide", cancel);
      cancel();
    };
  }, []);

  async function begin(input?: File) {
    if (active.current || disabled) return;
    const controller = new AbortController();
    active.current = controller;
    lock(true);
    setNotice("");
    let error = input ? format + "を選択してください。" : "録音できませんでした。マイクの接続と許可、TH2_WHISPER_CLI と TH2_WHISPER_MODEL の絶対パスを確認してください。";
    try {
      let wav: Uint8Array;
      if (input) {
        if (input.size <= headerSize || input.size > headerSize + samples * 2) throw new Error();
        wav = new Uint8Array(await input.arrayBuffer());
      } else {
        setPhase("マイクを準備中");
        wav = await record(controller.signal, finish => {
          stop.current = finish;
          setPhase("録音中");
        });
      }
      controller.signal.throwIfAborted();
      if (isSilent(wav)) return setNotice("無音のため文字起こしを行いませんでした。");
      setPhase("端末内で文字起こし中");
      error = "文字起こしに失敗しました。TH2_WHISPER_CLI と TH2_WHISPER_MODEL の設定を確認してください。形式は" + format + "です。";
      const text = (await window.th2!.transcribe(wav)).trim();
      controller.signal.throwIfAborted();
      if (!text) return setNotice("音声を認識できませんでした。");
      const next = latest.current + (latest.current ? (singleLine ? " " : "\n") : "") + (singleLine ? text.replace(/[\r\n]+/g, " ") : text);
      const limit = singleLine ? 2000 : 16000;
      if (next.length > limit) return setNotice(limit + "文字を超えるため追記できません。");
      update(next);
      setNotice("下書きに追記しました。内容を確認してください。");
    } catch {
      if (!controller.signal.aborted) setNotice(error);
    } finally {
      if (active.current === controller) reset();
    }
  }

  return <div className="row gap wrap" role="group" aria-label={label + "の音声入力"}>
    {phase === "待機" ? <>
      <Button className="btn btn-sm" disabled={disabled} onClick={() => void begin()}>録音開始</Button>
      <Button className="btn btn-sm" disabled={disabled} title={format} onClick={() => file.current?.click()}>WAVを開く</Button>
      <input hidden ref={file} type="file" accept=".wav" onChange={e => {
        const input = e.target.files?.[0];
        e.target.value = "";
        if (input) void begin(input);
      }} />
    </> : <>
      {phase === "録音中" && <Button className="btn btn-sm btn-danger" onClick={() => stop.current?.()}>録音停止</Button>}
      <Button className="btn btn-sm" onClick={cancel}>取消</Button>
    </>}
    <small className="muted" role="status">{phase === "待機" ? notice || "端末内で文字起こし・最長60秒" : phase}</small>
  </div>;
}
