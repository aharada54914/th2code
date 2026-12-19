import { useEffect, useRef, useState } from "react";
import type { VoiceRecorder, VoiceTranscriber } from "@t3tools/client-runtime/voice-input";
import { isSilent, MicrophoneError, record } from "./shared/voiceCapture.ts";

// The bridge has one permission slot and cancelVoice also aborts transcription.
let busy = false;

function claimVoice() {
  if (busy) throw Error("マイクは使用中です");
  busy = true;
  let released = false;
  return () => {
    if (released) return;
    released = true;
    busy = false;
    void window.th2?.cancelVoice().catch(() => {});
  };
}

export function startTestVoice() {
  const release = claimVoice();
  try {
    return {
      release,
      ready: window.th2!.startVoice().catch((error) => {
        release();
        throw error;
      }),
    };
  } catch (error) {
    release();
    throw error;
  }
}

async function untilAborted<T>(promise: Promise<T>, signal: AbortSignal) {
  const aborted = Promise.withResolvers<never>();
  const reject = () => aborted.reject(signal.reason);
  signal.addEventListener("abort", reject, { once: true });
  if (signal.aborted) reject();
  try {
    return await Promise.race([promise, aborted.promise]);
  } finally {
    signal.removeEventListener("abort", reject);
  }
}

// The controller expects a URI between stop and transcription. Audio stays in memory.
export function localVoice(
  chooseMicrophone: () => Promise<string>,
  level: (value: number) => void,
  finish: (failure?: MicrophoneError) => void,
  cancel: () => void,
) {
  type Recording = {
    uri: string;
    signal: AbortSignal;
    release: () => void;
    stop?: () => void;
    audio: Promise<Uint8Array>;
  };
  let current: Recording | null = null;

  const recorder: VoiceRecorder = {
    get uri() {
      return current?.uri ?? null;
    },
    async prepareToRecordAsync(signal = new AbortController().signal) {
      signal.throwIfAborted();
      const ready = Promise.withResolvers<void>();
      const lifetime = new AbortController();
      const uri = crypto.randomUUID();
      const releaseHost = claimVoice();
      const release = () => {
        if (current !== recording) return;
        signal.removeEventListener("abort", release);
        window.removeEventListener("pagehide", cancel);
        current = null;
        lifetime.abort();
        releaseHost();
      };
      const recording: Recording = {
        uri,
        signal: lifetime.signal,
        release,
        audio: Promise.resolve()
          .then(chooseMicrophone)
          .then((deviceId) => {
            lifetime.signal.throwIfAborted();
            return record(
              lifetime.signal,
              (stop) => {
                recording.stop = stop;
                ready.resolve();
              },
              { deviceId, level },
            );
          }),
      };
      current = recording;
      window.addEventListener("pagehide", cancel);
      signal.addEventListener("abort", release, { once: true });
      recording.audio.then(
        () => {
          if (current === recording && recording.stop) finish();
        },
        (error) => {
          ready.reject(error);
          if (current === recording && recording.stop) {
            finish(error instanceof MicrophoneError ? error : undefined);
          }
        },
      );
      try {
        // A browser permission prompt may never settle. Free the controller on abort.
        await untilAborted(ready.promise, lifetime.signal);
      } catch (error) {
        release();
        throw error;
      }
    },
    record() {
      // The renderer connects the audio graph before signalling readiness.
    },
    async stop() {
      const recording = current;
      if (!recording?.stop) return;
      const stop = recording.stop;
      delete recording.stop;
      stop();
      await recording.audio;
    },
  };

  const transcriber: VoiceTranscriber = {
    async prepare() {
      return {
        locale: navigator.language,
        async transcribe(uri, { signal }) {
          if (!current || current.uri !== uri) throw Error("Recording expired");
          const recording = current;
          const active = AbortSignal.any([signal, recording.signal]);
          try {
            const wav = await recording.audio;
            active.throwIfAborted();
            if (isSilent(wav)) return "";
            const text = await untilAborted(window.th2!.transcribe(wav), active);
            active.throwIfAborted();
            return text.trim();
          } finally {
            recording.release();
          }
        },
      };
    },
  };
  return {
    recorder,
    transcriber,
    deleteRecording(uri: string) {
      if (current?.uri !== uri) return;
      current.release();
    },
  };
}

// media-src is closed in the desktop shell. Decode the test recording in memory.
export function useTestPlayback(blob: Blob) {
  const context = useRef<AudioContext | null>(null);
  const node = useRef<AudioBufferSourceNode | null>(null);
  const offset = useRef(0);
  const [playing, setPlaying] = useState(false);
  const [position, setPosition] = useState(0);
  const [failed, setFailed] = useState(false);
  const pending = useRef(false);

  function pause() {
    if (!node.current) return;
    node.current.onended = null;
    node.current.stop();
    node.current = null;
    setPlaying(false);
  }

  useEffect(
    () => () => {
      if (node.current) node.current.onended = null;
      void context.current?.close();
      context.current = null;
    },
    [],
  );
  useEffect(() => {
    if (!playing) return;
    const timer = window.setInterval(() => {
      if (context.current) setPosition(context.current.currentTime - offset.current);
    }, 100);
    return () => window.clearInterval(timer);
  }, [playing]);

  async function togglePlayback() {
    if (pending.current) return;
    if (node.current) return pause();
    pending.current = true;
    try {
      const ctx = (context.current ??= new AudioContext());
      await ctx.resume();
      const buffer = await ctx.decodeAudioData(await blob.arrayBuffer());
      if (ctx !== context.current) return;
      const source = ctx.createBufferSource();
      source.buffer = buffer;
      source.connect(ctx.destination);
      source.onended = () => {
        node.current = null;
        setPlaying(false);
        setPosition(0);
      };
      const start = position >= buffer.duration ? 0 : position;
      offset.current = ctx.currentTime - start;
      source.start(0, start);
      node.current = source;
      setPlaying(true);
    } catch {
      if (context.current) setFailed(true);
    } finally {
      pending.current = false;
    }
  }
  return {
    playing,
    position,
    failed,
    togglePlayback,
    seek(value: number) {
      pause();
      setPosition(value);
    },
  };
}
