import "./style.css";
import { Workspace } from "./workspace/Workspace";
import { Settings, useAppearance, type SettingsPage } from "./settings/Settings";
import { ThreadDetails } from "./panels/ThreadDetails";
import { ReviewPanels } from "./panels/ReviewPanels";
import { SessionView } from "./chat/Thread";
import { ProviderModelPicker } from "./draft/ProviderModelPicker";
import { ChatComposer } from "./draft/ChatComposer";
import { VoiceInput } from "./voice.tsx";
import { StrictMode, useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { KeyboardEvent } from "react";
import { createRoot } from "react-dom/client";

import type {
  Ask,
  Bridge,
  Budget,
  Command,
  Event as AgentEvent,
  Member,
  Provider,
  Connection,
  Role,
  Session,
  State,
  Target,
  Tier,
} from "../contract.ts";
import { modelTiers } from "../contract.ts";
import { Badge } from "~/ui/badge";
import { Button } from "~/ui/button";
import { Input } from "~/ui/input";
import { Switch } from "~/ui/switch";
import { Textarea } from "~/ui/textarea";
import { cn } from "~/lib/utils";

declare global {
  interface Window {
    th2?: Bridge;
  }
}

/* ------------------------------------------------------------------ */
/* 定数・ラベル                                                        */
/* ------------------------------------------------------------------ */

const PROVIDERS: Provider[] = ["codex", "claude-code", "gemini-api", "antigravity"];
const connectionProvider = (id: Connection): Provider =>
  id === "gemini-secondary" ? "gemini-api" : id;
const PROVIDER_LABEL: Record<Connection, string> = {
  "gemini-secondary": "Gemini API（第2接続）",
  codex: "Codex",
  "claude-code": "Claude Code",
  "gemini-api": "Gemini API",
  antigravity: "Antigravity",
};
const ROLES: Role[] = ["lead", "implement", "test", "review", "custom"];
const CHILD_ROLES: Role[] = ["implement", "test", "review", "custom"];
const ROLE_LABEL: Record<Role, string> = {
  lead: "親（統括）",
  implement: "実装",
  test: "テスト",
  review: "レビュー",
  custom: "任意",
};
const TIER_LABEL: Record<Tier, string> = { low: "低", medium: "中", high: "高" };
const quotaText = (q?: number) => (q === undefined ? "利用枠の残りは不明" : `利用枠の残り ${q}%`);

/** Decision 2 の3段階自動振り分けで実際に割り当てた結果と残量。 */
function RoutingReport({ report }: { report: NonNullable<State["routing"]> }) {
  return (
    <section className="routing" aria-label="担当の割り当て（自動選択）">
      <table className="routing-table">
        <caption>担当の割り当て（自動選択）</caption>
        <thead>
          <tr>
            <th>#</th>
            <th>役割</th>
            <th>難易度</th>
            <th>階層</th>
            <th>担当AI</th>
            <th>推論レベル</th>
            <th>利用枠の残り</th>
            <th>理由</th>
          </tr>
        </thead>
        <tbody>
          {report.assignments.map((a) => (
            <tr key={a.agent}>
              <td>{a.agent}</td>
              <td>{ROLE_LABEL[a.role]}</td>
              <td className="num">{a.score.toFixed(2)}</td>
              <td>{TIER_LABEL[a.tier]}</td>
              <td className="mono">
                {a.connectionId} / {a.modelId}
              </td>
              <td>{a.effort ?? "公式既定"}</td>
              <td className="num">{quotaText(a.quota)}</td>
              <td>{a.reason}</td>
            </tr>
          ))}
        </tbody>
      </table>
      <small className="muted">
        自動選択の候補:{" "}
        {report.pool
          .map(
            (p) =>
              `${p.connectionId} / ${p.modelId}（${quotaText(p.quota)}${p.quota !== undefined && p.quota < 10 ? "・自動選択の対象外（残り10%未満）" : ""}）`,
          )
          .join("、")}
      </small>
    </section>
  );
}
const TERMINAL = new Set(["succeeded", "failed", "cancelled", "interrupted"]);
const POLL_MS = 1500;
const MAX_MEMBERS = 4;
const MAX_EVENTS_SHOWN = 500;
const DRAFT_KEY = "th2code.draft.v1";

/* ------------------------------------------------------------------ */
/* 下書き（配役・依頼文）                                              */
/* ------------------------------------------------------------------ */

type DraftMember = {
  role: Role;
  provider: Connection;
  modelId: string;
  modelHash?: string;
  effort?: Target["effort"];
  pathsText: string;
  seconds: number;
};
type BudgetFields = {
  maxRuns: string;
  maxTurns: string;
  maxSeconds: string;
  maxTokens: string;
  strict: boolean;
};
type Draft = { task: string; members: DraftMember[]; budget: BudgetFields };

function readBudget(fields: BudgetFields): Budget | string {
  const inRange = (s: string, max: number) => /^\d+$/.test(s) && Number(s) > 0 && Number(s) <= max;
  if (!inRange(fields.maxRuns, 8)) return "実行回数は1〜8の整数で指定してください。";
  if (!inRange(fields.maxTurns, 256)) return "合計ターン数は1〜256の整数で指定してください。";
  if (!inRange(fields.maxSeconds, 14400)) return "合計時間は1〜14400秒の整数で指定してください。";
  if ((fields.strict || fields.maxTokens !== "") && !inRange(fields.maxTokens, 1_000_000_000)) {
    return "トークン数は1〜10億の整数で指定してください。";
  }
  return {
    maxRuns: Number(fields.maxRuns),
    maxTurns: Number(fields.maxTurns),
    maxSeconds: Number(fields.maxSeconds),
    ...(fields.maxTokens ? { maxTokens: Number(fields.maxTokens), strict: fields.strict } : {}),
  };
}

const defaultDraft = (): Draft => ({
  task: "",
  budget: { maxRuns: "8", maxTurns: "256", maxSeconds: "14400", maxTokens: "", strict: false },
  members: [{ role: "lead", provider: "claude-code", modelId: "", pathsText: "", seconds: 600 }],
});

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null;
}

/** 保存値は外部入力として扱い、形が崩れていれば既定値へ戻す。 */
function loadDraft(): Draft {
  try {
    const raw = window.localStorage.getItem(DRAFT_KEY);
    if (!raw) return defaultDraft();
    const parsed: unknown = JSON.parse(raw);
    if (!isRecord(parsed) || !Array.isArray(parsed.members) || typeof parsed.task !== "string") {
      return defaultDraft();
    }
    const members: DraftMember[] = [];
    for (const m of parsed.members.slice(0, MAX_MEMBERS)) {
      if (!isRecord(m)) return defaultDraft();
      const role = m.role as Role;
      const provider = m.provider as Connection;
      if (
        !ROLES.includes(role) ||
        (provider !== "gemini-secondary" && !PROVIDERS.includes(provider))
      )
        return defaultDraft();
      members.push({
        role,
        provider,
        modelId: typeof m.modelId === "string" ? m.modelId : "",
        modelHash:
          typeof m.modelHash === "string" && /^[a-f0-9]{64}$/.test(m.modelHash)
            ? m.modelHash
            : undefined,
        pathsText: typeof m.pathsText === "string" ? m.pathsText : "",
        seconds: typeof m.seconds === "number" && m.seconds > 0 ? m.seconds : 600,
      });
    }
    if (members.length === 0) return defaultDraft();
    members[0] = { ...members[0], role: "lead" };
    const b = parsed.budget;
    const budget =
      isRecord(b) &&
      typeof b.maxRuns === "string" &&
      typeof b.maxSeconds === "string" &&
      typeof b.maxTokens === "string" &&
      typeof b.strict === "boolean"
        ? {
            maxRuns: b.maxRuns,
            maxTurns: typeof b.maxTurns === "string" ? b.maxTurns : "256",
            maxSeconds: b.maxSeconds,
            maxTokens: b.maxTokens,
            strict: b.strict,
          }
        : defaultDraft().budget;
    return { task: parsed.task, members, budget };
  } catch {
    return defaultDraft();
  }
}

