import { constants, type BigIntStats } from "node:fs";
import { open, lstat } from "node:fs/promises";
import { extname } from "node:path";
import {
  modelTiers,
  type Assignment,
  type Decision,
  type Member,
  type Attachment,
  type Role,
  type RouteReport,
  type Target,
  type Tier,
} from "../contract.ts";
import { score } from "../adapters/decision.ts";

const types = new Map(
  Object.entries({
    ".png": "image/png",
    ".jpg": "image/jpeg",
    ".jpeg": "image/jpeg",
    ".webp": "image/webp",
    ".pdf": "application/pdf",
    ".mp3": "audio/mpeg",
    ".wav": "audio/wav",
    ".mp4": "video/mp4",
    ".webm": "video/webm",
  }),
);
export async function loadMedia(paths: string[]) {
  if (paths.length < 1 || paths.length > 4) throw Error("資料は1〜4件を指定してください");
  // The picker returns paths only. Replacements before each initial lstat
  // cannot be detected. Capture every identity before opening any file.
  const selections = await Promise.all(
    paths.map(async (path) => {
      const mimeType = types.get(extname(path).toLowerCase());
      if (!mimeType) throw Error("未対応のファイルです");
      const selected = await lstat(path, { bigint: true });
      if (!selected.isFile()) throw Error("未対応のファイルです");
      return { path, mimeType, selected };
    }),
  );
  let remaining = 8 * 1024 * 1024;
  for (const { selected } of selections) {
    if (!selected.size || selected.size > remaining)
      throw Error("添付は空でなく合計8 MiB以下にしてください");
    remaining -= Number(selected.size);
  }
  const result: Attachment[] = [];
  for (const { path, mimeType, selected } of selections) {
    const verify = (current: BigIntStats) => {
      if (
        !current.isFile() ||
        current.dev !== selected.dev ||
        current.ino !== selected.ino ||
        current.size !== selected.size ||
        current.mtimeNs !== selected.mtimeNs ||
        current.ctimeNs !== selected.ctimeNs
      )
        throw Error("読込中に資料が変化しました");
    };
    // Check both the handle and the path even where O_NOFOLLOW is unavailable.
    const file = await open(
      path,
      constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0),
    );
    try {
      verify(await file.stat({ bigint: true }));
      verify(await lstat(path, { bigint: true }));
      const size = Number(selected.size);
      const bytes = Buffer.alloc(size + 1);
      const { bytesRead } = await file.read(bytes);
      if (bytesRead !== size) throw Error("読込中に資料が変化しました");
      verify(await file.stat({ bigint: true }));
      verify(await lstat(path, { bigint: true }));
      result.push({
        mimeType,
        data: bytes.subarray(0, bytesRead).toString("base64"),
      });
    } finally {
      await file.close();
    }
  }
  return result;
}
export async function triage(
  key: string,
  task: string,
  lead: Member,
  options: Decision,
  files: Attachment[],
  signal: AbortSignal,
  evaluate = score,
  supported: (target: Target) => readonly string[] = () => [],
) {
  if (!key.trim()) throw Error("Decision 2 には GEMINI_API_KEY が必要です");
  if (!options.light && !options.media && !options.documents.length)
    throw Error("判定内容を選択してください");
  if (options.media !== Boolean(files.length)) throw Error("添付を確認してください");
  if (
    options.media &&
    [lead.target, options.light].some((t) => t && t.connectionId !== "gemini-api")
  )
    throw Error("添付には Gemini 第1接続を指定してください");
  let target = { ...lead.target };
  const accepted: string[] = [];
  const media: Attachment[] = [];
  async function judge(mode: "route" | "rag" | "media", data?: string, mime?: string) {
    signal.throwIfAborted();
    const p = await evaluate(key, { mode, task, data, mime }, signal);
    signal.throwIfAborted();
    if (!Number.isFinite(p) || p < 0 || p > 1) throw Error("判定値が不正です");
    return p;
  }
  const difficulty = options.light ? await judge("route") : undefined;
  let unsupported = "";
  if (options.light && difficulty !== undefined) {
    const heavy = difficulty >= 0.5;
    if (!heavy) target = { ...options.light };
    delete target.effort;
    const wanted = heavy ? "high" : "low";
    if (
      target.provider === "codex" ||
      target.provider === "claude-code" ||
      target.provider === "antigravity"
    ) {
      // 公式応答が明示した effort だけを送る。別段階への黙示置換はしない。
      if (supported(target).includes(wanted)) target.effort = wanted;
      else unsupported = "（" + wanted + " 非対応）";
    }
  }
  for (const doc of options.documents) if ((await judge("rag", doc)) >= 0.7) accepted.push(doc);
  for (const f of files) if ((await judge("media", f.data, f.mimeType)) >= 0.7) media.push(f);
  return {
    target,
    media,
    accepted,
    summary: [
      difficulty === undefined ? "" : "難易度 " + difficulty.toFixed(2),
      target.connectionId +
        " / " +
        target.modelId +
        " / " +
        (target.effort ?? "公式既定" + unsupported),
      "資料 " + accepted.length + "/" + options.documents.length,
      "添付 " + media.length + "/" + files.length,
    ]
      .filter(Boolean)
      .join(" ・ "),
  };
}

