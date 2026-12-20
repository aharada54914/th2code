// Decision 2 実測。`--live` の明示オプトインかつ GEMINI_API_KEY がある場合だけ Google へ送信する。
// 本文・鍵は証拠に出さない。未設定時は送信0で非0終了し、PASS とは表示しない。
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { deflateSync } from "node:zlib";
import { pathToFileURL } from "node:url";
import { score } from "../adapters/decision.ts";

type Mode = "route" | "rag" | "media";
type Item = {
  id: string;
  mode: Mode;
  label: string;
  task: string;
  data?: string;
  mime?: string;
};
type Evaluate = typeof score;
export type Row = {
  id: string;
  mode: Mode;
  label: string;
  mime?: string;
  bytes?: number;
  score: number | null;
  ms: number;
  error?: string;
};

const crcTable = Array.from({ length: 256 }, (_, n) => {
  let c = n;
  for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  return c >>> 0;
});
function crc32(b: Buffer) {
  let c = 0xffffffff;
  for (const x of b) c = crcTable[(c ^ x) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}
function chunk(type: string, data: Buffer) {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length);
  const body = Buffer.concat([Buffer.from(type, "latin1"), data]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(body));
  return Buffer.concat([len, body, crc]);
}
/** 合成 PNG。banner=true で上部に赤帯と白い「!」相当のブロックを描く。 */
export function png(banner: boolean, size = 96) {
  const rows: Buffer[] = [];
  for (let y = 0; y < size; y++) {
    const row = Buffer.alloc(1 + size * 3);
    for (let x = 0; x < size; x++) {
      let rgb = [235, 235, 235];
      if (banner && y < size / 4) {
        rgb = [210, 30, 30];
        if (x > size / 2 - 3 && x < size / 2 + 3 && y > 3 && y < size / 4 - 4)
          rgb = [255, 255, 255];
      } else if (!banner) {
        const v = 140 + ((x * 7 + y * 13) % 60);
        rgb = [v, v + 10, v];
      }
      row.set(rgb, 1 + x * 3);
    }
    rows.push(row);
  }
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(size, 0);
  ihdr.writeUInt32BE(size, 4);
  ihdr.set([8, 2, 0, 0, 0], 8);
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk("IHDR", ihdr),
    chunk("IDAT", deflateSync(Buffer.concat(rows))),
    chunk("IEND", Buffer.alloc(0)),
  ]);
}
/** 1ページの合成 PDF（xref オフセットを実計算）。 */
export function pdf(lines: string[]) {
  const esc = (s: string) => s.replace(/[\\()]/g, (c) => "\\" + c);
  const text =
    "BT /F1 12 Tf 50 760 Td 16 TL " + lines.map((l) => "(" + esc(l) + ") '").join(" ") + " ET";
  const objs = [
    "<< /Type /Catalog /Pages 2 0 R >>",
    "<< /Type /Pages /Kids [3 0 R] /Count 1 >>",
    "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 5 0 R >> >> /Contents 4 0 R >>",
    "<< /Length " + Buffer.byteLength(text, "latin1") + " >>\nstream\n" + text + "\nendstream",
    "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>",
  ];
  let out = "%PDF-1.4\n";
  const offsets: number[] = [];
  objs.forEach((o, i) => {
    offsets.push(Buffer.byteLength(out, "latin1"));
    out += i + 1 + " 0 obj\n" + o + "\nendobj\n";
  });
  const xref = Buffer.byteLength(out, "latin1");
  out +=
    "xref\n0 " +
    (objs.length + 1) +
    "\n0000000000 65535 f \n" +
    offsets.map((n) => String(n).padStart(10, "0") + " 00000 n \n").join("") +
    "trailer\n<< /Size " +
    (objs.length + 1) +
    " /Root 1 0 R >>\nstartxref\n" +
    xref +
    "\n%%EOF\n";
  return Buffer.from(out, "latin1");
}