async function modelHash(id: string) {
  const bytes = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(id));
  return Array.from(new Uint8Array(bytes), (b) => b.toString(16).padStart(2, "0")).join("");
}

// Legacy drafts may contain reflected credentials. Only restore from a fresh host list.
async function prepareDraft() {
  const draft = loadDraft();
  for (const m of draft.members) {
    if (!m.modelId) continue;
    m.modelHash = await modelHash(m.modelId);
    m.modelId = "";
  }
  saveDraft(draft);
  return draft;
}

function saveDraft(draft: Draft): void {
  try {
    window.localStorage.setItem(DRAFT_KEY, JSON.stringify({ ...draft, task: "" }));
  } catch {
    /* 保存失敗は致命的ではない */
  }
}

/* ------------------------------------------------------------------ */
/* プリセット                                                          */
/* ------------------------------------------------------------------ */

type Preset = {
  id: string;
  label: string;
  note: string;
  build: (models: State["models"] | undefined) => DraftMember[];
};

const firstModel = (models: State["models"] | undefined, p: Connection) => models?.[p]?.[0] ?? "";

function member(
  models: State["models"] | undefined,
  role: Role,
  provider: Provider,
  pathsText: string,
  seconds = 600,
): DraftMember {
  return { role, provider, modelId: firstModel(models, provider), pathsText, seconds };
}

function teamLedBy(lead: Provider, models: State["models"] | undefined): DraftMember[] {
  const others = PROVIDERS.filter((p) => p !== lead);
  const childRoles: [Role, string][] = [
    ["implement", "src/label.js"],
    ["test", "test/label.test.js"],
    ["review", "src/label.js\ntest/label.test.js"],
  ];
  return [
    member(models, "lead", lead, "src/label.js\ntest/label.test.js", 900),
    ...others.map((p, i) => member(models, childRoles[i][0], p, childRoles[i][1])),
  ];
}

const PRESETS: Preset[] = [
  {
    id: "solo",
    label: "単独実行",
    note: "親だけで実行",
    build: (m) => [member(m, "lead", "claude-code", "")],
  },
  ...PROVIDERS.map<Preset>((p) => ({
    id: `team-${p}`,
    label: `4者協働（親: ${PROVIDER_LABEL[p]}）`,
    note: "実装・テスト・レビューを他の3接続へ",
    build: (m) => teamLedBy(p, m),
  })),
];

/* ------------------------------------------------------------------ */
/* 小さなユーティリティ                                                */
/* ------------------------------------------------------------------ */

function focusField(id: string, block: ScrollLogicalPosition = "center") {
  const field =
    document.getElementById(id) ??
    (id.startsWith("probe-") ? document.getElementById("pane-connections") : null);
  if (field?.parentElement instanceof HTMLDetailsElement) field.parentElement.open = true;
  field?.focus();
  field?.scrollIntoView({ block });
}

const connectionFailure =
  /接続を確認|接続失敗|接続できません|ログイン|認証|unauthorized|invalid api key/i;

function messageOf(e: unknown): string {
  if (e instanceof Error) return e.message;
  if (typeof e === "string") return e;
  return "不明なエラーが発生しました";
}

type Tone = "success" | "error" | "warning";
function healthTone(health: string): Tone {
  const s = health.toLowerCase();
  if (
    /disconnect|not.?install|missing|expired|error|fail|denied|unauth|invalid|未導入|失効|切れ|不可|エラー|失敗|未接続/.test(
      s,
    )
  ) {
    return "error";
  }
  if (
    /^ok\b|ready|connected|healthy|available|authenticated|正常|接続済|利用可|ログイン済/.test(s)
  ) {
    return "success";
  }
  return "warning";
}

function parsePaths(text: string): string[] {
  return text
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line.length > 0);
}

function toMembers(members: DraftMember[]): Member[] {
  return members.map((m) => ({
    role: m.role,
    target: {
      provider: connectionProvider(m.provider),
      connectionId: m.provider,
      modelId: m.modelId,
      ...(m.effort ? { effort: m.effort } : {}),
    },
    paths: parsePaths(m.pathsText),
    seconds: m.seconds,
  }));
}

function validate(
  draft: Draft,
  project: string,
  models: State["models"] | undefined,
  available: readonly Connection[],
) {
  if (!project) return { id: "project", message: "プロジェクトを選択" };
  if (!draft.task.trim()) return { id: "task", message: "依頼内容を入力してください。" };
  const leadPaths = new Set(parsePaths(draft.members[0].pathsText));
  for (const [i, m] of draft.members.entries()) {
    const name = `#${i} ${ROLE_LABEL[m.role]}`;
    if (i > 0 && parsePaths(m.pathsText).some((path) => !leadPaths.has(path))) {
      return { id: "paths-0", message: "親の参照範囲に子の対象ファイルを含めてください。" };
    }
    if (!m.modelId || (models && !models[m.provider]?.includes(m.modelId))) {
      if (!available.includes(m.provider))
        return {
          id: `provider-${i}`,
          message: `${name}: 利用できるプロバイダーを選択してください。`,
        };
      return models?.[m.provider]?.length
        ? { id: `model-${i}`, message: `${name}: モデルを選択してください。` }
        : {
            id: `probe-${m.provider}`,
            message: `${name}: ${PROVIDER_LABEL[m.provider]} の「再確認」でモデルを取得してください。`,
          };
    }
    if (["implement", "test"].includes(m.role) && parsePaths(m.pathsText).length === 0) {
      return {
        id: `paths-${i}`,
        message: `${name}: 書き込み可能なパスを1つ以上指定してください。`,
      };
    }
    if (!Number.isInteger(m.seconds) || m.seconds < 10 || m.seconds > 1800) {
      return {
        id: `seconds-${i}`,
        message: `${name}: 制限時間は10〜1800秒の整数で指定してください。`,
      };
    }
  }
}

const timeFormat = new Intl.DateTimeFormat("ja-JP", {
  hour: "2-digit",
  minute: "2-digit",
  second: "2-digit",
});

/** IME 変換中の Enter を送信と誤認しないための判定。 */
function useIme() {
  const composing = useRef(false);
  return {
    imeProps: {
      onCompositionStart: () => {
        composing.current = true;
      },
      onCompositionEnd: () => {
        composing.current = false;
      },
    },
    isSubmit(e: KeyboardEvent, withModifier: boolean): boolean {
      if (e.key !== "Enter" || e.repeat || e.altKey || e.shiftKey || e.defaultPrevented)
        return false;
      if (composing.current || e.nativeEvent.isComposing || e.keyCode === 229) return false;
      return withModifier ? e.metaKey !== e.ctrlKey : !e.metaKey && !e.ctrlKey;
    },
  };
}

function getBridge(): Bridge {
  const bridge = window.th2;
  if (!bridge)
    throw new Error(
      "デスクトップブリッジ（window.th2）に接続できません。アプリ経由で起動してください。",
    );
  return bridge;
}

/* ------------------------------------------------------------------ */
/* アプリ本体                                                          */
/* ------------------------------------------------------------------ */

