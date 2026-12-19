export type Provider = "codex" | "claude-code" | "gemini-api" | "antigravity";
export type Connection = Provider | "gemini-secondary";
/** auto: 利用者がこの依頼に限り明示承認した候補。これ以外へは振り分けない。 */
export type Decision = {
  light?: Target;
  auto?: Target[];
  documents: string[];
  media: boolean;
};
export type Tier = "low" | "medium" | "high";
/** モデル名の系統ごとの適合階層。該当しないモデルは階層不明。 */
const FAMILIES: Record<string, Tier[]> = {
  luna: ["low"],
  hydrogen: ["low"],
  sonnet: ["medium"],
  astra: ["medium", "high"],
  opus: ["high"],
  carbon: ["high"],
};
export function modelTiers(modelId: string): Tier[] {
  const found = new Set<Tier>();
  for (const w of modelId.toLowerCase().split(/[^a-z0-9]+/))
    if (Object.hasOwn(FAMILIES, w)) for (const t of FAMILIES[w] ?? []) found.add(t);
  return (["low", "medium", "high"] as const).filter((t) => found.has(t));
}
export type Assignment = {
  agent: number;
  role: Role;
  score: number;
  tier: Tier;
  connectionId: string;
  modelId: string;
  effort?: Target["effort"];
  /** 残り割合 0..100。未取得は undefined。 */
  quota?: number;
  reason: string;
};
export type RouteReport = {
  assignments: Assignment[];
  pool: { connectionId: string; modelId: string; quota?: number }[];
};
export type Attachment = { mimeType: string; data: string };
export type Target = {
  effort?: string;
  provider: Provider;
  connectionId: string;
  modelId: string;
};
export type Role = "lead" | "implement" | "test" | "review" | "custom";
export type Job = {
  media?: Attachment[];
  sessionId: string;
  agentId: string;
  parentAgentId: string | null;
  runId: string;
  attempt: number;
  target: Target;
  role: Role;
  task: string;
  baseRevision: string;
  workspaceId: string;
  scopeId: string;
  contextManifestId: string;
  budgetId: string;
};
export type Result = {
  runId: string;
  status: "succeeded" | "failed" | "cancelled" | "interrupted";
  summary: string;
  baseRevision: string;
  patchRef?: string;
  changedPaths: string[];
  evidenceRefs: string[];
  risks: string[];
};
export type Member = {
  role: Role;
  target: Target;
  paths: string[];
  seconds: number;
};
export type Session = {
  id: string;
  project: string;
  task: string;
  members: Member[];
  status: string;
};
export type Event = {
  sessionId: string;
  agent: number;
  seq: number;
  kind: string;
  text: string;
};
export type Ask = {
  id: string;
  sessionId: string;
  agent: number;
  text: string;
  options: string[];
};
export type State = {
  localSkills?: import("./work.ts").LocalSkill[];
  sessions: Session[];
  events: Event[];
  asks: Ask[];
  retries: { id: string; sessionId: string; agent: number }[];
  models: Partial<Record<Connection, string[]>> & Record<Provider, string[]>;
  agyRunnable?: boolean;
  health: Partial<Record<Connection, string>> & Record<Provider, string>;
  /** 接続ごと・モデルごとに公式応答が明示した effort。無い場合は送らない。 */
  efforts?: Partial<Record<Connection, Record<string, string[]>>>;
  project: string;
  projects?: string[];
  projectCancelled?: boolean;
  forge: string;
  desktopOptIn: { freefall: boolean; localdive: boolean };
  desktop?: string;
  desktopReport?: { source: string; elapsedMs: number; digest: string };
  desktopActions?: string[];
  decision?: string;
  routing?: RouteReport;
};
export type Budget = {
  maxRuns: number;
  maxTurns?: number;
  maxSeconds: number;
  maxTokens?: number;
  strict?: boolean;
};
export type Command =
  | { type: "project" | "state" }
  | { type: "selectProject"; path: string }
  | {
      type: "probe" | "disconnect";
      provider: Provider;
      connectionId?: Connection;
    }
  | {
      type: "setDesktopOptIn";
      source: "freefall" | "localdive";
      enabled: boolean;
    }
  | { type: "observeDesktop"; source: "freefall" | "localdive" }
  | { type: "desktop"; task: string; dryRun: boolean }
  | { type: "stopDesktop" | "stopDecision" }
  | {
      type: "start";
      decision?: Decision;
      budget?: Budget;
      members: Member[];
      task: string;
    }
  | { type: "stop"; sessionId: string; agent: number }
  | { type: "retry"; id: string; retry: boolean }
  | { type: "reply"; id: string; option: string }
  | {
      type: "follow";
      budget?: Budget;
      sessionId: string;
      agent: number;
      text: string;
    }
  | { type: "forge"; enabled: boolean };
export type Bridge = {
  work?: (
    project: string,
    request: import("./work.ts").WorkAction,
  ) => Promise<import("./work.ts").WorkResponse>;
  send: (cmd: Command) => Promise<State>;
  startVoice: () => Promise<void>;
  cancelVoice: () => Promise<void>;
  transcribe: (wav: Uint8Array) => Promise<string>;
};
export type Context = {
  cwd: string;
  env: NodeJS.ProcessEnv;
  signal: AbortSignal;
  key?: string;
  /** Check outbound data against host secrets without sharing other connections' keys. */
  guardPayload?: (value: string | Buffer) => void;
  emit: (text: string) => void;
  reserveTurn?: () => void;
  reportTokens?: (total: number) => void;
  /** 実行するモデルの接続確認で得た候補。 */
  supportedEfforts?: readonly string[];
  /** models() 中にモデル別の対応 effort を報告する。 */
  reportEfforts?: (modelId: string, efforts: string[]) => void;
  invalidatePermission?: () => void;
  ask: (nativeId: string, text: string, options: string[]) => Promise<string>;
  tool: (name: string, args: unknown) => Promise<string>;
};
export type Adapter = {
  models: (c: Context) => Promise<string[]>;
  run: (job: Job, c: Context) => Promise<string>;
};