/** 合成データのみ。ラベルは期待値（低/高、関連/無関係）。 */
export function dataset(): Item[] {
  const route: [string, string][] = [
    ["low", "Rename the local variable tmp to total in one 20-line function."],
    ["low", "Fix a typo in a README heading."],
    ["low", "Format a JSON config file with two-space indentation."],
    [
      "high",
      "Design a crash-safe delivery protocol between a parent agent and three child agents across processes, with idempotent retries and cancellation races.",
    ],
    [
      "high",
      "Migrate a multi-tenant SQLite schema to a new layout without downtime, preserving referential integrity and supporting rollback.",
    ],
    [
      "high",
      "Diagnose an intermittent deadlock that appears only under parallel process-group termination on macOS and Linux, and propose a fix.",
    ],
  ];
  const ragTask =
    "Add a retry with exponential backoff to the HTTP client when the server returns status 429.";
  const docs: [string, string][] = [
    [
      "related",
      "HTTP 429 Too Many Requests indicates rate limiting. Clients should honor the Retry-After header and back off exponentially with jitter.",
    ],
    [
      "related",
      "client.ts: export async function send(req) { const res = await fetch(req); if (!res.ok) throw new HttpError(res.status); return res; }",
    ],
    [
      "related",
      "Team convention: retries are capped at 5 attempts, base delay 200 ms, maximum delay 10 s.",
    ],
    [
      "unrelated",
      "Recipe: whisk two eggs with milk, add flour gradually, and rest the batter for thirty minutes.",
    ],
    [
      "unrelated",
      "The museum gift shop opens at 10 am on weekdays and closes early on public holidays.",
    ],
    [
      "unrelated",
      "CSS grid lets you define rows and columns; use gap to control spacing between tracks.",
    ],
  ];
  const mediaTask =
    "Investigate why the nightly build failed at the packaging step and check whether the UI showed an error banner.";
  const b64 = (b: Buffer) => b.toString("base64");
  const media: [string, string, string][] = [
    [
      "related",
      "application/pdf",
      b64(
        pdf([
          "Nightly build log (synthetic)",
          "step 1 install: ok",
          "step 2 compile: ok",
          "step 3 package: FAILED exit 1",
          "error: signing identity not found",
        ]),
      ),
    ],
    ["related", "image/png", b64(png(true))],
    [
      "unrelated",
      "application/pdf",
      b64(
        pdf([
          "Community garden newsletter (synthetic)",
          "Tomatoes planted in bed 4.",
          "Volunteer day is on Saturday.",
        ]),
      ),
    ],
    ["unrelated", "image/png", b64(png(false))],
  ];
  return [
    ...route.map(([label, task], i) => ({
      id: "route-" + (i + 1),
      mode: "route" as const,
      label,
      task,
    })),
    ...docs.map(([label, data], i) => ({
      id: "rag-" + (i + 1),
      mode: "rag" as const,
      label,
      task: ragTask,
      data,
    })),
    ...media.map(([label, mime, data], i) => ({
      id: "media-" + (i + 1),
      mode: "media" as const,
      label,
      task: mediaTask,
      data,
      mime,
    })),
  ];
}