/* ---------------- 3段階自動振り分け（親と各子） ---------------- */

const LEVEL: Record<Tier, number> = { low: 0, medium: 1, high: 2 };
const TIER_JA: Record<Tier, string> = { low: "低", medium: "中", high: "高" };
const ROLE_JA: Record<Role, string> = {
  lead: "親",
  implement: "実装",
  test: "テスト",
  review: "レビュー",
  custom: "相談",
};
const ROLE_TEXT: Record<Role, string> = {
  lead: "lead coordinator that plans delegation to child agents, integrates their results and writes the final summary",
  implement: "implementer that edits source code for the requested behavior",
  test: "test author that appends regression tests for the requested behavior",
  review: "reviewer that reads the integrated diff without making changes",
  custom: "consultant that answers without tools or edits",
};
const SOLO = "assistant that answers the user directly without tools";
const keyOf = (t: { connectionId: string; modelId: string }) => t.connectionId + "/" + t.modelId;
export const tierOf = (p: number): Tier => (p < 0.3 ? "low" : p < 0.7 ? "medium" : "high");

export type FailureStats = Map<string, { failed: number; total: number }>;
/** 新しい順の実行履歴から接続・モデル別の直近失敗率を数える。 */
export function failureRates(
  rows: { members: unknown; agent: unknown; status: unknown }[],
  perKey = 20,
): FailureStats {
  const out: FailureStats = new Map();
  for (const row of rows) {
    if (row.status !== "succeeded" && row.status !== "failed") continue;
    let target: unknown;
    try {
      target = JSON.parse(String(row.members))[Number(row.agent)]?.target;
    } catch {
      continue;
    }
    const t = target as Partial<Target> | undefined;
    if (typeof t?.connectionId !== "string" || typeof t.modelId !== "string") continue;
    const k = keyOf(t as Target);
    const s = out.get(k) ?? { failed: 0, total: 0 };
    if (s.total >= perKey) continue;
    s.total++;
    if (row.status === "failed") s.failed++;
    out.set(k, s);
  }
  return out;
}

function abortable<T>(work: Promise<T>, signal: AbortSignal) {
  signal.throwIfAborted();
  return new Promise<T>((resolve, reject) => {
    const stop = () => reject(signal.reason ?? Error("停止"));
    signal.addEventListener("abort", stop, { once: true });
    work.then(resolve, reject).finally(() => signal.removeEventListener("abort", stop));
  });
}

type Candidate = {
  target: Target;
  order: number;
  quota?: number;
  failure?: { failed: number; total: number };
};
function rank(c: Candidate, tier: Tier) {
  const quota = c.quota ?? 100;
  const cap = quota < 20 ? "low" : quota < 50 ? "medium" : "high";
  const effort = LEVEL[tier] > LEVEL[cap] ? cap : tier;
  const want = LEVEL[effort];
  const fits = modelTiers(c.target.modelId);
  let distance = 3;
  let above = false;
  for (const f of fits) {
    const d = Math.abs(LEVEL[f] - want);
    if (d < distance || (d === distance && LEVEL[f] > want)) {
      distance = d;
      above = LEVEL[f] >= want;
    }
  }
  const rate = c.failure && c.failure.total >= 3 ? c.failure.failed / c.failure.total : 0;
  return {
    cost: distance + (rate >= 0.5 ? 1 : 0),
    distance,
    above,
    overCap: cap !== "high" && !fits.some((f) => LEVEL[f] <= LEVEL[cap]),
    cap,
    effort,
    fits,
    rate,
  } as const;
}

