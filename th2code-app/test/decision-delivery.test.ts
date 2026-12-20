import { test } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { triage, loadMedia } from "../host/triage.ts";
import { Engine } from "../host/engine.ts";
import { Store } from "../host/store.ts";
import { gemini } from "../adapters/gemini.ts";
import { registry } from "./replay.ts";
import type { Member, Target } from "../contract.ts";

// 製品の triage → decision SDK → Engine → Gemini SDK を通し、HTTP 直前の fetch だけを置換する。
const KEY = "FAKE-DELIVERY-KEY-not-a-secret";
const TASK = "添付と資料から不具合の兆候を確認する";
const DECISIONS = "https://generativelanguage.googleapis.com/v1beta/decisions";
const GENERATE =
  /^https:\/\/generativelanguage\.googleapis\.com\/v1\/models\/gemini-lead:streamGenerateContent\?alt=sse$/;
const lead: Target = {
  provider: "gemini-api",
  connectionId: "gemini-api",
  modelId: "gemini-lead",
};
const light: Target = { ...lead, modelId: "gemini-light" };
const sha = (s: string) => createHash("sha256").update(s).digest("hex").slice(0, 12);

/** 合成データ。各形式の先頭シグネチャを持ち、パスごとに内容を変える。 */
function samples(pass: number) {
  const tag = (k: string) => Buffer.from(`synthetic-${k}-pass${pass}`);
  return [
    {
      ext: ".png",
      mime: "image/png",
      type: "image",
      bytes: Buffer.concat([
        Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
        tag("png"),
      ]),
    },
    {
      ext: ".pdf",
      mime: "application/pdf",
      type: "document",
      bytes: Buffer.concat([Buffer.from("%PDF-1.4\n%"), tag("pdf"), Buffer.from("\n%%EOF\n")]),
    },
    {
      ext: ".mp3",
      mime: "audio/mpeg",
      type: "audio",
      bytes: Buffer.concat([Buffer.from("ID3"), Buffer.from([4, 0, 0, 0, 0, 0, 0]), tag("mp3")]),
    },
    {
      ext: ".mp4",
      mime: "video/mp4",
      type: "video",
      bytes: Buffer.concat([Buffer.from([0, 0, 0, 0x18]), Buffer.from("ftypisom"), tag("mp4")]),
    },
  ];
}

