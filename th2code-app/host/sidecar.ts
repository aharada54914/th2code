import * as NodeEvents from "node:events";
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";
import { z } from "zod";
import { guardExternal, isolateKey } from "./engine.ts";
import { createHost } from "./runtime.ts";

const inputLimit = 4 * 1024 * 1024;
const outputLimit = 64 * 1024 * 1024;
// Even doubled quotes and escapes fit well inside one transport frame.
const chunkSize = 4 * 1024 * 1024;
const id = z.number().int().positive();
const reply = z.strictObject({
  dialog: id,
  paths: z.array(z.string().min(1).refine(NodePath.isAbsolute)),
  confirmed: z.boolean(),
});
const request = z.strictObject({
  id,
  raw: z.unknown(),
  action: z.enum(["startVoice", "cancelVoice", "transcribe"]).nullish(),
  audio: z.string().max(2560060).nullish(),
});
const shutdown = z.strictObject({ shutdown: z.literal(true) });

function message(error: unknown) {
  if (error instanceof Error && !(error instanceof z.ZodError)) {
    try {
      guardExternal(error.message);
      return error.message.slice(0, 512);
    } catch {}
  }
  return "要求を拒否しました";
}

// Reserve stdout for the parent, including when provider libraries log.
const send = process.stdout.write.bind(process.stdout);
process.stdout.write = process.stderr.write.bind(process.stderr);
isolateKey();

function serve(profile: string) {
  if (!profile || !NodePath.isAbsolute(profile)) throw Error("プロファイルが必要です");
  NodeFS.mkdirSync(profile, { recursive: true, mode: 0o700 });
  const dialogs = new Map<number, (value: z.infer<typeof reply>) => void>();
  const pending = new Set<number>();
  let nextDialog = 0;
  let stopping = false;

  let output = Promise.resolve();
  function write(frame: object) {
    const json = JSON.stringify(frame);
    const requestId = "id" in frame ? frame.id : undefined;
    output = output
      .then(async () => {
        if (Buffer.byteLength(json) < outputLimit) {
          if (!send(json + "\n")) await NodeEvents.EventEmitter.once(process.stdout, "drain");
          return;
        }
        if (requestId === undefined) throw Error("応答が上限を超えました");
        for (let start = 0; start < json.length;) {
          let end = Math.min(start + chunkSize, json.length);
          // Keep each chunk valid Unicode for the Rust JSON decoder.
          const tail = json.charCodeAt(end - 1);
          if (tail >= 0xd800 && tail <= 0xdbff) end--;
          const line = JSON.stringify({
            id: requestId,
            chunk: json.slice(start, end),
            last: end === json.length,
          });
          if (!send(line + "\n")) await NodeEvents.EventEmitter.once(process.stdout, "drain");
          start = end;
        }
      })
      .catch(() => stop(1));
    return output;
  }

  function ask(kind: "file" | "folder" | "media" | "confirm", title = "", detail = "") {
    if (stopping) throw Error("終了中です");
    const dialog = ++nextDialog;
    return new Promise<z.infer<typeof reply>>((resolve) => {
      dialogs.set(dialog, resolve);
      write({ dialog, kind, title, detail });
    });
  }

  const host = createHost(profile, {
    pick: async (folder, title) => (await ask(folder ? "folder" : "file", title)).paths[0],
    media: async (title) => (await ask("media", title)).paths,
    confirm: async (title, detail) => (await ask("confirm", title, detail)).confirmed,
  });
  process.once("exit", host.close);

  function stop(code = 0) {
    if (stopping) return;
    stopping = true;
    process.exitCode = code;
    process.stdin.destroy();
    for (const [dialog, resolve] of dialogs) resolve({ dialog, paths: [], confirmed: false });
    dialogs.clear();
    void host.shutdown();
  }

  async function dispatch(id: number, frame: unknown) {
    try {
      const { raw, action, audio } = request.parse(frame);
      if ((raw === null) !== (action != null) || (action === "transcribe") !== (audio != null))
        throw Error("要求を拒否しました");
      const wav = audio == null ? undefined : Buffer.from(audio, "base64");
      if (wav && wav.toString("base64") !== audio) throw Error("音声形式が不正です");
      const result = await host.dispatch(raw, action, wav);
      await write({ id, result: result ?? null });
    } catch (error) {
      await write({ id, error: message(error) });
    } finally {
      pending.delete(id);
    }
  }

  function receive(line: Buffer) {
    const frame = JSON.parse(line.toString("utf8"));
    if (frame.shutdown === true) {
      shutdown.parse(frame);
      return stop();
    }
    if ("dialog" in frame) {
      const answer = reply.parse(frame);
      dialogs.get(answer.dialog)?.(answer);
      dialogs.delete(answer.dialog);
      return;
    }
    const key = id.parse(frame.id);
    if (pending.has(key)) return stop(1);
    if (pending.size >= 64) return write({ id: key, error: "要求が多すぎます" });
    pending.add(key);
    // Keep consuming dialog replies and cancellations while a command is waiting.
    void dispatch(key, frame);
  }

  async function read() {
    let parts: Buffer[] = [];
    let length = 0;
    for await (let chunk of process.stdin) {
      while (chunk.length && !stopping) {
        const end = chunk.indexOf(10);
        const part = end < 0 ? chunk : chunk.subarray(0, end);
        length += part.length;
        if (length > inputLimit) return stop(1);
        parts.push(part);
        if (end < 0) break;
        // Let immediate requests enqueue their response before reading another
        // large snapshot, but never wait for a pending command or dialog.
        await receive(Buffer.concat(parts, length));
        await output;
        parts = [];
        length = 0;
        chunk = chunk.subarray(end + 1);
      }
    }
    stop(length ? 1 : 0);
  }
  process.stdout.on("error", () => stop(1));
  void read().catch(() => stop(1));
}

try {
  serve(process.argv[2]);
} catch {
  console.error("プロファイルが使用中か、開けません");
  process.exitCode = 1;
}
