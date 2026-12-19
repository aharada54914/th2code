import { request as httpRequest } from "node:http";
import { request as httpsRequest } from "node:https";
import { Readable } from "node:stream";
import { z } from "zod";
import { guardExternal } from "./engine.ts";
import {
  FileHistory,
  entries,
  readLocal,
  search,
  skills,
  skillText,
  instructions,
} from "./projectFiles.ts";
import type { WorkResponse, Step } from "../work.ts";
import { WorkJobs } from "./workJobs.ts";
import type { Confirm } from "./localProtocol.ts";

const str = z
  .string()
  .max(4096)
  .refine((s) => !s.includes("\0"));
const command = str.refine((s) => !!s.trim());
const args = z.array(str).max(100);
const content = z.string().max(2097152);
const step = z.strictObject({
  kind: z.enum(["shell", "git", "agent", "acp", "mcp"]),
  command,
  args: args.optional(),
  input: content.optional(),
  model: str.optional(),
  servers: z
    .record(z.string().regex(/^[a-zA-Z0-9_-]{1,64}$/), z.strictObject({ command, args }))
    .optional(),
  images: z
    .array(
      z.strictObject({
        name: str,
        data: z
          .string()
          .max(12000000)
          .regex(/^data:image\/(?:png|jpeg|webp|gif);base64,[a-zA-Z0-9+/]+=*$/),
      }),
    )
    .max(8)
    .optional(),
});
const request = z.union([
  z.strictObject({
    op: z.enum(["browse", "read", "instructions", "skill", "delete", "undo", "search", "browser"]),
    value: str,
  }),
  z.strictObject({
    op: z.literal("write"),
    value: command,
    text: content,
    previous: content.nullable(),
  }),
  z.strictObject({ op: z.enum(["jobs", "skills"]) }),
  z.strictObject({ op: z.literal("stop"), id: str }),
  z.strictObject({ op: z.literal("input"), id: str, text: content }),
  z.strictObject({ op: z.literal("run"), steps: z.array(step).min(1).max(32) }),
]);
export function previewURL(raw: string) {
  const url = new URL(raw);
  if (
    !["http:", "https:"].includes(url.protocol) ||
    !["localhost", "127.0.0.1", "[::1]"].includes(url.hostname) ||
    url.username ||
    url.password
  )
    throw Error("ローカル開発サーバーの URL を指定してください");
  return url;
}
export function describeSteps(steps: Step[]) {
  return steps
    .map(({ images, ...rest }) =>
      JSON.stringify({ ...rest, images: images?.map((i) => i.name) }, null, 2),
    )
    .join("\n");
}

function checkedText(value: string) {
  guardExternal(value);
  return value;
}

