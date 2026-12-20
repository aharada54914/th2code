import { execFile } from "node:child_process";
import { accessSync, constants, statSync } from "node:fs";
import { dirname, isAbsolute } from "node:path";

// Matches encodeSpeechWav in upstream packages/shared/src/speech.ts.
function pcm(wav: Uint8Array) {
  const size = wav?.byteLength - 44;
  if (!(wav instanceof Uint8Array) || size <= 0 || size > 60 * 32000 || size % 2 !== 0)
    throw Error("60秒以内の音声を録音してください");
  const b = Buffer.from(wav);
  if (
    b.toString("latin1", 0, 4) !== "RIFF" ||
    b.readUInt32LE(4) !== size + 36 ||
    b.toString("latin1", 8, 16) !== "WAVEfmt " ||
    b.readUInt32LE(16) !== 16 ||
    b.readUInt16LE(20) !== 1 ||
    b.readUInt16LE(22) !== 1 ||
    b.readUInt32LE(24) !== 16000 ||
    b.readUInt32LE(28) !== 32000 ||
    b.readUInt16LE(32) !== 2 ||
    b.readUInt16LE(34) !== 16 ||
    b.toString("latin1", 36, 40) !== "data" ||
    b.readUInt32LE(40) !== size
  )
    throw Error("音声形式が不正です");
  return b;
}

function localFile(path: string | undefined, mode: number) {
  try {
    if (
      path &&
      isAbsolute(path) &&
      (process.platform !== "win32" || /^[a-z]:[\\/]/i.test(path)) &&
      statSync(path).isFile()
    ) {
      accessSync(path, mode);
      return path;
    }
  } catch {}
  throw Error(
    "TH2_WHISPER_CLI と TH2_WHISPER_MODEL にローカルファイルの絶対パスを指定してください",
  );
}

function config() {
  return {
    cli: localFile(process.env.TH2_WHISPER_CLI, constants.X_OK),
    model: localFile(process.env.TH2_WHISPER_MODEL, constants.R_OK),
  };
}

export async function transcribe(wav: Uint8Array, signal?: AbortSignal): Promise<string> {
  const audio = pcm(wav);
  const { cli, model } = config();
  const env: NodeJS.ProcessEnv = {};
  if (process.env.SystemRoot) env.SystemRoot = process.env.SystemRoot;
  const timeout = AbortSignal.timeout(120000);
  const stop = signal ? AbortSignal.any([signal, timeout]) : timeout;
  stop.throwIfAborted();
  return new Promise((resolve, reject) => {
    const child = execFile(
      cli,
      // With stdin, v1.9.6 suppresses segment output unless a non-dash
      // basename is specified. No file-output format is enabled.
      ["-m", model, "-l", "ja", "-nt", "-np", "-of", "transcript", "-f", "-"],
      {
        env,
        cwd: dirname(cli),
        windowsHide: true,
        signal: stop,
        killSignal: "SIGKILL",
        maxBuffer: 256 * 1024,
        encoding: "utf8",
      },
      (error, text) => {
        if (error)
          reject(
            Error(
              timeout.aborted
                ? "文字起こしがタイムアウトしました"
                : "ローカル文字起こしに失敗しました",
            ),
          );
        else if (!text.trim()) reject(Error("音声を認識できませんでした"));
        else resolve(text.trim());
      },
    );
    child.stdin!.on("error", () => {
      child.kill("SIGKILL");
      reject(Error("音声を読み込めませんでした"));
    });
    child.stdin!.end(audio);
  });
}

export class Voice {
  private requestedUntil = 0;
  private active?: AbortController;
  start() {
    if (this.active) throw Error("文字起こし中です");
    config();
    this.requestedUntil = performance.now() + 5000;
  }
  allowAudio() {
    if (performance.now() >= this.requestedUntil) return false;
    this.requestedUntil = 0;
    return true;
  }
  async finish(wav: Uint8Array) {
    if (this.active) throw Error("文字起こし中です");
    this.requestedUntil = 0;
    this.active = new AbortController();
    try {
      return await transcribe(wav, this.active.signal);
    } finally {
      this.active = undefined;
    }
  }
  stop() {
    this.requestedUntil = 0;
    this.active?.abort();
  }
}