function App({ initialDraft }: { initialDraft: Draft }) {
  useAppearance();
  const [page, setPage] = useState<SettingsPage | null>(null);
  function navigate(id: string) {
    if (id === "task" || id === "project") {
      setPage(null);
      setSelectedSessionId(null);
      setSelectedAgent(null);
    } else {
      setPage(
        id === "budget"
          ? "budget"
          : id === "decision"
            ? "routing"
            : id.startsWith("probe-") || id === "pane-connections"
              ? "providers"
              : "team",
      );
    }
    requestAnimationFrame(() => focusField(id));
  }
  const [state, setState] = useState<State | null>(null);
  const [pollError, setPollError] = useState<string | null>(null);
  const [actionError, setActionError] = useState<{ message: string; field?: string } | null>(null);
  const [updatedAt, setUpdatedAt] = useState<number | null>(null);
  const [busy, setBusy] = useState<ReadonlySet<string>>(new Set());
  const commandVersion = useRef(0);
  const inflight = useRef(new Set<string>());

  const [draft, setDraft] = useState<Draft>(initialDraft);
  const [attempted, setAttempted] = useState(false);
  const [selectedSessionId, setSelectedSessionId] = useState<string | null>(null);
  const [selectedAgent, setSelectedAgent] = useState<number | null>(null);
  const [drafts, setDrafts] = useState<Record<string, string>>({});
  const draftKey = selectedSessionId + "/" + (selectedAgent ?? 0);
  const followText = drafts[draftKey] ?? "";
  const setFollowText = (value: string) => setDrafts((old) => ({ ...old, [draftKey]: value }));

  const [enabled, setEnabled] = useState(false);
  const [light, setLight] = useState("");
  const [autoOn, setAutoOn] = useState(false);
  const [pool, setPool] = useState<string[]>([]);
  const [docs, setDocs] = useState("");
  const [media, setMedia] = useState(false);
  const [voiceBusy, setVoiceBusy] = useState(false);

  const [pcTool, setPcTool] = useState("localdive");
  const [pcTask, setPcTask] = useState("");
  const pcActive = ["選択中", "操作確認中", "試行中", "実行中", "停止中"].includes(
    state?.desktop ?? "",
  );
  const optIn = {
    freefall: state?.desktopOptIn?.freefall === true,
    localdive: state?.desktopOptIn?.localdive === true,
  };
  useEffect(() => {
    setEnabled(false);
    setLight("");
    setAutoOn(false);
    setPool([]);
    setDocs("");
    setMedia(false);
    setPcTask("");
  }, [state?.project]);
  const taskIme = useIme();
  const followIme = useIme();

  /* ---- コマンド送信（同一キーの二重実行を拒否） ---- */
  const run = useCallback(
    async (key: string, cmd: Command, connectionId?: string): Promise<State | undefined> => {
      if (inflight.current.has(key)) return;
      inflight.current.add(key);
      setBusy(new Set(inflight.current));
      try {
        const next = await getBridge().send(cmd);
        commandVersion.current++;
        setState(next);
        setActionError(null);
        setUpdatedAt(Date.now());
        return next;
      } catch (e) {
        const message = messageOf(e);
        const field = /予算|トークン上限/.test(message)
          ? "budget"
          : connectionFailure.test(message)
            ? connectionId
              ? `probe-${connectionId}`
              : "pane-connections"
            : undefined;
        setActionError({ message, field });
        return;
      } finally {
        inflight.current.delete(key);
        setBusy(new Set(inflight.current));
      }
    },
    [],
  );

  /* ---- 状態ポーリング ---- */
  useEffect(() => {
    let alive = true;
    let timer: number | undefined;
    const tick = async () => {
      if (!inflight.current.has("poll")) {
        inflight.current.add("poll");
        try {
          const version = commandVersion.current;
          const next = await getBridge().send({ type: "state" });
          if (alive && version === commandVersion.current) {
            setState(next);
            setPollError(null);
            setUpdatedAt(Date.now());
          }
        } catch (e) {
          if (alive) setPollError(`状態の取得に失敗しました: ${messageOf(e)}`);
        } finally {
          inflight.current.delete("poll");
        }
      }
      if (alive) timer = window.setTimeout(tick, POLL_MS);
    };
    void tick();
    return () => {
      alive = false;
      if (timer !== undefined) window.clearTimeout(timer);
    };
  }, []);

  /* ---- 下書きの保存と、モデル未選択の自動補完 ---- */
  useEffect(() => saveDraft(draft), [draft]);

  useEffect(() => {
    if (!state) return;
    setDraft((d) => {
      let changed = false;
      const members = d.members.map((m) => {
        if (m.effort && !state.efforts?.[m.provider]?.[m.modelId]?.includes(m.effort)) {
          changed = true;
          return { ...m, effort: undefined };
        }
        if (m.modelId || m.modelHash) return m;
        const first = firstModel(state.models, m.provider);
        if (!first) return m;
        changed = true;
        return { ...m, modelId: first };
      });
      return changed ? { ...d, members } : d;
    });
  }, [state]);

  // Polling replaces state on every tick. Only hash candidates for unresolved drafts.
  const modelList = JSON.stringify(state?.models ?? {});
  useEffect(() => {
    const pending = new Set(
      draft.members.filter((m) => m.modelHash && !m.modelId).map((m) => m.provider),
    );
    if (!pending.size) return;
    const candidates: State["models"] = JSON.parse(modelList);
    let cancelled = false;
    for (const provider of pending) {
      const models = candidates[provider] ?? [];
      if (!models.length) continue;
      void Promise.all(models.map(async (id) => [await modelHash(id), id] as const))
        .then((entries) => {
          if (cancelled) return;
          const matches = new Map(entries);
          setDraft((d) => {
            let changed = false;
            const members = d.members.map((m) => {
              if (m.provider !== provider || !m.modelHash || m.modelId) return m;
              const id = matches.get(m.modelHash);
              if (!id) return m;
              changed = true;
              return { ...m, modelId: id, modelHash: undefined };
            });
            return changed ? { ...d, members } : d;
          });
        })
        .catch(() => {
          if (!cancelled)
            setActionError({ message: "保存したモデルを確認できません。選び直してください。" });
        });
    }
    return () => {
      cancelled = true;
    };
  }, [modelList, draft.members]);

  /* ---- 選択セッションの整合 ---- */
  const sessions = state?.sessions ?? [];
  useEffect(() => {
    if (selectedSessionId !== null && !sessions.some((s) => s.id === selectedSessionId)) {
      setSelectedSessionId(null);
      setSelectedAgent(null);
    }
  }, [sessions, selectedSessionId, setSelectedSessionId, setSelectedAgent]);

  const session = sessions.find((s) => s.id === selectedSessionId) ?? null;

  const sessionEvents = useMemo(() => {
    if (!state || !session) return [] as AgentEvent[];
    return state.events
      .filter(
        (e) => e.sessionId === session.id && (selectedAgent === null || e.agent === selectedAgent),
      )
      .sort((a, b) => a.seq - b.seq)
      .slice(-MAX_EVENTS_SHOWN);
  }, [state, session, selectedAgent]);

  /* ---- ドラフト編集 ---- */
  const updateMember = (index: number, patch: Partial<DraftMember>) =>
    setDraft((d) => ({
      ...d,
      members: d.members.map((m, i) => (i === index ? { ...m, ...patch } : m)),
    }));

  const connections: Connection[] = state?.models["gemini-secondary"]
    ? [...PROVIDERS, "gemini-secondary"]
    : PROVIDERS;
  const showConnectionId = (id: Connection) =>
    connections.some(
      (other) => other !== id && connectionProvider(other) === connectionProvider(id),
    );
  const lightConnections = connections.filter((c) => c !== "antigravity" || state?.agyRunnable);
  const changeProvider = (index: number, provider: Connection) =>
    updateMember(index, {
      provider,
      effort: undefined,
      modelHash: undefined,
      modelId: firstModel(state?.models, provider),
    });

  const addMember = () =>
    setDraft((d) =>
      d.members.length >= MAX_MEMBERS
        ? d
        : {
            ...d,
            members: [
              ...d.members,
              {
                role: "implement",
                provider: "claude-code",
                modelId: firstModel(state?.models, "claude-code"),
                pathsText: "",
                seconds: 600,
              },
            ],
          },
    );

  const removeMember = (index: number) =>
    setDraft((d) => (index === 0 ? d : { ...d, members: d.members.filter((_, i) => i !== index) }));

  const applyPreset = (preset: Preset) => {
    setDraft((d) => ({ ...d, members: preset.build(state?.models) }));
    setAttempted(false);
  };

  /* ---- 実行開始 ---- */
  const budget = readBudget(draft.budget);
  const updateBudget = (patch: Partial<BudgetFields>) =>
    setDraft((d) => ({ ...d, budget: { ...d.budget, ...patch } }));
  const documents = docs
    .split(/^---$/m)
    .map((s) => s.trim())
    .filter(Boolean);
  const alternatives = lightConnections.flatMap((c) =>
    (state?.models[c] ?? []).map((modelId) => ({
      connectionId: c,
      provider: connectionProvider(c),
      modelId,
    })),
  );
  const alternate = autoOn
    ? undefined
    : alternatives.find((t) => JSON.stringify([t.connectionId, t.modelId]) === light);
  // 確認済みの候補のうち、利用者がこの依頼で明示的に選んだものだけを送る。
  const auto: Target[] = autoOn
    ? alternatives.filter((t) => pool.includes(JSON.stringify([t.connectionId, t.modelId])))
    : [];
  const decisionProblem = () => {
    if (!enabled) return;
    if (
      autoOn &&
      (!auto.length ||
        auto.length !== pool.length ||
        (media && !auto.some((t) => t.connectionId === "gemini-api")))
    ) {
      return "確認済みの候補を1件以上選んでください。添付時は Gemini 第1接続も必要です。";
    }
    if (documents.length > 8 || documents.some((d) => d.length > 8000)) {
      return "資料を8件以内、各8000文字以内にしてください。";
    }
    if (light && !alternate && !autoOn) return "確認済みの軽量モデルを選び直してください。";
    if (!light && !autoOn && !media && !documents.length)
      return "軽量モデル、資料、添付のいずれかを指定するか、判定をオフにしてください。";
  };
  const decisionError = decisionProblem();
  const levelsFor = (m: DraftMember) =>
    (["low", "medium", "high"] as const).filter(
      (level) =>
        (level !== "medium" || m.provider === "codex") &&
        (m.provider !== "antigravity" || state?.agyRunnable) &&
        state?.efforts?.[m.provider]?.[m.modelId]?.includes(level),
    );
  const problem =
    validate(draft, state?.project ?? "", state?.models, connections) ??
    (typeof budget === "string"
      ? { id: "budget", message: budget }
      : decisionError
        ? { id: "decision", message: decisionError }
        : undefined);
  const guidance = (id: string) =>
    problem?.id === id ? (page ? "settings-guide" : "start-guide") : undefined;
  const start = async () => {
    if (voiceBusy) return;
    if (problem || typeof budget === "string") {
      setAttempted(true);
      if (problem) navigate(problem.id);
      return;
    }
    setAttempted(false);
    setEnabled(false);
    setAutoOn(false);
    setPool([]);
    const ok = await run("start", {
      type: "start",
      budget,
      ...(enabled
        ? {
            decision: {
              ...(alternate ? { light: alternate } : {}),
              ...(auto.length ? { auto } : {}),
              documents,
              media,
            },
          }
        : {}),
      members: toMembers(draft.members),
      task: draft.task.trim(),
    });
    if (ok) {
      setDocs("");
      setMedia(false);
      setLight("");
      setSelectedAgent(null);
      setSelectedSessionId(ok.sessions[0]?.id ?? null);
      setDraft((current) => (current.task === draft.task ? { ...current, task: "" } : current));
    }
  };

  const sendFollow = async () => {
    const text = followText.trim();
    if (!session || text === "") return;
    if (typeof budget === "string") {
      setActionError({ message: budget, field: "budget" });
      return;
    }
    const agent = selectedAgent ?? 0;
    const ok = await run(
      `follow:${session.id}:${agent}`,
      { type: "follow", budget, sessionId: session.id, agent, text },
      session.members[agent]?.target.connectionId,
    );
    if (ok) setFollowText("");
  };

  const forgeOn = !!state && state.forge !== "無効";
  const error = actionError?.message ?? pollError;
  const recoveryField = actionError?.field;
  const failure =
    session?.status === "failed"
      ? state?.events.findLast(
          (e) =>
            e.sessionId === session.id &&
            (e.kind === "failed" || e.kind === "error") &&
            connectionFailure.test(e.text),
        )
      : undefined;
  const failedConnection = failure && session?.members[failure.agent]?.target.connectionId;
  const connected = state !== null && pollError === null;

  const lead = draft.members[0];
  const levels = levelsFor(lead);
  const probeConnection = (connectionId: Connection) => {
    if (!connections.includes(connectionId)) return;
    void run("probe:" + connectionId, {
      type: "probe",
      provider: connectionProvider(connectionId),
      connectionId,
    });
  };
  const leadModels = state?.models[lead.provider] ?? [];
  const project = state?.project ?? "";
  const selectProject = async () => {
    const next = await run("project", { type: "project" });
    if (next?.project && next.project !== project) navigate("task");
  };
  const stopDesktop = pcActive && (
    <Button
      size="sm"
      variant="destructive"
      onClick={() => void run("stopDesktop", { type: "stopDesktop" })}
    >
      PC操作を停止
    </Button>
  );
  const stopDecision = state?.decision === "判定中" && (
    <Button
      size="sm"
      variant="destructive"
      onClick={() => void run("stopDecision", { type: "stopDecision" })}
    >
      判定を停止
    </Button>
  );
  const errors = error !== null && (
    <div
      className="flex flex-wrap items-center gap-2 bg-destructive/10 p-2 text-sm text-destructive break-all"
      role="alert"
    >
      <span>{error}</span>
      {recoveryField && (
        <Button variant="outline" size="sm" onClick={() => navigate(recoveryField)}>
          {recoveryField === "budget" ? "予算を見直す" : "接続欄へ"}
        </Button>
      )}
      <Button
        variant="ghost"
        size="sm"
        onClick={() => setActionError(null)}
        hidden={actionError === null}
      >
        閉じる
      </Button>
    </div>
  );
  const approvals = (
    <div className="th2-requests mx-auto max-h-[35vh] w-full max-w-(--chat-content-max-width) shrink-0 overflow-y-auto">
      <ApprovalList
        asks={state?.asks ?? []}
        sessions={sessions}
        busy={busy}
        onReply={(ask, option) =>
          void run(`reply:${ask.id}`, { type: "reply", id: ask.id, option })
        }
      />
      {state?.retries.map((card) => (
        <div key={card.id} className="stack" role="alert">
          <strong>
            {describeAgent(
              sessions.find((s) => s.id === card.sessionId),
              card.agent,
            )}{" "}
            の実行に失敗しました
          </strong>
          <span>
            60秒以内に選択してください。同じ接続先へ再送すると追加料金が発生する場合があります。
          </span>
          {[true, false].map((retry) => (
            <Button
              key={String(retry)}
              variant="outline"
              size="sm"
              disabled={busy.has(card.id)}
              onClick={() => void run(card.id, { type: "retry", id: card.id, retry })}
            >
              {retry ? "この子だけ再試行" : "再試行しない"}
            </Button>
          ))}
        </div>
      ))}
    </div>
  );
  const active = sessions.find((item) => !TERMINAL.has(item.status));
  const stopRun = active && (
    <Button
      variant="destructive"
      size="sm"
      title={active.task}
      aria-description={active.task}
      disabled={busy.has(`stop:${active.id}:0`)}
      onClick={() =>
        void run(`stop:${active.id}:0`, { type: "stop", sessionId: active.id, agent: 0 })
      }
    >
      全体を停止
    </Button>
  );
  const actions = (
    <>
      {session && (
        <>
          <div id="thread-tools" className="flex items-center gap-1" />
          <ThreadDetails
            session={session}
            selectedAgent={selectedAgent}
            onSelectAgent={setSelectedAgent}
          />
        </>
      )}
      <span
        className="hidden text-xs text-muted-foreground lg:inline"
        title={updatedAt ? "最終更新 " + timeFormat.format(updatedAt) : undefined}
      >
        {connected ? "ホスト接続中" : state ? "再接続待ち" : "接続待ち"}
      </span>
      {stopDesktop}
      {stopDecision}
      {!!state?.asks.length && (
        <Button
          size="compact"
          variant="warning-outline"
          onClick={() => focusField("approval-list", "start")}
        >
          承認待ち {state.asks.length}件
        </Button>
      )}
      {stopRun}
      {session?.status === "failed" && (
        <Button
          variant="outline"
          size="sm"
          onClick={() => {
            if (!failedConnection)
              setDraft((current) => (current.task ? current : { ...current, task: session.task }));
            navigate(failedConnection ? `probe-${failedConnection}` : "task");
          }}
        >
          {failedConnection ? "接続欄へ" : "依頼欄へ戻る"}
        </Button>
      )}
    </>
  );
  const notices = (
    <>
      {errors}
      {stopDesktop}
      {stopDecision}
      {stopRun}
      {approvals}
      {problem && (attempted || !["project", "task"].includes(problem.id)) && (
        <button
          type="button"
          id="settings-guide"
          className="cursor-pointer text-left text-sm text-muted-foreground hover:underline"
          onClick={() => navigate(problem.id)}
        >
          {problem.message}
        </button>
      )}
    </>
  );
  return (
    <>
      <Workspace
        sessions={sessions}
        selectedId={selectedSessionId}
        project={project}
        onSelect={(id: string) => {
          setSelectedSessionId(id);
          setSelectedAgent(null);
        }}
        onNew={() => navigate("task")}
        onProject={selectProject}
        onSettings={() => setPage("providers")}
        onTools={() => setPage("desktop")}
        actions={actions}
      >
        {!page && errors}
        {session ? (
          <ReviewPanels key={session.id} sessionId={session.id} events={sessionEvents}>
            <SessionView
              session={session}
              events={sessionEvents}
              selectedAgent={selectedAgent}
              onSelectAgent={setSelectedAgent}
              busy={busy}
              onStop={(agent: number) =>
                void run(`stop:${session.id}:${agent}`, {
                  type: "stop",
                  sessionId: session.id,
                  agent,
                })
              }
              followText={followText}
              onFollowText={setFollowText}
              onFollow={() => void sendFollow()}
              followIme={followIme}
            >
              {!page && approvals}
            </SessionView>
          </ReviewPanels>
        ) : (
          <>
            {!page && approvals}
            <ChatComposer
              project={project}
              onProject={selectProject}
              picking={busy.has("project")}
              onTools={() => setPage("team")}
              starting={busy.has("start")}
              recording={voiceBusy}
              onStart={() => void start()}
              probing={!connections.includes(lead.provider) || busy.has("probe:" + lead.provider)}
              onProbe={() => probeConnection(lead.provider)}
              controls={
                <ProviderModelPicker
                  connections={connections}
                  labels={PROVIDER_LABEL}
                  provider={lead.provider}
                  modelId={lead.modelId}
                  modelsFor={(connection) =>
                    connection === lead.provider ? leadModels : (state?.models[connection] ?? [])
                  }
                  probing={(connection) => busy.has("probe:" + connection)}
                  onProbe={probeConnection}
                  onSelect={(provider, modelId) =>
                    updateMember(0, { provider, modelId, modelHash: undefined, effort: undefined })
                  }
                  levels={levels}
                  tierLabels={TIER_LABEL}
                  effort={lead.effort}
                  effortDisabled={enabled && (!!light || autoOn)}
                  onEffort={(effort) => updateMember(0, { effort })}
                />
              }
              context={
                <>
                  <Button size="xs" variant="ghost-muted" onClick={() => setPage("team")}>
                    担当AI {draft.members.length}人
                  </Button>
                  {enabled && (
                    <Button size="xs" variant="warning-outline" onClick={() => setPage("routing")}>
                      Google 判定{autoOn && "・自動選択"}
                    </Button>
                  )}
                  {forgeOn && (
                    <Button size="xs" variant="ghost-muted" onClick={() => setPage("forge")}>
                      Forge Harness
                    </Button>
                  )}
                </>
              }
              guide={
                <div
                  id="start-guide"
                  role="status"
                  className={cn(
                    "px-2 pt-1 text-xs text-muted-foreground",
                    attempted && problem && "text-destructive",
                  )}
                >
                  {problem && (attempted || !["project", "task"].includes(problem.id)) && (
                    <button
                      type="button"
                      className="cursor-pointer text-left hover:underline"
                      onClick={() => navigate(problem.id)}
                    >
                      {attempted && "要確認　"}
                      {problem.message}
                    </button>
                  )}
                </div>
              }
              voice={
                <VoiceInput
                  key={state?.project}
                  label="依頼内容"
                  value={draft.task}
                  update={(task) => setDraft((d) => ({ ...d, task }))}
                  disabled={voiceBusy || busy.has("start")}
                  lock={setVoiceBusy}
                />
              }
            >
              <textarea
                aria-label="依頼内容"
                rows={2}
                className="block field-sizing-content min-h-14 max-h-[36vh] w-full resize-none bg-transparent text-base leading-6 outline-none placeholder:text-muted-foreground sm:text-sm"
                id="task"
                aria-describedby={guidance("task")}
                value={draft.task}
                placeholder="例: label.js の不具合を直し、テストを追加してください。"
                onChange={(e) => setDraft((d) => ({ ...d, task: e.target.value }))}
                {...taskIme.imeProps}
                onKeyDown={(e) => {
                  if (taskIme.isSubmit(e, false) || taskIme.isSubmit(e, true)) {
                    e.preventDefault();
                    void start();
                  }
                }}
              />
            </ChatComposer>
          </>
        )}
      </Workspace>
      {page && (
        <Settings
          page={page}
          onPage={setPage}
          onClose={() => setPage(null)}
          providers={
            page === "providers" && (
              <div className="th2-options stack">
                {notices}
                <h2 id="pane-connections" tabIndex={-1}>
                  プロバイダー接続
                </h2>
                {connections.map((p) => {
                  const health = state?.health?.[p] ?? "未確認";
                  const models = state?.models?.[p] ?? [];
                  return (
                    <article key={p} className="card conn">
                      <div className="conn-top">
                        <strong title={`connectionId: ${p}`}>{PROVIDER_LABEL[p]}</strong>
                        <Badge variant={healthTone(health)}>{health}</Badge>
                      </div>
                      <div className="muted mono small" hidden={!showConnectionId(p)}>
                        connectionId: {p}
                      </div>
                      {p === "antigravity" && state?.agyRunnable && (
                        <small>
                          公式 CLI
                          の標準権限（default）で実行します。ファイルや端末を操作できるため、信頼できるプロジェクトで使用してください。
                        </small>
                      )}
                      <div className="muted small">
                        モデル {models.length} 件
                        {models.length > 0
                          ? `（${models.slice(0, 2).join("、")}${models.length > 2 ? " ほか" : ""}）`
                          : ""}
                      </div>
                      <div className="row gap">
                        <Button
                          variant="outline"
                          size="sm"
                          id={`probe-${p}`}
                          aria-describedby={guidance(`probe-${p}`)}
                          disabled={busy.has(`probe:${p}`)}
                          onClick={() =>
                            void run(`probe:${p}`, {
                              type: "probe",
                              provider: connectionProvider(p),
                              connectionId: p,
                            })
                          }
                        >
                          {busy.has(`probe:${p}`) ? "確認中…" : "再確認"}
                        </Button>
                        <Button
                          variant="ghost"
                          size="sm"
                          disabled={busy.has(`disconnect:${p}`)}
                          onClick={() =>
                            void run(`disconnect:${p}`, {
                              type: "disconnect",
                              provider: connectionProvider(p),
                              connectionId: p,
                            })
                          }
                        >
                          切断
                        </Button>
                      </div>
                    </article>
                  );
                })}
              </div>
            )
          }
          team={
            page === "team" && (
              <div className="th2-options stack">
                {notices}
                <h2 id="pane-team">担当AIと依頼</h2>
                <span className="muted">#0 が親、以降が子</span>
                <fieldset className="presets" aria-label="プリセット">
                  {PRESETS.map((preset) => (
                    <Button
                      key={preset.id}
                      variant="outline"
                      size="sm"
                      title={preset.note}
                      onClick={() => applyPreset(preset)}
                    >
                      {preset.label}
                    </Button>
                  ))}
                </fieldset>

                {draft.members.map((m, i) => {
                  const models = state?.models?.[m.provider] ?? [];
                  const modelMissing =
                    !!m.modelHash || (m.modelId !== "" && !models.includes(m.modelId));
                  const levels = levelsFor(m);
                  return (
                    <article key={i} className="card member">
                      <div className="member-head">
                        <span className="index">#{i}</span>
                        {i === 0 ? (
                          <span className="role-fixed">{ROLE_LABEL.lead}</span>
                        ) : (
                          <select
                            aria-label={`#${i} の役割`}
                            value={m.role}
                            onChange={(e) => updateMember(i, { role: e.target.value as Role })}
                          >
                            {CHILD_ROLES.map((r) => (
                              <option key={r} value={r}>
                                {ROLE_LABEL[r]}
                              </option>
                            ))}
                          </select>
                        )}
                        <span className="spacer" />
                        {i > 0 && (
                          <Button
                            variant="ghost"
                            size="sm"
                            onClick={() => removeMember(i)}
                            aria-label={`#${i} を外す`}
                          >
                            外す
                          </Button>
                        )}
                      </div>

                      <div className="grid2">
                        <label className="field">
                          <span>プロバイダー</span>
                          <select
                            id={`provider-${i}`}
                            aria-describedby={guidance(`provider-${i}`)}
                            title={`connectionId: ${m.provider}`}
                            value={connections.includes(m.provider) ? m.provider : ""}
                            onChange={(e) => changeProvider(i, e.target.value as Connection)}
                          >
                            {!connections.includes(m.provider) && (
                              <option disabled value="">
                                保存した接続は利用不可
                              </option>
                            )}
                            {connections.map((p) => (
                              <option key={p} value={p}>
                                {PROVIDER_LABEL[p]}
                              </option>
                            ))}
                          </select>
                          <small className="mono muted" hidden={!showConnectionId(m.provider)}>
                            connectionId: {m.provider}
                          </small>
                        </label>

                        <label className="field">
                          <span>モデル</span>
                          <select
                            id={`model-${i}`}
                            aria-describedby={guidance(`model-${i}`)}
                            value={modelMissing ? "" : m.modelId}
                            aria-invalid={modelMissing || undefined}
                            onChange={(e) =>
                              updateMember(i, {
                                modelId: e.target.value,
                                modelHash: undefined,
                                effort: undefined,
                              })
                            }
                          >
                            <option value="">
                              {modelMissing
                                ? "保存したモデルは未確認または利用不可"
                                : models.length === 0
                                  ? "（取得できません）"
                                  : "選択…"}
                            </option>
                            {models.map((id) => (
                              <option key={id} value={id}>
                                {id}
                              </option>
                            ))}
                          </select>
                          <small className="muted">
                            状態: {state?.health?.[m.provider] ?? "未確認"}
                          </small>
                        </label>
                      </div>

                      {levels.length > 0 && (
                        <label className="field">
                          <span>推論レベル</span>
                          <select
                            aria-label={`#${i} の推論レベル`}
                            disabled={
                              !levels.length || (enabled && ((i === 0 && !!light) || autoOn))
                            }
                            value={m.effort ?? ""}
                            onChange={(e) =>
                              updateMember(i, {
                                effort: levels.find((level) => level === e.target.value),
                              })
                            }
                          >
                            <option value="">公式既定</option>
                            {levels.map((level) => (
                              <option key={level} value={level}>
                                {level}
                              </option>
                            ))}
                          </select>
                          {enabled && ((i === 0 && light) || autoOn) && (
                            <small>実行開始時に推論レベルを自動選択します。</small>
                          )}
                        </label>
                      )}

                      <div className="grid2">
                        <label htmlFor={`paths-${i}`} className="field field-wide">
                          <span>
                            {["implement", "test"].includes(m.role) ? "変更対象" : "参照対象"}
                            パス（1行に1つ）
                          </span>
                          <Textarea
                            rows={2}
                            id={`paths-${i}`}
                            aria-describedby={guidance(`paths-${i}`)}
                            value={m.pathsText}
                            placeholder={
                              i === 0 ? "子の対象もすべて含める" : "src/label.js\nREADME.md"
                            }
                            spellCheck={false}
                            onChange={(e) => updateMember(i, { pathsText: e.target.value })}
                          />
                        </label>
                        <label htmlFor={`seconds-${i}`} className="field">
                          <span>制限時間（秒）</span>
                          <Input
                            type="number"
                            id={`seconds-${i}`}
                            aria-describedby={guidance(`seconds-${i}`)}
                            value={m.seconds}
                            min={10}
                            step={10}
                            onValueChange={(v) => updateMember(i, { seconds: Number(v) })}
                          />
                        </label>
                      </div>
                    </article>
                  );
                })}

                <Button
                  variant="outline"
                  disabled={draft.members.length >= MAX_MEMBERS}
                  onClick={addMember}
                >
                  ＋ 子を追加
                </Button>
              </div>
            )
          }
          budget={
            page === "budget" && (
              <div className="th2-options stack">
                {notices}
                <details open className="budget">
                  <summary
                    id="budget"
                    aria-describedby={guidance("budget")}
                    aria-label="依頼ごとの予算"
                  >
                    依頼ごとの予算　
                    {typeof budget === "string"
                      ? "要確認"
                      : `${budget.maxRuns}回・${budget.maxTurns}ターン・計${budget.maxSeconds}秒${budget.maxTokens ? "・" + budget.maxTokens + "トークン" + (budget.strict ? "（厳格）" : "（監視）") : ""}`}
                  </summary>
                  <div className="stack">
                    <div className="grid2">
                      <label htmlFor="runs" className="field">
                        <span>実行回数（1〜8）</span>
                        <Input
                          id="runs"
                          aria-label="実行回数"
                          type="number"
                          min={1}
                          max={8}
                          step={1}
                          value={draft.budget.maxRuns}
                          onValueChange={(maxRuns) => updateBudget({ maxRuns })}
                        />
                      </label>
                      <label htmlFor="duration" className="field">
                        <span>合計時間（1〜14400秒）</span>
                        <Input
                          id="duration"
                          aria-label="合計時間（秒）"
                          type="number"
                          min={1}
                          max={14400}
                          step={1}
                          value={draft.budget.maxSeconds}
                          onValueChange={(maxSeconds) => updateBudget({ maxSeconds })}
                        />
                      </label>
                    </div>
                    <small className="muted">
                      親の計画・まとめ、各子の実行、再試行をそれぞれ1回と数え、各担当の制限時間を合算して予約します。追加質問には毎回この予算を新たに適用します。
                    </small>
                    <label htmlFor="turns" className="field">
                      <span>合計ターン数（1〜256）</span>
                      <Input
                        id="turns"
                        aria-label="合計ターン数"
                        type="number"
                        min={1}
                        max={256}
                        step={1}
                        value={draft.budget.maxTurns}
                        onValueChange={(maxTurns) => updateBudget({ maxTurns })}
                      />
                    </label>
                    <small className="muted">
                      各実行の最初の依頼と、Gemini のツール利用後の追加依頼を数えます。CLI
                      内部の推論は対象外です。
                    </small>
                    <label htmlFor="tokens" className="field">
                      <span>合計トークン数（任意）</span>
                      <Input
                        id="tokens"
                        aria-label="合計トークン数"
                        inputMode="numeric"
                        placeholder="指定なし"
                        value={draft.budget.maxTokens}
                        onValueChange={(maxTokens) => updateBudget({ maxTokens })}
                      />
                    </label>
                    <label>
                      <input
                        type="checkbox"
                        checked={draft.budget.strict}
                        onChange={(e) => updateBudget({ strict: e.target.checked })}
                      />{" "}
                      トークン上限の保証を必須にする
                    </label>
                    <small className="muted">
                      {draft.budget.strict
                        ? "上限を保証できない接続先がある場合は開始しません。"
                        : "数値を指定すると使用量の報告が上限に達した場合や使用量が不明な場合に後続の実行を止めます。実行中に上限を超えることがあります。"}
                    </small>
                  </div>
                </details>
                {typeof budget === "string" && (
                  <div className="banner banner-warn" role="alert">
                    {budget}
                  </div>
                )}
              </div>
            )
          }
          routing={
            page === "routing" && (
              <div className="th2-options stack">
                {notices}
                <details open className="budget">
                  <summary id="decision" aria-describedby={guidance("decision")}>
                    Gemini Decision 2 ・ {enabled ? "今回のみ使用" : "オフ"}
                  </summary>
                  <div className="stack">
                    <small>
                      実行開始時に依頼文と指定した資料候補・添付を Google に送信します。判定の API
                      料金は実行予算の集計外です。採用した資料は親にも渡します。
                    </small>
                    <label>
                      <input
                        type="checkbox"
                        checked={enabled}
                        onChange={(e) => setEnabled(e.target.checked)}
                      />{" "}
                      今回の判定のために Google への送信に同意する
                    </label>
                    {enabled && (
                      <>
                        <label>
                          <input
                            type="checkbox"
                            checked={autoOn}
                            onChange={(e) => {
                              setAutoOn(e.target.checked);
                              setLight("");
                              if (!e.target.checked) setPool([]);
                            }}
                          />{" "}
                          担当を自動選択（親と各子）
                        </label>
                        <small>
                          実行開始時に役割ごとの難易度を3段階で判定し、候補から担当AIを選びます。この判定では依頼文と役割の説明だけを
                          Google
                          に送ります。選んだ候補は今回の実行にのみ使い、開始時に選択を解除します。
                        </small>
                        {autoOn &&
                          (() => {
                            const options = lightConnections.flatMap((c) =>
                              (state?.models[c] ?? []).map((id) => ({
                                c,
                                id,
                                key: JSON.stringify([c, id]),
                              })),
                            );
                            const tierText = (id: string) => {
                              const t = modelTiers(id);
                              return t.length ? t.map((v) => TIER_LABEL[v]).join("/") : "階層不明";
                            };
                            return (
                              <fieldset className="auto-pool">
                                <legend>自動選択の候補（今回のみ・確認済みのモデル）</legend>
                                {options.length === 0 && (
                                  <small className="muted">
                                    接続の「再確認」でモデルを取得してください。
                                  </small>
                                )}
                                {options.map((o) => (
                                  <label key={o.key} className="auto-option">
                                    <input
                                      type="checkbox"
                                      checked={pool.includes(o.key)}
                                      disabled={!pool.includes(o.key) && pool.length >= 16}
                                      onChange={(e) =>
                                        setPool((p) =>
                                          e.target.checked
                                            ? [...p.filter((k) => k !== o.key), o.key]
                                            : p.filter((k) => k !== o.key),
                                        )
                                      }
                                    />
                                    <span className="mono">
                                      {o.c} / {o.id}
                                    </span>
                                    <span className="muted small">適合: {tierText(o.id)}</span>
                                  </label>
                                ))}
                                <div className="row gap">
                                  <Button
                                    variant="ghost"
                                    size="sm"
                                    disabled={!pool.length}
                                    onClick={() => setPool([])}
                                  >
                                    選択をすべて解除
                                  </Button>
                                  <span className="muted small">{pool.length} 件を選択中</span>
                                </div>
                                <details>
                                  <summary>難易度と利用枠の残りによる選択基準</summary>
                                  <p>
                                    難易度が 0.3 未満は低（Luna・Hydrogen）、0.3 以上 0.7
                                    未満は中（Sonnet・Astra）、0.7
                                    以上は高（Opus・Carbon・Astra）です。
                                  </p>
                                  <p>
                                    利用枠の残りが10%未満の候補は自動選択の対象外です。推論レベルの上限は、残り10%以上20%未満で低（low）、20%以上50%未満で中（medium）です。モデルが対応を明示した値だけを送ります。
                                  </p>
                                  <p>
                                    利用枠の残りが不明な候補も対象ですが、残りが分かる候補を優先します。ほかの条件が同じなら、直近の失敗率が低い候補を優先します。
                                  </p>
                                </details>
                              </fieldset>
                            );
                          })()}
                        {!autoOn && (
                          <>
                            <label className="field">
                              軽量モデル
                              <select value={light} onChange={(e) => setLight(e.target.value)}>
                                <option value="">軽量モデルに切り替えない</option>
                                {lightConnections.flatMap((c) =>
                                  (state?.models[c] ?? []).map((id) => (
                                    <option
                                      key={JSON.stringify([c, id])}
                                      value={JSON.stringify([c, id])}
                                    >
                                      {c} / {id}
                                    </option>
                                  )),
                                )}
                              </select>
                            </label>
                            <small>
                              難易度が 0.5
                              未満なら軽量モデルが親を担当し、親の指定ファイルも受け取ります。0.5
                              以上なら現在の親を使います。
                            </small>
                            {light &&
                              (() => {
                                const [lc, lm] = JSON.parse(light) as [Connection, string];
                                const lead = draft.members[0];
                                const plan = (c: Connection, m: string, want: "low" | "high") => {
                                  if (!state?.models[c]?.includes(m)) return "モデル未確認";
                                  const p = connectionProvider(c);
                                  if (p !== "codex" && p !== "claude-code" && p !== "antigravity")
                                    return `${c} / ${m} / 公式既定`;
                                  return (state?.efforts?.[c]?.[m] ?? []).includes(want)
                                    ? `${c} / ${m} / ${want}`
                                    : `${c} / ${m} / 公式既定（${want} 非対応）`;
                                };
                                return (
                                  <small role="note" aria-label="親の担当予定">
                                    親の担当予定（対応が確認できた推論レベルのみ送信）: 軽い →{" "}
                                    {plan(lc, lm, "low")} ／ 難しい →{" "}
                                    {lead ? plan(lead.provider, lead.modelId, "high") : "親未設定"}
                                  </small>
                                );
                              })()}
                          </>
                        )}
                        <label htmlFor="docs" className="field">
                          資料候補（区切りは --- だけの行、最大8件、各8000文字）
                          <Textarea
                            id="docs"
                            rows={3}
                            value={docs}
                            onChange={(e) => setDocs(e.target.value)}
                          />
                        </label>
                        <label>
                          <input
                            type="checkbox"
                            checked={media}
                            onChange={(e) => setMedia(e.target.checked)}
                          />{" "}
                          開始時に画像・音声・動画・PDFを選択
                        </label>
                        <small>
                          添付は Gemini 第1接続の親のみ、4件・合計8 MiBまで。資料と添付はスコア 0.7
                          以上を採用します。
                          {autoOn &&
                            "自動選択では、添付時の親を Gemini 第1接続の候補から選びます。"}
                        </small>
                      </>
                    )}
                  </div>
                </details>
                {state?.decision && <small role="status">{state.decision}</small>}
                {state?.routing && <RoutingReport report={state.routing} />}
              </div>
            )
          }
          desktop={
            page === "desktop" && (
              <div className="th2-options stack">
                {notices}
                <details open className="budget">
                  <summary>
                    PC操作 ・ {pcActive ? state?.desktopReport?.source : pcTool} ・{" "}
                    {state?.desktop ?? "未起動"}
                  </summary>
                  <div className="stack">
                    <label className="field">
                      接続先
                      <select
                        value={pcTool}
                        disabled={pcActive || busy.has("desktop") || voiceBusy}
                        onChange={(e) => setPcTool(e.target.value)}
                      >
                        <option value="localdive">localdive</option>
                        <option value="freefall">Freefall MCP（画面取得のみ）</option>
                      </select>
                    </label>
                    <fieldset className="stack" aria-label="PC操作の有効化">
                      {(["freefall", "localdive"] as const).map((source) => {
                        const name =
                          source === "freefall"
                            ? "Freefall を有効にする"
                            : "localdive を有効にする";
                        return (
                          <label key={source}>
                            <input
                              type="checkbox"
                              aria-label={name}
                              checked={optIn[source]}
                              disabled={!state || busy.has(`optIn:${source}`)}
                              onChange={(e) =>
                                void run(`optIn:${source}`, {
                                  type: "setDesktopOptIn",
                                  source,
                                  enabled: e.target.checked,
                                })
                              }
                            />{" "}
                            {name}
                          </label>
                        );
                      })}
                      <small>
                        起動時は両方オフです。有効にしただけでは画面を取得しません。チェックを外すと、そのツールの操作を停止します。
                      </small>
                    </fieldset>
                    {pcTool === "freefall" ? (
                      <>
                        <small>
                          信頼できる freefall
                          を選択してください。画面を取得し、画像のハッシュだけを一時表示します。推論や入力は行いません。
                        </small>
                        <Button
                          variant="outline"
                          size="sm"
                          disabled={pcActive || busy.has("desktop") || voiceBusy || !optIn.freefall}
                          onClick={() =>
                            void run("desktop", { type: "observeDesktop", source: "freefall" })
                          }
                        >
                          選択して画面を確認
                        </Button>
                      </>
                    ) : (
                      <>
                        <Button
                          variant="outline"
                          size="sm"
                          disabled={
                            pcActive || busy.has("desktop") || voiceBusy || !optIn.localdive
                          }
                          onClick={() =>
                            void run("desktop", { type: "observeDesktop", source: "localdive" })
                          }
                        >
                          選択して画面を確認
                        </Button>
                        <small>
                          画面確認は localdive MCP の画像取得のみです。信頼できる localdive
                          実行ファイルを選んでください。プレビューでも画面を取得し、ローカルで推論します。操作内容はプロセス引数に表示されます。
                        </small>
                        <label htmlFor="pc-task" className="field">
                          操作内容
                          <Input
                            id="pc-task"
                            maxLength={2000}
                            value={pcTask}
                            onValueChange={setPcTask}
                            disabled={pcActive}
                          />
                        </label>
                        {!pcActive && (
                          <VoiceInput
                            key={state?.project}
                            label="操作内容"
                            value={pcTask}
                            update={setPcTask}
                            singleLine
                            disabled={voiceBusy || busy.has("desktop")}
                            lock={setVoiceBusy}
                          />
                        )}
                        {[true, false].map((dryRun) => (
                          <Button
                            key={String(dryRun)}
                            variant="outline"
                            size="sm"
                            disabled={
                              pcActive ||
                              busy.has("desktop") ||
                              voiceBusy ||
                              !pcTask.trim() ||
                              !optIn.localdive
                            }
                            onClick={() =>
                              void run("desktop", { type: "desktop", task: pcTask, dryRun })
                            }
                          >
                            {dryRun ? "選択してプレビュー" : "選択して実際に操作"}
                          </Button>
                        ))}
                      </>
                    )}
                    {state?.desktopReport?.source && (
                      <small>
                        直近の接続先　{state.desktopReport.source}　
                        {Math.floor(state.desktopReport.elapsedMs / 1000)} 秒 / 120 秒
                        {state.desktopReport.digest && (
                          <span>　SHA-256 {state.desktopReport.digest.slice(0, 12)}…</span>
                        )}
                      </small>
                    )}
                    {!!state?.desktopActions?.length && (
                      <small role="status">直近の手順　{state.desktopActions.join(" → ")}</small>
                    )}
                  </div>
                </details>
              </div>
            )
          }
          forge={
            page === "forge" && (
              <div className="th2-options stack">
                {notices}
                <div className="forge">
                  <label htmlFor="forge-toggle" className="forge-label">
                    <Switch
                      id="forge-toggle"
                      checked={forgeOn}
                      disabled={!state?.project || (!forgeOn && busy.has("forge"))}
                      onCheckedChange={(checked) =>
                        void run(checked ? "forge" : "forge-off", {
                          type: "forge",
                          enabled: checked,
                        })
                      }
                      aria-label="Forge Harness を使う"
                    />
                    <span>Forge Harness</span>
                  </label>
                  {forgeOn && (
                    <Button
                      variant="outline"
                      size="sm"
                      disabled={busy.has("forge")}
                      onClick={() => void run("forge", { type: "forge", enabled: true })}
                    >
                      状態を更新
                    </Button>
                  )}
                  <span className="forge-state" aria-live="polite" title="Forge Harness の状態">
                    {state?.forge || "—"}
                  </span>
                </div>
              </div>
            )
          }
        />
      )}
    </>
  );
}
/* ------------------------------------------------------------------ */
/* 承認カード                                                          */
/* ------------------------------------------------------------------ */

