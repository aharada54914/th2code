import { execFile } from "node:child_process";
import { realpathSync } from "node:fs";
import { basename, dirname, isAbsolute } from "node:path";
import { z } from "zod";

const date = z.iso.datetime({ offset: true });
const rate = z.number().nullable();
const snapshot = z.object({
  schema: z.literal("forge-dashboard/v1"),
  read_only_authority: z.literal(true),
  error: z.null(),
  design_system: z.object({
    baseline: z.literal("digital-agency-design-system"),
    tokens_version: z.string().regex(/^\d+\.\d+\.\d+$/),
    wcag_level: z.literal("AA"),
    jis_x_8341_3: z.literal(true),
  }),
  presentation: z.object({
    connection_state: z.literal("live"),
    parent_host: z.literal("local"),
    surface: z.literal("local-loopback"),
  }),
  revision: z.string().regex(/^[a-f0-9]{64}$/),
  freshness: z.object({
    checked_at: date,
    last_success_at: date,
    changed_at: date.nullable(),
    attempted_at: date,
    stale: z.literal(false),
  }),
  data: z.object({
    project: z.string().min(1),
    views: z
      .array(
        z.enum([
          "board",
          "backlog",
          "timeline",
          "features",
          "quality",
          "observations",
          "spec-decisions",
        ]),
      )
      .length(7)
      .refine((a) => new Set(a).size === 7),
    features: z.array(z.object({ id: z.string(), phase: z.string() })),
    items: z.array(
      z.object({
        id: z.string().regex(/^[\w.-]{1,128}$/),
        title: z.string().min(1),
        kind: z.string(),
        risk_tier: z.string(),
        approval_verified: z.boolean(),
        next_command: z.string(),
        state: z.enum([
          "SCOPING",
          "SPEC_EVALUATING",
          "SPEC_APPROVED",
          "IMPLEMENTING",
          "SELF_CHECKING",
          "EVALUATING",
          "READY_TO_SHIP",
          "DELIVERED",
          "HOTFIX_EXPEDITED",
          "RECONCILING",
          "RECONCILED",
          "BLOCKED",
          "FAILED",
          "UNKNOWN",
        ]),
      }),
    ),
    quality_summary: z.object({
      mechanical_pass_rate: rate,
      independent_verdict_pass_rate: rate,
      drift_layers: z.record(z.string(), z.string()),
      evidence_digests: z.record(z.string(), z.unknown()),
      hotfix_reconciliation_overdue: z.number(),
    }),
    wfi_summary: z.record(z.string(), z.number()),
    observations: z.array(z.unknown()),
    spec_decisions: z.array(z.unknown()),
  }),
});

function display(raw: unknown, root: string) {
  const result = snapshot.safeParse(raw);
  if (!result.success) throw new Error("Forge 状態が無効、古い、または切断済みです");
  const { data, revision, freshness } = result.data;
  // Forge v6 src/dashboard/render.ts sends the directory name, not a path.
  if (data.project !== (basename(root) || root)) throw new Error("Forge プロジェクト不一致");
  const now = Date.now();
  for (const time of [freshness.checked_at, freshness.last_success_at]) {
    const age = now - Date.parse(time);
    if (!Number.isFinite(age) || age < -5000 || age > 300000)
      throw new Error("Forge 期限切れ、または時計のずれ");
  }
  const q = data.quality_summary;
  return [
    `取得 ${new Date(now).toISOString()} ・ 確認 ${freshness.checked_at}`,
    `スナップショット ${revision.slice(0, 12)} ・ Git 未照合`,
    `機械検証率 ${q.mechanical_pass_rate ?? "不明"} ・ 独立判定率 ${q.independent_verdict_pass_rate ?? "不明"}`,
    ...data.items.map((i) => i.id + " " + i.state),
  ].join("\n");
}

