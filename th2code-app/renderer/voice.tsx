import { useEffectEvent, useLayoutEffect, useRef, useState } from "react";
import { Button } from "~/ui/button";
import {
  headerSize,
  isSilent,
  MicrophoneError,
  record,
  samples,
} from "../web-port/shared/voiceCapture.ts";

const format = "標準WAV（16 kHz、モノラル、PCM 16 bit、60秒以内）";

type Phase = "待機" | "マイクを準備中" | "録音中" | "端末内で文字起こし中";
type Props = {
  label: string;
  value: string;
  update: (value: string) => void;
  disabled: boolean;
  lock: (active: boolean) => void;
  singleLine?: boolean;
};

export function VoiceInput({ label, value, update, disabled, lock, singleLine }: Props) {
  const file = useRef<HTMLInputElement>(null);
  const latest = useRef(value);
  const active = useRef<AbortController | null>(null);
  const stop = useRef<(() => void) | null>(null);
  const [phase, setPhase] = useState<Phase>("待機");
  const [notice, setNotice] = useState("");
  useLayoutEffect(() => {
    latest.current = value;
  }, [value]);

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

  const cancelActive = useEffectEvent(cancel);
  useLayoutEffect(() => {
    const cancel = () => cancelActive();
    const escape = (e: KeyboardEvent) => {
      if (e.key === "Escape" && !e.isComposing) cancel();
    };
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
    let error = input
      ? format + "を選択してください。"
      : "録音できませんでした。マイクの接続と許可、TH2_WHISPER_CLI と TH2_WHISPER_MODEL の絶対パスを確認してください。";
    try {
      let wav: Uint8Array;
      if (input) {
        if (input.size <= headerSize || input.size > headerSize + samples * 2) throw new Error();
        wav = new Uint8Array(await input.arrayBuffer());
      } else {
        setPhase("マイクを準備中");
        wav = await record(controller.signal, (finish) => {
          stop.current = finish;
          setPhase("録音中");
        });
      }
      controller.signal.throwIfAborted();
      if (isSilent(wav)) return setNotice("無音のため文字起こしを行いませんでした。");
      setPhase("端末内で文字起こし中");
      error =
        "文字起こしに失敗しました。TH2_WHISPER_CLI と TH2_WHISPER_MODEL の設定を確認してください。形式は" +
        format +
        "です。";
      const text = (await window.th2!.transcribe(wav)).trim();
      controller.signal.throwIfAborted();
      if (!text) return setNotice("音声を認識できませんでした。");
      const next =
        latest.current +
        (latest.current ? (singleLine ? " " : "\n") : "") +
        (singleLine ? text.replace(/[\r\n]+/g, " ") : text);
      const limit = singleLine ? 2000 : 16000;
      if (next.length > limit) return setNotice(limit + "文字を超えるため追記できません。");
      update(next);
      setNotice("下書きに追記しました。内容を確認してください。");
    } catch (cause) {
      if (!controller.signal.aborted)
        setNotice(cause instanceof MicrophoneError ? cause.message : error);
    } finally {
      if (active.current === controller) reset();
    }
  }

  return (
    <div className="row gap wrap" role="group" aria-label={label + "の音声入力"}>
      {phase === "待機" ? (
        <>
          <Button className="btn btn-sm" disabled={disabled} onClick={() => void begin()}>
            録音開始
          </Button>
          <Button
            className="btn btn-sm"
            disabled={disabled}
            title={format}
            onClick={() => file.current?.click()}
          >
            WAVを開く
          </Button>
          <input
            hidden
            ref={file}
            type="file"
            accept=".wav"
            onChange={(e) => {
              const input = e.target.files?.[0];
              e.target.value = "";
              if (input) void begin(input);
            }}
          />
        </>
      ) : (
        <>
          {phase === "録音中" && (
            <Button className="btn btn-sm btn-danger" onClick={() => stop.current?.()}>
              録音停止
            </Button>
          )}
          <Button className="btn btn-sm" onClick={cancel}>
            取消
          </Button>
        </>
      )}
      <small className="muted" role="status">
        {phase === "待機" ? notice || "端末内で文字起こし・最長60秒" : phase}
      </small>
    </div>
  );
}
