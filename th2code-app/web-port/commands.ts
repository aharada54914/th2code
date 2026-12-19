import type { Bridge, Budget, Connection, Decision, Member, State, Target } from "../contract.ts";
import { manualEfforts } from "./shared/efforts.ts";

export type TeamDraft = {
  project: string;
  members: {
    role: Member["role"];
    pathsText?: string;
    seconds?: string;
    model: string;
    effort?: Target["effort"];
  }[];
  enabled: boolean;
  auto: boolean;
  pool: string[];
  light: string;
  documents: string;
  media: boolean;
};

function store<T>(initial: T) {
  let value = initial;
  const listeners = new Set<() => void>();
  return {
    get: () => value,
    set(next: T) {
      value = next;
      listeners.forEach((notify) => notify());
    },
    subscribe(notify: () => void) {
      listeners.add(notify);
      return () => {
        listeners.delete(notify);
      };
    },
  };
}

type DecisionRun = { stopping: boolean; error?: string };
export const decisionRun = store<DecisionRun | null>(null);

export function publishDecision(state: State | null) {
  const running = state?.decision === "判定中";
  if (running !== !!decisionRun.get()) decisionRun.set(running ? { stopping: false } : null);
}

export async function stopDecision(run: DecisionRun) {
  if (run.stopping || decisionRun.get() !== run) return;
  const pending = { stopping: true };
  decisionRun.set(pending);
  try {
    const bridge = (window as Window & { th2?: Bridge }).th2;
    if (!bridge) throw Error("デスクトップに接続できません。");
    const state = await bridge.send({ type: "stopDecision" });
    if (decisionRun.get() === pending)
      window.dispatchEvent(new CustomEvent("th2:state", { detail: state }));
  } catch (cause) {
    if (decisionRun.get() === pending)
      decisionRun.set({
        stopping: false,
        error: cause instanceof Error ? cause.message : "判定を停止できませんでした。",
      });
  }
}

export const teamDraft = store<TeamDraft | null>(null);
export const recipient = store<{ sessionId: string; agent: number; target: Target } | null>(null);
export const defaultBudget = {
  maxRuns: "8",
  maxTurns: "256",
  maxSeconds: "14400",
  maxTokens: "",
  strict: false,
};
const budgetKey = "th2code.budget.v1";

function validatedDraft(value: unknown) {
  if (
    !value ||
    typeof value !== "object" ||
    Array.isArray(value) ||
    Object.keys(value).length !== 5 ||
    !("maxRuns" in value && typeof value.maxRuns === "string") ||
    !("maxTurns" in value && typeof value.maxTurns === "string") ||
    !("maxSeconds" in value && typeof value.maxSeconds === "string") ||
    !("maxTokens" in value && typeof value.maxTokens === "string") ||
    !("strict" in value && typeof value.strict === "boolean")
  )
    throw Error("Invalid budget draft");
  const { maxRuns, maxTurns, maxSeconds, maxTokens, strict } = value;
  const fields = { maxRuns, maxTurns, maxSeconds, maxTokens, strict };
  readBudget(fields);
  return fields;
}

function loadBudget() {
  try {
    const raw = localStorage.getItem(budgetKey);
    return raw === null ? defaultBudget : validatedDraft(JSON.parse(raw));
  } catch {
    return defaultBudget;
  }
}

export const budgetDraft = store(loadBudget());
budgetDraft.subscribe(() => {
  try {
    localStorage.setItem(budgetKey, JSON.stringify(validatedDraft(budgetDraft.get())));
  } catch {
    // Keep incomplete edits in memory and leave the last valid save intact.
  }
});

function limit(value: string, max: number, name: string) {
  if (!/^\d+$/.test(value) || Number(value) < 1 || Number(value) > max)
    throw Error(name + "は1〜" + max + "の整数で指定してください。");
  return Number(value);
}

function readBudget(fields: typeof defaultBudget): Budget {
  return {
    maxRuns: limit(fields.maxRuns, 8, "実行回数"),
    maxTurns: limit(fields.maxTurns, 256, "ターン数"),
    maxSeconds: limit(fields.maxSeconds, 14400, "合計秒数"),
    ...(fields.maxTokens || fields.strict
      ? { maxTokens: limit(fields.maxTokens, 1_000_000_000, "トークン数"), strict: fields.strict }
      : {}),
  };
}

export function isActive(status: string) {
  return ["running", "waiting_children", "cancelling", "waiting_approval", "queued"].includes(
    status,
  );
}

export function teamModels(state: State) {
  const ids: Connection[] = [
    "codex",
    "claude-code",
    "gemini-api",
    "gemini-secondary",
    "antigravity",
  ];
  const models = new Map<string, Target>();
  for (const connectionId of ids) {
    if (connectionId === "antigravity" && !state.agyRunnable) continue;
    const provider = connectionId === "gemini-secondary" ? "gemini-api" : connectionId;
    for (const modelId of state.models[connectionId] ?? [])
      models.set(JSON.stringify([connectionId, modelId]), { connectionId, provider, modelId });
  }
  return models;
}