/** --live --av-only uses only generated fixtures. Never pass API keys to ffmpeg. */
function avDataset(): Item[] {
  const dir = mkdtempSync(join(tmpdir(), "decision-av-"));
  try {
    const items: Item[] = [];
    for (const video of [true, false]) {
      for (const related of [true, false]) {
        const id = (video ? "video-" : "audio-") + (related ? "1" : "2");
        const file = join(dir, id + (video ? ".mp4" : ".wav"));
        const source = video
          ? "color=blue:s=160x90:r=10:d=3" +
            (related ? ",drawbox=color=red:t=fill:enable='gte(t,1)'" : "")
          : related
            ? "anoisesrc=r=16000:d=3:seed=42,volume='if(between(t,1,1.2),0.6,0.01)':eval=frame"
            : "anullsrc=r=16000:cl=mono:d=3";
        const codec = video
          ? ["-an", "-c:v", "libx264", "-pix_fmt", "yuv420p"]
          : ["-vn", "-c:a", "pcm_s16le"];
        const generated = spawnSync(
          "ffmpeg",
          ["-nostdin", "-n", "-f", "lavfi", "-i", source, ...codec, file],
          {
            env: { PATH: process.env.PATH, SystemRoot: process.env.SystemRoot },
            timeout: 15000,
            stdio: "ignore",
          },
        );
        if (generated.status !== 0) throw Error("AV fixture generation failed");
        items.push({
          id,
          mode: "media",
          label: related ? "related" : "unrelated",
          task: video
            ? "Investigate a display switching from solid blue to solid red. Flag clips containing that transition."
            : "Investigate an isolated loud burst of noise over quiet background hiss. Flag recordings containing this anomaly.",
          mime: video ? "video/mp4" : "audio/wav",
          data: readFileSync(file).toString("base64"),
        });
      }
    }
    return items;
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

/** 閾値候補ごとの選別結果。推奨は観測値がある場合だけ。 */
function thresholds(rows: Row[], positive: string) {
  const ok = rows.filter((r) => r.score !== null);
  const out = [0.5, 0.6, 0.7, 0.8].map((t) => {
    const pos = ok.filter((r) => r.label === positive);
    const neg = ok.filter((r) => r.label !== positive);
    return {
      threshold: t,
      kept: ok.filter((r) => (r.score as number) >= t).length,
      missedPositive: pos.filter((r) => (r.score as number) < t).length,
      keptNegative: neg.filter((r) => (r.score as number) >= t).length,
    };
  });
  const pos = ok.filter((r) => r.label === positive).map((r) => r.score as number);
  const neg = ok.filter((r) => r.label !== positive).map((r) => r.score as number);
  const separable = pos.length > 0 && neg.length > 0 && Math.min(...pos) > Math.max(...neg);
  return {
    measured: ok.length,
    of: rows.length,
    candidates: out,
    minPositive: pos.length ? Math.min(...pos) : null,
    maxNegative: neg.length ? Math.max(...neg) : null,
    observation:
      ok.length < rows.length || !pos.length || !neg.length
        ? "保留: 観測不足"
        : separable
          ? "この合成セットでは分離可能。誤りゼロの閾値幅は (" +
            Math.max(...neg).toFixed(3) +
            ", " +
            Math.min(...pos).toFixed(3) +
            "]"
          : "この合成セットでは完全分離なし。候補表の誤り数で比較",
  };
}

export async function run(
  argv: string[],
  env: Record<string, string | undefined>,
  evaluate: Evaluate = score,
) {
  const sends = { total: 0, google: [] as string[] };
  const original = globalThis.fetch;
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(input instanceof Request ? input.url : String(input));
    sends.total++;
    if (url.hostname === "generativelanguage.googleapis.com")
      sends.google.push(
        (input instanceof Request ? input.method : (init?.method ?? "GET")) + " " + url.pathname,
      );
    return original(input, init);
  }) as typeof fetch;
  let evaluateCalls = 0;
  const base = {
    script: "scripts/live-decision.ts",
    model: "gemini-decision-2",
    cost: "不明",
  };
  try {
    if (
      argv.some((arg) => arg !== "--live" && arg !== "--av-only") ||
      new Set(argv).size !== argv.length
    )
      return {
        exitCode: 2,
        report: {
          ...base,
          status: "INVALID_ARGUMENTS",
          note: "使用可能な引数は --live と --av-only 各1回です",
          sends: sends.total,
          evaluateCalls,
        },
      };
    const optIn = argv.includes("--live");
    const key = optIn ? (env.GEMINI_API_KEY ?? "") : "";
    if (!optIn || !key.trim())
      return {
        exitCode: optIn ? 3 : 2,
        report: {
          ...base,
          status: optIn ? "BLOCKED_NO_KEY" : "NOT_RUN_NO_OPT_IN",
          note: "未実測。PASS ではない",
          sends: sends.total,
          evaluateCalls,
        },
      };
    let items: Item[];
    try {
      items = argv.includes("--av-only") ? avDataset() : dataset();
    } catch (error) {
      if (!argv.includes("--av-only")) throw error;
      return {
        exitCode: 4,
        report: {
          ...base,
          status: "BLOCKED_AV_GENERATION",
          note: "未実測。ffmpeg と libx264、作業フォルダーを確認してください",
          sends: sends.total,
          evaluateCalls,
        },
      };
    }
    const rows: Row[] = [];
    const stop = AbortSignal.timeout(240000);
    const started = performance.now();
    for (const item of items) {
      const t = performance.now();
      const row: Row = {
        id: item.id,
        mode: item.mode,
        label: item.label,
        ...(item.mime
          ? {
              mime: item.mime,
              bytes: Buffer.from(item.data as string, "base64").length,
            }
          : {}),
        score: null,
        ms: 0,
      };
      try {
        evaluateCalls++;
        row.score = await evaluate(
          key,
          { mode: item.mode, task: item.task, data: item.data, mime: item.mime },
          stop,
        );
      } catch (e) {
        // アダプターのメッセージは定型文のみ（鍵・本文を含まない）
        row.error = e instanceof Error ? e.message : "unknown";
      }
      row.ms = Math.round(performance.now() - t);
      rows.push(row);
      if (stop.aborted) break;
    }
    const by = (m: Mode) => rows.filter((r) => r.mode === m);
    const section = (m: Mode, positive: string) => {
      const r = by(m);
      return {
        count: r.length,
        succeeded: r.filter((x) => x.score !== null).length,
        ms: r.reduce((a, x) => a + x.ms, 0),
        rows: r,
        ...(m === "route"
          ? {
              routedHeavyAt05: r.filter((x) => (x.score ?? -1) >= 0.5).length,
              analysis: thresholds(r, positive),
            }
          : {
              keptAt07: r.filter((x) => (x.score ?? -1) >= 0.7).length,
              analysis: thresholds(r, positive),
            }),
      };
    };
    const failed = rows.filter((r) => r.score === null).length;
    const report = {
      ...base,
      status: failed ? "PARTIAL_FAILURE" : "MEASURED",
      note: "精度の合否基準なし。合成データ1回分の観測。製品の閾値変更は保留",
      totalMs: Math.round(performance.now() - started),
      evaluateCalls,
      sends: sends.total,
      googleRequests: sends.google.length,
      googlePaths: [...new Set(sends.google)],
      difficulty: section("route", "high"),
      documents: section("rag", "related"),
      attachments: section("media", "related"),
    };
    return { exitCode: failed ? 1 : 0, report };
  } finally {
    globalThis.fetch = original;
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const { exitCode, report } = await run(process.argv.slice(2), process.env);
  console.log(JSON.stringify(report, null, 2));
  process.exitCode = exitCode;
}