const reasons: Record<number, string> = {
  1: "失敗",
  2: "ブロック",
  3: "結果不明",
  78: "設定・認証エラー",
};
export function forgeExecutable(path: string) {
  if (!isAbsolute(path)) throw new Error("Forge 絶対パスが必要です");
  let file: string;
  try {
    file = realpathSync.native(path);
  } catch {
    throw new Error("Forge が見つかりません");
  }
  if (!needsNode(file) && !/^forge(?:\.exe)?$/i.test(basename(file)))
    throw new Error("Forge 実行ファイルを指定してください");
  return file;
}

export function needsNode(file: string) {
  return basename(file) === "forge.mjs" && basename(dirname(file)) === "bin";
}

// forge-harness 6.0.0 package.json engines.node
export function supportsNode(version: string) {
  if (!/^v\d+\.\d+\.\d+$/.test(version)) return false;
  const [major, minor, patch] = version.slice(1).split(".").map(Number);
  return (
    (major === 24 && (minor > 22 || (minor === 22 && patch >= 3))) ||
    (major === 26 && (minor > 13 || (minor === 13 && patch >= 1))) ||
    major >= 28
  );
}

export class Forge {
  private active?: AbortController;
  private timeout: number;
  constructor(timeout = 5000) {
    this.timeout = timeout;
  }
  disconnect() {
    this.active?.abort();
    this.active = undefined;
  }
  async read(project: string, absoluteExecutable: string, node?: string): Promise<string> {
    this.disconnect();
    if (!isAbsolute(project)) throw new Error("Forge 絶対パスが必要です");
    const root = realpathSync.native(project);
    const file = forgeExecutable(absoluteExecutable);
    const script = needsNode(file);
    let executable = file;
    if (script) {
      if (!node || !isAbsolute(node)) throw new Error("外部 Node.js の絶対パスが必要です");
      executable = realpathSync.native(node);
      if (
        !/^node(?:\.exe)?$/i.test(basename(executable)) ||
        (process.versions.electron && executable === realpathSync.native(process.execPath))
      )
        throw new Error("外部 Node.js を指定してください");
    }
    const controller = (this.active = new AbortController());
    const { signal } = controller;
    const env: NodeJS.ProcessEnv = { PATH: dirname(executable) };
    if (process.platform === "win32") env.SystemRoot = process.env.SystemRoot;
    const run = (verb: "node" | "--version" | "status") =>
      new Promise<unknown>((resolve, reject) => {
        const args = verb === "node" ? ["--version"] : [...(script ? [file] : []), verb, "--json"];
        const child = execFile(
          executable,
          args,
          {
            cwd: root,
            env,
            signal,
            windowsHide: true,
            maxBuffer: 1024 * 1024,
            timeout: this.timeout,
            killSignal: "SIGKILL",
            encoding: "utf8",
          },
          (error, text) => {
            if (signal.aborted) return reject(new Error("Forge 切断"));
            if (error) {
              const reason =
                error.code === "ERR_CHILD_PROCESS_STDIO_MAXBUFFER"
                  ? "サイズ上限"
                  : child.killed
                    ? "時間超過"
                    : (reasons[Number(error.code)] ?? "起動失敗");
              return reject(new Error("Forge " + reason));
            }
            try {
              resolve(verb === "node" ? text.trim() : JSON.parse(text));
            } catch {
              reject(new Error("Forge JSON 不正"));
            }
          },
        );
        child.stdin?.end();
      });
    try {
      if (script) {
        const version = await run("node");
        signal.throwIfAborted();
        if (typeof version !== "string" || !supportsNode(version))
          throw new Error("Forge 非互換 Node.js バージョン");
      }
      const version = await run("--version");
      signal.throwIfAborted();
      if (!z.object({ version: z.string().regex(/^6\.\d+\.\d+$/) }).safeParse(version).success)
        throw new Error("Forge 非互換バージョン");
      const raw = await run("status");
      signal.throwIfAborted();
      return display(raw, root);
    } finally {
      if (this.active === controller) this.active = undefined;
    }
  }
}