export function levelsFor(state: State, target: Target) {
  const supported = state.efforts?.[target.connectionId as Connection]?.[target.modelId];
  return manualEfforts(supported);
}

const describe = (t: Target) => [t.connectionId, t.modelId, t.effort].filter(Boolean).join(" / ");
const sameModel = (a: Target, b: Target) =>
  a.connectionId === b.connectionId && a.provider === b.provider && a.modelId === b.modelId;

function prepareTeam(state: State, lead: Target, plan: TeamDraft | null, budget: Budget) {
  if (plan && plan.project !== state.project)
    throw Error("プロジェクトが変わりました。プロバイダー設定で担当を選び直してください。");
  const models = teamModels(state);
  const resolve = (key: string) => {
    const target = models.get(key);
    if (!target) throw Error("プロバイダー設定で接続済みのモデルを選び直してください。");
    return target;
  };
  let decision: Decision | undefined;
  if (plan?.enabled) {
    const documents = plan.documents
      .split(/^---$/m)
      .map((s) => s.trim())
      .filter(Boolean);
    if (documents.length > 8 || documents.some((s) => s.length > 8000))
      throw Error("資料は8件まで、各8000文字以内です。");
    decision = { documents, media: plan.media };
    if (plan.auto) {
      if (
        !plan.pool.length ||
        plan.pool.length > 16 ||
        new Set(plan.pool).size !== plan.pool.length
      )
        throw Error("自動選択の候補を1〜16件選んでください。");
      decision.auto = plan.pool.map(resolve);
    } else if (plan.light) decision.light = resolve(plan.light);
    else if (!documents.length && !plan.media) throw Error("判定対象を指定してください。");
  }
  const rows: TeamDraft["members"] = plan?.members ?? [{ role: "lead" as const, model: "" }];
  const members: Member[] = rows.map(({ role, model, effort, pathsText = "", seconds }, i) => {
    const target = !i && !model ? lead : resolve(model);
    const level = decision?.auto || (!i && decision?.light) ? undefined : effort;
    if (level && !levelsFor(state, target).includes(level))
      throw Error("推論レベルを選び直してください。");
    const paths = [
      ...new Set(
        pathsText
          .split(/\r?\n/)
          .map((p) => p.trim())
          .filter(Boolean),
      ),
    ];
    if (paths.length > 40 || paths.some((p) => p.length > 256))
      throw Error("対象ファイルは40件まで、各256文字以内です。");
    if ((role === "implement" || role === "test") && !paths.length)
      throw Error("実装・テスト担当には編集対象ファイルが必要です。");
    return {
      role,
      target: level ? { ...target, effort: level } : target,
      paths,
      seconds:
        seconds === undefined ? Math.min(600, budget.maxSeconds) : limit(seconds, 1800, "制限秒数"),
    };
  });
  if (members.some((m) => m.paths.some((p) => !members[0]!.paths.includes(p))))
    throw Error("親の参照範囲に子の対象ファイルを含めてください。");
  const reservation = members.length > 1 ? [...members, members[0]!] : members;
  const total = reservation.reduce((n, m) => n + m.seconds, 0);
  if (
    reservation.length > Math.min(budget.maxRuns, budget.maxTurns ?? 256) ||
    total > budget.maxSeconds
  )
    throw Error(
      "初回の予約に必要な予算は " +
        reservation.length +
        " 回・同数のターン・" +
        total +
        " 秒です。",
    );
  const allowed = decision?.auto ?? [
    members[0]!.target,
    ...(decision?.light ? [decision.light] : []),
  ];
  if (
    decision?.media &&
    !(decision.auto
      ? allowed.some((t) => t.connectionId === "gemini-api")
      : allowed.every((t) => t.connectionId === "gemini-api"))
  )
    throw Error("添付には親の候補に Gemini 第1接続が必要です。");
  const summary = members.map(
    (m) =>
      m.role +
      " / " +
      describe(m.target) +
      " · " +
      m.seconds +
      "秒" +
      (m.paths.length ? " · " + m.paths.join(", ") : ""),
  );
  if (decision) {
    summary.push(
      "Decision 2 で今回の依頼と役割、資料 " +
        decision.documents.length +
        " 件" +
        (decision.media ? "と選択する添付" : "") +
        "を Google に送信します。",
    );
    if (decision.auto)
      summary.push("親と子を自動選択（推論レベルも自動）", ...allowed.map(describe));
    if (decision.light) summary.push("軽量モデル候補 " + describe(decision.light));
  }
  return { members, decision, allowed, summary };
}