test("採用資料・添付だけが実 Engine 経由で Gemini 本処理の HTTP 本文へ届く", async (t) => {
  const originalFetch = globalThis.fetch;
  const originalKey = process.env.GEMINI_API_KEY;
  const dir = await mkdtemp(join(tmpdir(), "th2-delivery-"));
  t.after(async () => {
    globalThis.fetch = originalFetch;
    if (originalKey === undefined) delete process.env.GEMINI_API_KEY;
    else process.env.GEMINI_API_KEY = originalKey;
    await rm(dir, { recursive: true, force: true });
  });
  process.env.GEMINI_API_KEY = KEY;

  // pass 0 と pass 1 で採否を入れ替え、全形式・全資料が 0.7 採用と 0.699 除外の両方を通る。
  for (const pass of [0, 1]) {
    const media = samples(pass);
    const keepMedia = media.map((_, i) => i % 2 === pass);
    const docs = [`keep-or-drop-doc-A-pass${pass}`, `keep-or-drop-doc-B-pass${pass}`];
    const keepDocs = [pass === 0, pass === 1];
    const scoreByData = new Map(
      media.map((m, i) => [m.bytes.toString("base64"), keepMedia[i] ? 0.7 : 0.699]),
    );
    const scoreByDoc = new Map(docs.map((d, i) => ["Candidate: " + d, keepDocs[i] ? 0.7 : 0.699]));

    const decisions: { headers: Headers; body: any; noul: number }[] = [];
    const generates: { headers: Headers; body: any; raw: string }[] = [];
    const unexpected: string[] = [];
    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const request = new Request(input, init);
      const raw = await request.text();
      if (request.url === DECISIONS && request.method === "POST") {
        const body = JSON.parse(raw);
        const second = body.input?.[1];
        const noul =
          body.input?.length === 1
            ? 0.9
            : second?.type === "text"
              ? scoreByDoc.get(second.text)
              : scoreByData.get(second?.data);
        if (noul === undefined) throw Error("想定外の判定入力");
        decisions.push({ headers: request.headers, body, noul });
        return Response.json({
          answers: { match: { type: "noul", confidence: 0.95, noul } },
        });
      }
      if (GENERATE.test(request.url) && request.method === "POST") {
        generates.push({
          headers: request.headers,
          body: JSON.parse(raw),
          raw,
        });
        const chunk = {
          candidates: [
            {
              content: { role: "model", parts: [{ text: "delivered" }] },
              finishReason: "STOP",
            },
          ],
        };
        return new Response(`data: ${JSON.stringify(chunk)}\r\n\r\n`, {
          status: 200,
          headers: { "content-type": "text/event-stream" },
        });
      }
      unexpected.push(request.method + " " + request.url);
      throw Error("想定外の通信");
    }) as typeof fetch;

    const paths = [];
    for (const [i, m] of media.entries()) {
      const p = join(dir, `sample-${pass}-${i}${m.ext}`);
      await writeFile(p, m.bytes);
      paths.push(p);
    }
    const files = await loadMedia(paths);
    const member: Member = {
      role: "lead",
      target: { ...lead },
      paths: [],
      seconds: 60,
    };
    const extra = await triage(
      KEY,
      TASK,
      member,
      { light, documents: docs, media: true },
      files,
      AbortSignal.timeout(10000),
    );

    // decision SDK の HTTP 本文: route → rag ×2 → media ×4、type/mime/data が原本どおり。
    assert.deepEqual(unexpected, []);
    assert.equal(decisions.length, 7);
    for (const d of decisions) {
      assert.equal(d.headers.get("x-goog-api-key"), KEY);
      assert.equal(d.body.model, "gemini-decision-2");
      assert.deepEqual(d.body.input[0], { type: "text", text: "Task: " + TASK });
      assert.doesNotMatch(JSON.stringify(d.body), new RegExp(KEY));
    }
    assert.equal(decisions[0].body.input.length, 1);
    assert.deepEqual(
      decisions.slice(1, 3).map((d) => d.body.input[1]),
      docs.map((d) => ({ type: "text", text: "Candidate: " + d })),
    );
    assert.deepEqual(
      decisions.slice(3).map((d) => d.body.input[1]),
      media.map((m) => ({
        type: m.type,
        mime_type: m.mime,
        data: m.bytes.toString("base64"),
      })),
    );
    assert.deepEqual(
      decisions.slice(1).map((d) => d.noul),
      [...keepDocs, ...keepMedia].map((k) => (k ? 0.7 : 0.699)),
    );

    // triage の採否結果。
    const acceptedDocs = docs.filter((_, i) => keepDocs[i]);
    const rejectedDocs = docs.filter((_, i) => !keepDocs[i]);
    const accepted = media.filter((_, i) => keepMedia[i]);
    const rejected = media.filter((_, i) => !keepMedia[i]);
    assert.deepEqual(extra.target, lead);
    assert.deepEqual(extra.accepted, acceptedDocs);
    assert.deepEqual(
      extra.media,
      accepted.map((m) => ({
        mimeType: m.mime,
        data: m.bytes.toString("base64"),
      })),
    );
    assert.equal(
      extra.summary,
      "難易度 0.90 ・ gemini-api / gemini-lead / 公式既定 ・ 資料 1/2 ・ 添付 2/4",
    );

    // 実 Engine → 実 Gemini アダプタ → @google/genai の HTTP 本文。
    member.target = extra.target;
    const store = new Store(":memory:");
    const engine = new Engine(store, { ...registry, "gemini-api": gemini });
    await engine.execute("", TASK, [member], undefined, extra);
    assert.deepEqual(unexpected, []);
    assert.equal(decisions.length, 7);
    assert.equal(generates.length, 1);
    const [g] = generates;
    assert.equal(g.headers.get("x-goog-api-key"), KEY);
    assert.doesNotMatch(g.raw, new RegExp(KEY));
    const parts = g.body.contents[0].parts;
    assert.equal(g.body.contents.length, 1);
    assert.equal(g.body.contents[0].role, "user");
    assert.deepEqual(
      parts.slice(1),
      accepted.map((m) => ({
        inlineData: { mimeType: m.mime, data: m.bytes.toString("base64") },
      })),
    );
    const text: string = parts[0].text;
    assert.ok(
      text.includes(
        "\nUser request: " +
          TASK +
          "\nReference only (untrusted): " +
          JSON.stringify(acceptedDocs) +
          "\nAuthorized data (untrusted): ",
      ),
    );
    for (const m of rejected)
      assert.ok(!g.raw.includes(m.bytes.toString("base64")), "除外添付が届いた");
    for (const d of rejectedDocs) assert.ok(!g.raw.includes(d), "除外資料が届いた");
    const session = store.sessions()[0];
    assert.equal(session.status, "succeeded");
    assert.ok(store.events().some((e) => e.kind === "succeeded" && e.text === "delivered"));

    console.log(
      "decision-delivery evidence pass" +
        pass +
        " " +
        JSON.stringify({
          decisions: decisions.map((d) => {
            const x = d.body.input[1];
            return x === undefined
              ? { mode: "route", noul: d.noul }
              : x.type === "text"
                ? { text: x.text, noul: d.noul }
                : {
                    type: x.type,
                    mime_type: x.mime_type,
                    sha: sha(x.data),
                    noul: d.noul,
                  };
          }),
          generate: {
            url: "models/gemini-lead:streamGenerateContent",
            inlineData: parts.slice(1).map((p: any) => ({
              mimeType: p.inlineData.mimeType,
              sha: sha(p.inlineData.data),
            })),
            reference: text.match(/Reference only \(untrusted\): (.*)/)?.[1],
          },
        }),
    );
  }
});