export async function autoRoute({
  key,
  task,
  team,
  pool,
  media,
  signal,
  quotas,
  failures = new Map(),
  evaluate = score,
  supported = () => [],
}: {
  key: string;
  task: string;
  team: Member[];
  pool: Target[];
  media: boolean;
  signal: AbortSignal;
  quotas: (targets: Target[], signal: AbortSignal) => Promise<Record<string, number>>;
  failures?: FailureStats;
  evaluate?: typeof score;
  supported?: (target: Target) => readonly string[];
}): Promise<{ team: Member[]; report: RouteReport; summary: string }> {
  if (!key.trim()) throw Error("Decision 2 には GEMINI_API_KEY が必要です");
  if (!team.length || team.length > 4) throw Error("担当の割り当てを確認してください");
  if (!pool.length || new Set(pool.map(keyOf)).size !== pool.length)
    throw Error("自動選択の候補を確認してください");
  const allow = pool.map(({ provider, connectionId, modelId }) => ({
    provider,
    connectionId,
    modelId,
  }));
  const read = await abortable(
    quotas(
      allow.map((t) => ({ ...t })),
      signal,
    ),
    signal,
  );
  signal.throwIfAborted();
  if (!read || typeof read !== "object" || Array.isArray(read))
    throw Error("利用枠の残りを示す値が不正です");
  const candidates: Candidate[] = allow.map((target, order) => {
    const k = keyOf(target);
    let quota: number | undefined;
    if (Object.hasOwn(read, k)) {
      const v: unknown = read[k];
      if (typeof v !== "number" || !Number.isFinite(v) || v < 0 || v > 100)
        throw Error("利用枠の残りを示す値が不正です");
      quota = v;
    }
    return { target, order, quota, failure: failures.get(k) };
  });
  const available = candidates.filter((c) => c.quota === undefined || c.quota >= 10);
  if (!available.length)
    throw Error("すべての候補で利用枠の残りが10%未満のため、担当を自動選択できません");
  const assignments: Assignment[] = [];
  const routed: Member[] = [];
  for (const [agent, member] of team.entries()) {
    signal.throwIfAborted();
    const describe = member.role === "lead" && team.length === 1 ? SOLO : ROLE_TEXT[member.role];
    // 役割と依頼のみを送る。担当パスやファイル名は含めない。
    const p = await evaluate(
      key,
      { mode: "route", task: "Assigned role: " + describe + "\nUser request: " + task },
      signal,
    );
    signal.throwIfAborted();
    if (!Number.isFinite(p) || p < 0 || p > 1) throw Error("判定値が不正です");
    const tier = tierOf(p);
    const usable =
      agent === 0 && media
        ? available.filter((c) => c.target.connectionId === "gemini-api")
        : available;
    if (!usable.length)
      throw Error(
        agent === 0 && media
          ? "添付には Gemini 第1接続の候補を含めてください"
          : "すべての候補で利用枠の残りが10%未満のため、担当を自動選択できません",
      );
    const ranked = usable
      .map((c) => ({ c, r: rank(c, tier) }))
      .sort(
        (a, b) =>
          Number(a.c.quota === undefined) - Number(b.c.quota === undefined) ||
          Number(a.r.overCap) - Number(b.r.overCap) ||
          a.r.cost - b.r.cost ||
          a.r.rate - b.r.rate ||
          a.r.distance - b.r.distance ||
          Number(b.r.above) - Number(a.r.above) ||
          (b.c.quota ?? -1) - (a.c.quota ?? -1) ||
          a.c.order - b.c.order,
      );
    const { c, r } = ranked[0];
    const target: Target = { ...c.target };
    const prov = target.provider;
    const { effort, fits } = r;
    let effortNote = "";
    if (prov === "codex" || prov === "claude-code" || prov === "antigravity") {
      // 公式応答が明示した effort だけを送る。medium は公式既定接続のみ
      // （Claude Code / Antigravity の medium は engine が親・子とも再検証）。
      const ok =
        supported(target).includes(effort) && (effort !== "medium" || target.connectionId === prov);
      if (ok) target.effort = effort;
      else effortNote = effort + " 非対応のため公式既定";
    }
    const reason = [
      r.distance === 0 && effort === tier
        ? "階層適合"
        : r.distance === 3
          ? "階層不明"
          : "近い階層で代替（モデル階層 " + fits.map((t) => TIER_JA[t]).join("/") + "）",
      c.quota === undefined
        ? "利用枠の残りは不明"
        : "利用枠の残り " +
          c.quota +
          "%" +
          (r.cap === "high" ? "" : "（利用枠の残りによる推論レベルの上限 " + TIER_JA[r.cap] + "）"),
      c.failure && c.failure.total >= 3
        ? "直近失敗 " + c.failure.failed + "/" + c.failure.total
        : "",
      effortNote,
    ]
      .filter(Boolean)
      .join("・");
    assignments.push({
      agent,
      role: member.role,
      score: p,
      tier,
      connectionId: target.connectionId,
      modelId: target.modelId,
      ...(target.effort ? { effort: target.effort } : {}),
      ...(c.quota === undefined ? {} : { quota: c.quota }),
      reason,
    });
    routed.push({ ...member, paths: [...member.paths], target });
  }
  return {
    team: routed,
    report: {
      assignments,
      pool: candidates.map((c) => ({
        connectionId: c.target.connectionId,
        modelId: c.target.modelId,
        ...(c.quota === undefined ? {} : { quota: c.quota }),
      })),
    },
    summary:
      "担当の割り当て（自動選択） " +
      assignments
        .map(
          (a) =>
            "#" +
            a.agent +
            ROLE_JA[a.role] +
            " " +
            a.score.toFixed(2) +
            "→" +
            TIER_JA[a.tier] +
            " " +
            a.connectionId +
            " / " +
            a.modelId +
            " / " +
            (a.effort ?? "公式既定") +
            "（" +
            (a.quota === undefined ? "利用枠の残りは不明" : "利用枠の残り " + a.quota + "%") +
            "）",
        )
        .join(" ・ "),
  };
}