type Request = {
  project: string;
  instanceId: string;
  model: string;
  sessionId: string | null;
  text: string;
  budget?: Budget;
  agent?: number;
};

function targetFor(state: State, request: Request): Target {
  const { project, instanceId, model, sessionId, agent = 0 } = request;
  if (!project.trim() || project !== state.project)
    throw Error("ローカルのプロジェクトを選択し直してください。");
  if (
    !["codex", "claude-code", "antigravity", "gemini-api", "gemini-secondary"].includes(instanceId)
  )
    throw Error("接続を確認したプロバイダーを選択してください。");
  const connectionId = instanceId as Connection;
  const provider = connectionId === "gemini-secondary" ? "gemini-api" : connectionId;
  if (
    !model.trim() ||
    !state.models[connectionId]?.includes(model) ||
    (provider === "antigravity" && !state.agyRunnable)
  )
    throw Error("接続を確認し、取得したモデルを選択してください。");
  const active = state.sessions.filter((s) => isActive(s.status));
  if (
    state.asks.length ||
    state.retries.length ||
    active.length >= 8 ||
    active.some((s) => s.status !== "running" || s.id === sessionId || s.members?.length !== 1) ||
    (active.length &&
      (sessionId === null
        ? teamDraft.get()?.enabled
        : state.sessions.find((s) => s.id === sessionId)?.members.length !== 1))
  )
    throw Error("実行中の処理や承認待ちの依頼を完了してください。");
  if (sessionId === null) return { connectionId, provider, modelId: model };
  const session = state.sessions.find((s) => s.id === sessionId);
  const target = session?.members[agent]?.target;
  if (
    !session ||
    session.project !== project ||
    target?.connectionId !== connectionId ||
    target.provider !== provider ||
    target.modelId !== model
  )
    throw Error("元の会話と同じプロジェクト、接続、モデルを選択してください。");
  return target;
}

export async function sendLocal(
  request: Request,
  confirm: (message: string) => Promise<boolean> | undefined,
  current: () => boolean,
): Promise<string | null> {
  const bridge = (window as Window & { th2?: Bridge }).th2;
  const text = request.text.trim();
  if (!text) return null;
  if (!bridge) throw Error("th2 のデスクトップ接続がありません。");
  const { sessionId, agent = 0, project } = request;
  const fields = budgetDraft.get();
  const budget = { ...(request.budget ?? readBudget(fields)) };
  const plan = sessionId === null ? teamDraft.get() : null;
  const first = await bridge.send({ type: "state" });
  const target = targetFor(first, request);
  const team = sessionId === null ? prepareTeam(first, target, plan, budget) : null;
  let before: State;
  try {
    if (
      !current() ||
      !(await confirm(
        [
          "このプロジェクトとモデルを選択して送信しますか？",
          project,
          ...(team?.summary ?? [describe(target)]),
          sessionId === null ? "新しい会話" : "追加質問（参照のみ）・エージェント #" + agent,
          "上限 " +
            budget.maxRuns +
            " 回・" +
            (budget.maxTurns ?? 256) +
            " ターン・" +
            budget.maxSeconds +
            " 秒",
          budget.maxTokens
            ? budget.maxTokens + " トークン" + (budget.strict ? "（厳格・実行不可）" : "（監視）")
            : "トークン監視なし",
        ].join("\n"),
      ))
    )
      return null;

    before = await bridge.send({ type: "state" });
    targetFor(before, request);
    if (
      !current() ||
      (!request.budget && fields !== budgetDraft.get()) ||
      (sessionId === null && plan !== teamDraft.get())
    )
      return null;
    if (plan) {
      prepareTeam(before, target, plan, budget);
    }
  } finally {
    // Consume one-shot consent before start IPC, including cancelled confirmations.
    if (team?.decision && plan === teamDraft.get()) teamDraft.set(null);
  }
  const state = team
    ? await bridge.send({
        type: "start",
        task: text,
        budget,
        members: team.members,
        ...(team.decision ? { decision: team.decision } : {}),
      })
    : await bridge.send({ type: "follow", sessionId: sessionId!, agent, text, budget });
  if (plan && plan === teamDraft.get()) teamDraft.set(null);
  window.dispatchEvent(new CustomEvent("th2:state", { detail: state }));
  if (sessionId !== null) return sessionId;
  const previous = new Set(before.sessions.map((s) => s.id));
  const created = state.sessions.filter((s) => {
    const actual = s.members[0]?.target;
    return (
      !previous.has(s.id) &&
      s.project === project &&
      s.task === text &&
      actual &&
      team?.allowed.some((t) => sameModel(actual, t))
    );
  });
  if (created.length !== 1)
    throw Error("送信後の会話を特定できません。再送前に履歴を確認してください。");
  return created[0]!.id;
}