function describeAgent(session: Session | undefined, agent: number): string {
  const m = session?.members[agent];
  if (!m) return `#${agent}`;
  return `#${agent} ${agent === 0 ? "親" : ROLE_LABEL[m.role]}（${PROVIDER_LABEL[m.target.provider]} / ${m.target.connectionId}）`;
}

function ApprovalList(props: {
  asks: Ask[];
  sessions: Session[];
  busy: ReadonlySet<string>;
  onReply: (ask: Ask, option: string) => void;
}) {
  return (
    <section
      className={cn("approvals", !props.asks.length && "sr-only")}
      id="approval-list"
      tabIndex={-1}
      aria-label="承認待ち"
      aria-live="polite"
      aria-relevant="additions"
    >
      {props.asks.map((ask) => {
        const session = props.sessions.find((s) => s.id === ask.sessionId);
        const task = session ? `「${truncate(session.task, 24)}」` : "不明なセッション";
        const target = `${task} ／ ${describeAgent(session, ask.agent)}`;
        const label = `${target}、${ask.text}`;
        const pending = props.busy.has(`reply:${ask.id}`);
        return (
          <article key={`${ask.sessionId}:${ask.id}`} className="card approval" aria-label={label}>
            <div className="approval-head">
              <Badge variant="warning">承認が必要</Badge>
              <span className="small muted">{target}</span>
            </div>
            <p className="approval-text">{ask.text}</p>
            <div className="row gap wrap">
              {ask.options.map((option) => (
                <Button
                  key={option}
                  aria-label={`${option}、${label}`}
                  variant="outline"
                  size="sm"
                  disabled={pending}
                  onClick={() => props.onReply(ask, option)}
                >
                  {option}
                </Button>
              ))}
            </div>
          </article>
        );
      })}
    </section>
  );
}

const graphemes = new Intl.Segmenter(undefined, { granularity: "grapheme" });

function truncate(text: string, max: number): string {
  if (text.length <= max) return text;
  for (const { index, segment } of graphemes.segment(text)) {
    max -= Array.from(segment).length;
    if (max < 0) return text.slice(0, index) + "…";
  }
  return text;
}

document.documentElement.lang = "ja";
document.title = "th2code";

const rootEl = document.getElementById("root");
if (!rootEl) throw new Error("#root が見つかりません");
void prepareDraft().then(
  (initialDraft) => {
    createRoot(rootEl).render(
      <StrictMode>
        <App initialDraft={initialDraft} />
      </StrictMode>,
    );
  },
  () => {
    rootEl.textContent = "保存したモデルを安全に確認できません。アプリを再起動してください。";
  },
);
