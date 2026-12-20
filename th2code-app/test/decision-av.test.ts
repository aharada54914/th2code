import assert from "node:assert/strict";
import childProcess, { spawnSync } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { syncBuiltinESMExports } from "node:module";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import test from "node:test";
import { type Row, run } from "../scripts/live-decision.ts";

const env = { PATH: process.env.PATH, SystemRoot: process.env.SystemRoot };
function tool(name: string, args: string[]) {
  const result = spawnSync(name, args, {
    env,
    timeout: 15000,
    maxBuffer: 2 << 20,
  });
  assert.equal(result.status, 0, name);
  return result.stdout;
}

test("Decision 2 AV requires opt-in and a key before generating or sending", async (t) => {
  const transport = t.mock.method(globalThis, "fetch", async () => {
    throw Error("unexpected request");
  });
  const opt = await run(["--av-only"], { GEMINI_API_KEY: "synthetic" });
  const key = await run(["--live", "--av-only"], {});
  assert.equal(opt.exitCode, 2);
  assert.equal(key.exitCode, 3);
  assert.equal(transport.mock.callCount(), 0);
});

test("Decision 2 AV only: inspect four real SDK requests offline", async (t) => {
  if (
    ["ffmpeg", "ffprobe"].some(
      (name) =>
        (
          spawnSync(name, ["-version"], { env, stdio: "ignore" }).error as
            | NodeJS.ErrnoException
            | undefined
        )?.code === "ENOENT",
    )
  ) {
    t.skip("AV fixtures require ffmpeg and ffprobe");
    return;
  }
  const dir = mkdtempSync(join(tmpdir(), "av-boundary-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const key = randomUUID();
  const requests: Request[] = [];
  const scores = [0.9, 0.2, 0.8, 0.1];
  t.mock.method(globalThis, "fetch", async (input: RequestInfo | URL, init?: RequestInit) => {
    requests.push(new Request(input, init));
    return Response.json({
      answers: { match: { type: "noul", noul: scores[requests.length - 1] } },
    });
  });
  const { exitCode, report } = await run(["--live", "--av-only"], {
    GEMINI_API_KEY: key,
  });
  assert.equal(exitCode, 0);
  assert.equal(requests.length, 4);
  assert.ok("attachments" in report && report.attachments && "keptAt07" in report.attachments);
  assert.deepEqual(
    [
      report.difficulty.count,
      report.documents.count,
      report.attachments.count,
      report.attachments.succeeded,
      report.attachments.keptAt07,
      report.evaluateCalls,
      report.sends,
      report.googleRequests,
    ],
    [0, 0, 4, 4, 2, 4, 4, 4],
  );
  const saved = JSON.stringify(report);
  assert.ok(!saved.includes(key));
  const prompts = new Set<string>();
  for (const [i, req] of requests.entries()) {
    const video = i < 2;
    const positive = i % 2 === 0;
    const kind = video ? "video" : "audio";
    const ext = video ? "mp4" : "wav";
    const mime = `${kind}/${ext}`;
    const row: Row = report.attachments.rows[i];
    assert.deepEqual(
      [row.id, row.label, row.mime, row.score],
      [`${kind}-${positive ? 1 : 2}`, positive ? "related" : "unrelated", mime, scores[i]],
    );
    assert.ok(
      req.url === "https://generativelanguage.googleapis.com/v1beta/decisions" &&
        req.method === "POST" &&
        req.redirect === "error",
    );
    assert.ok(req.headers.get("x-goog-api-key") === key);
    req.headers.delete("x-goog-api-key");
    const raw = await req.text();
    assert.ok(!JSON.stringify([...req.headers]).includes(key) && !raw.includes(key));
    const body = JSON.parse(raw);
    assert.ok(
      body.model === "gemini-decision-2" &&
        body.questions.match.type === "noul" &&
        body.input.length === 2,
    );
    const [prompt, attachment] = body.input;
    assert.ok(
      prompt.type === "text" &&
        prompt.text.includes(video ? "solid red" : "noise") &&
        !saved.includes(prompt.text.replace(/^Task: /, "")),
    );
    prompts.add(prompt.text);
    assert.ok(
      attachment.type === kind && attachment.mime_type === mime && !saved.includes(attachment.data),
    );
    const bytes = Buffer.from(attachment.data, "base64");
    assert.ok(bytes.length === row.bytes && bytes.length > 0 && !bytes.includes(key));
    const file = join(dir, `${i}.${ext}`);
    writeFileSync(file, bytes);
    const probe = JSON.parse(
      tool("ffprobe", [
        "-v",
        "error",
        "-show_entries",
        "stream=codec_type,codec_name,duration,width,height,sample_rate,channels",
        "-of",
        "json",
        file,
      ]).toString(),
    );
    assert.equal(probe.streams.length, 1);
    const stream = probe.streams[0];
    assert.deepEqual(
      [stream.codec_type, stream.codec_name, Number(stream.duration)],
      [kind, video ? "h264" : "pcm_s16le", 3],
    );
    const args = video ? ["-pix_fmt", "rgb24", "-f", "rawvideo"] : ["-f", "s16le"];
    const decoded = tool("ffmpeg", ["-nostdin", "-v", "error", "-i", file, ...args, "pipe:1"]);
    if (video) {
      assert.deepEqual([stream.width, stream.height, decoded.length], [160, 90, 160 * 90 * 3 * 30]);
      for (let f = 0; f < 30; f++) {
        const offset = f * 160 * 90 * 3;
        const red = positive && f >= 10;
        assert.ok(decoded[offset + (red ? 0 : 2)] > 240 && decoded[offset + (red ? 2 : 0)] < 15);
      }
    } else {
      assert.deepEqual([stream.sample_rate, stream.channels, decoded.length], ["16000", 1, 96000]);
      const peak = (start: number, end: number) => {
        let max = 0;
        for (let n = start; n < end; n++) max = Math.max(max, Math.abs(decoded.readInt16LE(n * 2)));
        return max;
      };
      if (positive) {
        assert.ok(
          peak(0, 16000) > 0 &&
            peak(0, 16000) < 500 &&
            peak(16000, 20800) > 10000 &&
            peak(20800, 48000) < 500,
        );
      } else assert.equal(peak(0, 48000), 0);
    }
    t.diagnostic(
      JSON.stringify({
        id: row.id,
        label: row.label,
        bytes: row.bytes,
        sha256: createHash("sha256").update(bytes).digest("hex"),
        stream,
      }),
    );
  }
  assert.equal(prompts.size, 2);
});

test("Decision 2 rejects unknown and duplicate arguments before evaluation", async (t) => {
  const transport = t.mock.method(globalThis, "fetch", async () => {
    throw Error("unexpected request");
  });
  const evaluate = t.mock.fn(async () => 0);
  const invalid = randomUUID();
  for (const argv of [
    ["--live", "--av-onyl"],
    ["--live", "--live"],
    ["--live", "--av-only", "--av-only"],
    ["--av-only", "--live", invalid],
  ]) {
    const { exitCode, report } = await run(argv, { GEMINI_API_KEY: "synthetic" }, evaluate);
    assert.equal(exitCode, 2);
    assert.equal(report.status, "INVALID_ARGUMENTS");
    assert.equal(report.sends, 0);
    assert.equal(report.evaluateCalls, 0);
    assert.ok(!JSON.stringify(report).includes(invalid));
  }
  assert.equal(transport.mock.callCount(), 0);
  assert.equal(evaluate.mock.callCount(), 0);
});

test("Decision 2 BLOCKED_AV_GENERATION removes completed and partial files before evaluation", async (t) => {
  const key = randomUUID();
  const files: string[] = [];
  const generate = t.mock.method(childProcess, "spawnSync", (name: string, args: string[]) => {
    if (name !== "ffmpeg") throw Error("unexpected generator");
    const file = args.at(-1);
    if (!file) throw Error("missing destination");
    writeFileSync(file, Buffer.of(1), { flag: "wx" });
    files.push(file);
    return { status: files.length === 1 ? 0 : 1 };
  });
  const evaluate = t.mock.fn(async () => 0);
  const transport = t.mock.method(globalThis, "fetch", async () => {
    throw Error("unexpected request");
  });
  try {
    syncBuiltinESMExports();
    const { exitCode, report } = await run(
      ["--live", "--av-only"],
      { GEMINI_API_KEY: key },
      evaluate,
    );
    assert.equal(exitCode, 4);
    assert.equal(report.status, "BLOCKED_AV_GENERATION");
    assert.equal(generate.mock.callCount(), 2);
    assert.equal(files.length, 2);
    assert.ok(dirname(files[0]) === dirname(files[1]));
    assert.ok(files.every((file) => !existsSync(file) && !existsSync(dirname(file))));
    assert.equal(report.evaluateCalls, 0);
    assert.equal(evaluate.mock.callCount(), 0);
    assert.equal(report.sends, 0);
    assert.equal(transport.mock.callCount(), 0);
    assert.equal(globalThis.fetch, transport);
    assert.ok(!JSON.stringify(report).includes(key));
    t.diagnostic(
      JSON.stringify({
        exitCode,
        status: report.status,
        generated: 1,
        partial: 1,
        remaining: 0,
        evaluateCalls: report.evaluateCalls,
        sends: report.sends,
      }),
    );
  } finally {
    generate.mock.restore();
    syncBuiltinESMExports();
  }
});