export class Development {
  jobs: WorkJobs;
  history = new FileHistory();
  confirm: Confirm;
  current: () => string;
  preview: (url: URL) => void;
  constructor(current: () => string, confirm: Confirm, preview: (url: URL) => void) {
    this.confirm = confirm;
    this.current = current;
    this.preview = preview;
    this.jobs = new WorkJobs(confirm);
  }
  async handle(project: string, raw: unknown): Promise<WorkResponse> {
    const a = request.parse(raw);
    const check = () => {
      if (!project || project !== this.current())
        throw Error("対象のプロジェクトを選択し直してください");
    };
    check();
    const allow = async (title: string, details: string) => {
      guardExternal(details);
      if (!(await this.confirm(title, project + "\n" + details))) throw Error("キャンセルしました");
      check();
    };
    switch (a.op) {
      case "skills":
        return { skills: await skills(project) };
      case "skill":
        return { text: checkedText(await skillText(project, a.value)) };
      case "instructions":
        return { text: checkedText(await instructions(project, a.value)) };
      case "browse":
        return { files: await entries(project, a.value) };
      case "read":
        return { text: checkedText(await readLocal(project, a.value)) };
      case "search":
        return { files: await search(project, a.value) };
      case "write":
        guardExternal(a.text);
        await allow(a.previous === null ? "ファイルを作成" : "変更を保存", a.value);
        await this.history.edit(project, a.value, a.text, a.previous);
        return {};
      case "delete": {
        const old = await readLocal(project, a.value);
        await allow("ファイルを削除", a.value);
        await this.history.edit(project, a.value, null, old);
        return {};
      }
      case "undo":
        await allow("直前のファイル変更を戻す", this.history.records.at(-1)?.path ?? "");
        return { text: await this.history.undo(project) };
      case "browser": {
        const url = previewURL(a.value);
        await allow("別ウィンドウでプレビュー", url.href);
        this.preview(url);
        return {};
      }
      case "jobs":
        return { jobs: this.jobs.list(project) };
      case "stop":
        this.jobs.control(project, a.id);
        return {};
      case "input":
        await allow("端末へ入力", a.text);
        this.jobs.control(project, a.id, a.text);
        return {};
      case "run": {
        if (JSON.stringify(a.steps).length > 16 * 1024 * 1024) throw Error("入力が大きすぎます");
        const detail = describeSteps(a.steps);
        guardExternal(JSON.stringify(a.steps));
        for (const step of a.steps) {
          guardExternal(step.input ?? "", step.command, ...(step.args ?? []));
          for (const image of step.images ?? [])
            guardExternal(Buffer.from(image.data.split(",")[1], "base64"));
        }
        await allow(
          "信頼するプロジェクトで実行しますか？",
          "ファイルの変更・コマンド実行・外部通信が可能です。CLI の設定・スキル・MCP も利用されます。担当 AI の予算監視対象外です。\n" +
            detail,
        );
        return { id: this.jobs.start(project, a.steps) };
      }
    }
  }
}

// Chromium DNS stays disabled in every session. The ephemeral preview's handler
// dials only the approved numeric loopback address. Never forward profile cookies,
// authentication or follow redirects on behalf of the page.
export async function localPreview(target: URL, request: Request): Promise<Response> {
  const url = previewURL(request.url);
  if (target.origin !== url.origin || !["GET", "HEAD"].includes(request.method))
    return new Response(null, { status: 403 });
  return new Promise((resolve, reject) => {
    const send = url.protocol === "https:" ? httpsRequest : httpRequest;
    const req = send(
      {
        hostname: url.hostname === "[::1]" ? "::1" : "127.0.0.1",
        port: url.port || undefined,
        method: request.method,
        path: url.pathname + url.search,
        signal: request.signal,
        agent: false,
        headers: { host: url.host, accept: request.headers.get("accept") ?? "*/*" },
        ...(url.hostname === "localhost" && url.protocol === "https:"
          ? { servername: "localhost" }
          : {}),
      },
      (res) => {
        const status = res.statusCode ?? 502;
        if (status >= 300 && status < 400) {
          res.resume();
          resolve(new Response("Open the destination URL directly.", { status: 403 }));
          return;
        }
        const headers = new Headers({
          "Cache-Control": "no-store",
          "Referrer-Policy": "no-referrer",
          "Content-Security-Policy":
            "connect-src 'self'; object-src 'none'; frame-src 'none'; form-action 'self'; base-uri 'self'",
        });
        for (const key of [
          "content-type",
          "content-encoding",
          "content-language",
          "content-security-policy",
        ]) {
          const value = res.headers[key];
          if (typeof value === "string") headers.append(key, value);
        }
        const empty = request.method === "HEAD" || status === 204 || status === 205;
        if (empty) res.resume();
        resolve(
          new Response(empty ? null : (Readable.toWeb(res) as ReadableStream<Uint8Array>), {
            status,
            headers,
          }),
        );
      },
    );
    req.setTimeout(30000, () => req.destroy(Error("Preview timeout")));
    req.once("error", reject);
    req.end();
  });
}
