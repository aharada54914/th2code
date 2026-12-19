import { resolveAgyBinary } from "./agy-binary.ts";
import { agyProfile } from "./agy-profile.ts";
import { detached, ownGroup, ownedCommand } from "./process-group.ts";
import { spawn, type ChildProcessByStdio } from "node:child_process";
import type { Readable, Writable } from "node:stream";
import type { Adapter, Context, Job } from "../contract.ts";

type JsonRpcId = number | string;

type JsonRpcError = {
  code: number;
  message: string;
  data?: unknown;
};

type JsonRpcRequest = {
  jsonrpc: "2.0";
  id: JsonRpcId;
  method: string;
  params?: unknown;
};

type JsonRpcNotification = {
  jsonrpc: "2.0";
  method: string;
  params?: unknown;
};

type JsonRpcResponse = {
  jsonrpc: "2.0";
  id: JsonRpcId;
  result?: unknown;
  error?: JsonRpcError;
};

type AcpConfigSelectOption = {
  value: string;
  name: string;
  description?: string;
};

type AcpConfigSelectGroup = {
  group: string;
  name: string;
  options: AcpConfigSelectOption[];
};

type AcpConfigOption = {
  id: string;
  name?: string;
  category?: string;
  type?: string;
  currentValue?: string;
  options?: Array<AcpConfigSelectOption | AcpConfigSelectGroup>;
};

type AcpPermissionOption = {
  optionId: string;
  name: string;
  kind?: string;
};

type AcpToolCallInfo = {
  toolCallId?: string;
  title?: string;
  kind?: string;
  rawInput?: unknown;
  locations?: Array<{ path?: string; line?: number }>;
};

type PendingRequest = {
  method: string;
  resolve: (value: unknown) => void;
  reject: (err: Error) => void;
  timer?: NodeJS.Timeout;
};

type ChildStdio = ChildProcessByStdio<Writable, Readable, Readable>;

const PROTOCOL_VERSION = 1;
const DEFAULT_CONTROL_TIMEOUT_MS = 30_000;
const SHUTDOWN_GRACE_MS = 250;
const MAX_STDERR_BYTES = 8_192;
const MAX_EFFORT_PROBES = 12;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export class AgySignInRequiredError extends Error {
  constructor() {
    super("Antigravity の公式 CLI（agy）でログインしてください。");
    this.name = "AgySignInRequiredError";
  }
}

// Adapted from T3 Code b17ba2161bf324f4abfc40773a7cdd3207779347,
// apps/server/src/provider/antigravityAuthSupport.ts:166–175 (MIT, THIRD-PARTY.txt).
export function isAntigravitySignInRequiredError(error: unknown): boolean {
  return (
    error instanceof AgySignInRequiredError ||
    (isRecord(error) &&
      (error.code === -32000 ||
        (error.code === -32603 &&
          typeof error.message === "string" &&
          error.message.startsWith("No browser is available here"))))
  );
}

const modeError = () =>
  new Error("Antigravity の標準権限（default）を確認できないため停止しました。");

function checkMode(raw: Record<string, unknown>, required: boolean) {
  const modes = raw.modes;
  const options = Array.isArray(raw.configOptions)
    ? raw.configOptions.filter((o) => isRecord(o) && (o.id === "mode" || o.category === "mode"))
    : [];
  if (
    (modes !== undefined && (!isRecord(modes) || modes.currentModeId !== "default")) ||
    (options.length && (options.length !== 1 || options[0].currentValue !== "default")) ||
    (required && modes === undefined && options.length === 0)
  )
    throw modeError();
}

function createAbortError(message = "Antigravity operation cancelled"): Error {
  const err = new Error(message);
  err.name = "AbortError";
  return err;
}

function parseControlTimeout(env: NodeJS.ProcessEnv): number {
  const raw = env.AGY_CONTROL_TIMEOUT_MS;
  if (!raw) return DEFAULT_CONTROL_TIMEOUT_MS;
  const parsed = Number(raw);
  if (!Number.isFinite(parsed) || parsed <= 0) return DEFAULT_CONTROL_TIMEOUT_MS;
  return Math.floor(parsed);
}

function spawnAgyAcp(c: Context): ChildStdio {
  const command = resolveAgyBinary(c.env);
  const { args, env } = agyProfile(c);
  return spawn(...ownedCommand(command, args, env), {
    cwd: c.cwd,
    env,
    stdio: ["pipe", "pipe", "pipe"],
    shell: false,
    windowsHide: true,
    detached,
  });
}

class InvalidConfigId extends Error {}

function parseConfigOptions(raw: unknown): AcpConfigOption[] {
  if (!Array.isArray(raw)) return [];
  const result: AcpConfigOption[] = [];
  const ids = new Set<string>();
  for (const item of raw) {
    if (!isRecord(item) || typeof item.id !== "string" || item.id.length === 0) continue;
    // An opaque alias is valid, but a reserved ID cannot serve two roles.
    const id = item.id.trim().toLowerCase();
    const roles = ["mode", "model", "thought_level"].filter(
      (role) => role === id || role === item.category,
    );
    if (!id || ids.has(id) || roles.length > 1)
      throw new InvalidConfigId("Antigravity の設定 ID が不正です。");
    ids.add(id);
    const parsed: AcpConfigOption = { id: item.id };
    if (typeof item.name === "string") parsed.name = item.name;
    if (typeof item.category === "string") parsed.category = item.category;
    if (typeof item.type === "string") parsed.type = item.type;
    if (typeof item.currentValue === "string") parsed.currentValue = item.currentValue;
    if (Array.isArray(item.options)) {
      const opts: Array<AcpConfigSelectOption | AcpConfigSelectGroup> = [];
      for (const entry of item.options) {
        if (!isRecord(entry)) continue;
        if (typeof entry.value === "string") {
          opts.push({
            value: entry.value,
            name: typeof entry.name === "string" ? entry.name : entry.value,
            ...(typeof entry.description === "string" ? { description: entry.description } : {}),
          });
        } else if (typeof entry.group === "string" && Array.isArray(entry.options)) {
          const groupOptions: AcpConfigSelectOption[] = [];
          for (const sub of entry.options) {
            if (!isRecord(sub) || typeof sub.value !== "string") continue;
            groupOptions.push({
              value: sub.value,
              name: typeof sub.name === "string" ? sub.name : sub.value,
              ...(typeof sub.description === "string" ? { description: sub.description } : {}),
            });
          }
          opts.push({
            group: entry.group,
            name: typeof entry.name === "string" ? entry.name : entry.group,
            options: groupOptions,
          });
        }
      }
      parsed.options = opts;
    }
    result.push(parsed);
  }
  return result;
}

function findModelConfigOption(options: AcpConfigOption[]): AcpConfigOption | undefined {
  return (
    options.find((opt) => opt.category === "model") ??
    options.find((opt) => opt.id.toLowerCase() === "model")
  );
}

function extractModelIds(options: AcpConfigOption[]): string[] {
  const modelOpt = findModelConfigOption(options);
  if (!modelOpt) return [];
  const ids: string[] = [];
  const seen = new Set<string>();
  const add = (value: string) => {
    if (value.length === 0 || seen.has(value)) return;
    seen.add(value);
    ids.push(value);
  };
  if (modelOpt.options) {
    for (const entry of modelOpt.options) {
      if ("value" in entry) {
        add(entry.value);
      } else {
        for (const sub of entry.options) {
          add(sub.value);
        }
      }
    }
  }
  if (ids.length === 0 && typeof modelOpt.currentValue === "string") {
    add(modelOpt.currentValue);
  }
  return ids;
}

function findThoughtLevelOptions(options: AcpConfigOption[]): AcpConfigOption[] {
  return options.filter((opt) => opt.category === "thought_level" || opt.id === "thought_level");
}

function extractSelectValues(option: AcpConfigOption): string[] {
  const values: string[] = [];
  for (const entry of option.options ?? []) {
    const choices: AcpConfigSelectOption[] = "value" in entry ? [entry] : entry.options;
    for (const choice of choices) {
      if (choice.value.length > 0 && !values.includes(choice.value)) values.push(choice.value);
    }
  }
  return values;
}

function parsePermissionOptions(raw: unknown): AcpPermissionOption[] {
  if (!Array.isArray(raw)) return [];
  const options: AcpPermissionOption[] = [];
  for (const item of raw) {
    if (!isRecord(item)) continue;
    if (typeof item.optionId !== "string" || item.optionId.length === 0) continue;
    const name =
      typeof item.name === "string" && item.name.trim().length > 0
        ? item.name.trim()
        : item.optionId;
    options.push({
      optionId: item.optionId,
      name,
      ...(typeof item.kind === "string" ? { kind: item.kind } : {}),
    });
  }
  return options;
}

function parseToolCallInfo(raw: unknown): AcpToolCallInfo {
  if (!isRecord(raw)) return {};
  const info: AcpToolCallInfo = {};
  if (typeof raw.toolCallId === "string" && raw.toolCallId.length > 0) {
    info.toolCallId = raw.toolCallId;
  }
  if (typeof raw.title === "string" && raw.title.trim().length > 0) {
    info.title = raw.title.trim();
  }
  if (typeof raw.kind === "string" && raw.kind.trim().length > 0) {
    info.kind = raw.kind.trim();
  }
  if ("rawInput" in raw && raw.rawInput !== undefined) {
    info.rawInput = raw.rawInput;
  }
  if (Array.isArray(raw.locations)) {
    const locations: Array<{ path?: string; line?: number }> = [];
    for (const loc of raw.locations) {
      if (!isRecord(loc)) continue;
      locations.push({
        ...(typeof loc.path === "string" ? { path: loc.path } : {}),
        ...(typeof loc.line === "number" ? { line: loc.line } : {}),
      });
    }
    if (locations.length > 0) info.locations = locations;
  }
  return info;
}

function formatPermissionPrompt(toolCall: AcpToolCallInfo): string {
  const parts: string[] = [];
  const heading = toolCall.title ?? "Permission requested";
  parts.push(toolCall.kind ? `[${toolCall.kind}] ${heading}` : heading);
  if (toolCall.locations && toolCall.locations.length > 0) {
    const locText = toolCall.locations
      .map((loc) =>
        loc.path ? (typeof loc.line === "number" ? `${loc.path}:${loc.line}` : loc.path) : "",
      )
      .filter((s) => s.length > 0)
      .join(", ");
    if (locText.length > 0) parts.push(`Locations: ${locText}`);
  }
  if (toolCall.rawInput !== undefined) {
    try {
      const serialized =
        typeof toolCall.rawInput === "string"
          ? toolCall.rawInput
          : JSON.stringify(toolCall.rawInput);
      if (serialized && serialized.length > 0) {
        const clipped = serialized.length > 400 ? `${serialized.slice(0, 400)}...` : serialized;
        parts.push(`Input: ${clipped}`);
      }
    } catch {
      // Ignore unserializable rawInput.
    }
  }
  return parts.join("\n");
}

function buildOptionLabels(options: AcpPermissionOption[]): {
  labels: string[];
  byLabel: Map<string, AcpPermissionOption>;
  byId: Map<string, AcpPermissionOption>;
} {
  const nameCounts = new Map<string, number>();
  for (const opt of options) {
    nameCounts.set(opt.name, (nameCounts.get(opt.name) ?? 0) + 1);
  }
  const labels: string[] = [];
  const byLabel = new Map<string, AcpPermissionOption>();
  const byId = new Map<string, AcpPermissionOption>();
  for (const opt of options) {
    const label = (nameCounts.get(opt.name) ?? 0) > 1 ? `${opt.name} (${opt.optionId})` : opt.name;
    labels.push(label);
    byLabel.set(label, opt);
    byId.set(opt.optionId, opt);
  }
  return { labels, byLabel, byId };
}

function extractTextFromContent(content: unknown): string {
  if (isRecord(content)) {
    if (content.type === "text" && typeof content.text === "string") {
      return content.text;
    }
    return "";
  }
  if (Array.isArray(content)) {
    let out = "";
    for (const block of content) {
      out += extractTextFromContent(block);
    }
    return out;
  }
  return "";
}

class AcpSessionClient {
  private readonly child: ChildStdio;
  private readonly ctx: Context;
  private readonly controlTimeoutMs: number;
  private readonly pending = new Map<number, PendingRequest>();
  private readonly seenRequestIds = new Set<JsonRpcId>();
  private permissionsInvalid = false;
  private readonly seenPermissionIds = new Set<string>();
  private readonly cancelPermissionCallbacks = new Set<() => void>();
  private nextId = 1;
  private stdoutBuffer = "";
  private stderrText = "";
  private exited = false;
  private closing = false;
  private shutdownPromise: Promise<void> | null = null;
  private exitPromise: Promise<void>;
  private activeSessionId: string | null = null;
  private configOptions: AcpConfigOption[] = [];
  private chunks: string[] = [];
  private readonly onAbortHandler: () => void;

  private modeFailure?: Error;

  constructor(
    ctx: Context,
    private readonly verifyMode?: boolean,
  ) {
    this.ctx = ctx;
    this.controlTimeoutMs = parseControlTimeout(ctx.env);
    this.child = spawnAgyAcp(ctx);

    this.child.stdin.on("error", () => {
      // Ignore EPIPE when child exits during shutdown.
    });

    this.child.stderr.setEncoding("utf8");
    this.child.stderr.on("data", (chunk: string) => {
      if (this.stderrText.length < MAX_STDERR_BYTES) {
        this.stderrText = (this.stderrText + chunk).slice(0, MAX_STDERR_BYTES);
      }
    });

    this.child.stdout.setEncoding("utf8");
    this.child.stdout.on("data", (chunk: string) => {
      this.handleStdoutData(chunk);
    });
    this.child.stdout.once("end", () => {
      const trailing = this.stdoutBuffer.replace(/\r$/, "").trim();
      this.stdoutBuffer = "";
      if (trailing.length > 0) {
        this.handleLine(trailing);
      }
    });

    this.exitPromise = new Promise<void>((resolve) => {
      const finish = (reason: Error) => {
        if (this.exited) return;
        this.exited = true;
        this.rejectAllPending(reason);
        resolve();
      };

      this.child.once("error", (err: Error) => {
        finish(new Error(`Failed to spawn agy acp: ${err.message}`));
      });

      this.child.once("close", (code: number | null, signal: NodeJS.Signals | null) => {
        const detail = this.stderrText.trim();
        const suffix = detail.length > 0 ? `: ${detail}` : "";
        const status = signal ? `signal ${signal}` : `code ${String(code)}`;
        finish(new Error(`agy acp exited (${status})${suffix}`));
      });
    });

    this.onAbortHandler = () => {
      this.handleAbort();
    };
    // Write the protocol cancellation before the supervisor terminates the CLI.
    this.ctx.signal.addEventListener("abort", this.onAbortHandler, {
      once: true,
    });
    // Linux's subreaper kills the CLI immediately on SIGTERM. Let terminateProcess
    // flush session/cancel and close stdin first, with its bounded grace period.
    ownGroup(this.child, process.platform === "linux" ? undefined : ctx.signal);
  }

  private writeMessage(message: JsonRpcRequest | JsonRpcNotification | JsonRpcResponse): void {
    if (this.exited || this.child.stdin.destroyed || !this.child.stdin.writable) return;
    this.child.stdin.write(`${JSON.stringify(message)}\n`);
  }

  private rejectAllPending(err: Error): void {
    for (const [id, entry] of this.pending.entries()) {
      if (entry.timer) clearTimeout(entry.timer);
      this.pending.delete(id);
      entry.reject(err);
    }
  }

  private handleAbort(): void {
    for (const cancel of this.cancelPermissionCallbacks) {
      cancel();
    }
    this.cancelPermissionCallbacks.clear();

    if (this.activeSessionId) {
      this.writeMessage({
        jsonrpc: "2.0",
        method: "session/cancel",
        params: { sessionId: this.activeSessionId },
      });
    }

    this.rejectAllPending(createAbortError());
    // Allow synchronous process-group cleanup before closing stdin.
    queueMicrotask(() => void this.terminateProcess());
  }

  private handleStdoutData(chunk: string): void {
    this.stdoutBuffer += chunk;
    let newlineIndex = this.stdoutBuffer.indexOf("\n");
    while (newlineIndex !== -1) {
      const rawLine = this.stdoutBuffer.slice(0, newlineIndex).replace(/\r$/, "");
      this.stdoutBuffer = this.stdoutBuffer.slice(newlineIndex + 1);
      if (rawLine.trim().length > 0) {
        this.handleLine(rawLine);
      }
      newlineIndex = this.stdoutBuffer.indexOf("\n");
    }
  }

  private handleLine(line: string): void {
    if (this.modeFailure) return;
    let msg: unknown;
    try {
      msg = JSON.parse(line);
    } catch {
      const err = new Error(`Malformed JSON-RPC line from agy acp: ${line.slice(0, 200)}`);
      this.rejectAllPending(err);
      void this.terminateProcess();
      return;
    }

    if (!isRecord(msg) || msg.jsonrpc !== "2.0") {
      const err = new Error("Invalid JSON-RPC 2.0 envelope from agy acp");
      this.rejectAllPending(err);
      void this.terminateProcess();
      return;
    }

    const hasId = typeof msg.id === "number" || typeof msg.id === "string";
    const hasMethod = typeof msg.method === "string";

    if (hasId && !hasMethod) {
      this.handleResponse(msg as JsonRpcResponse);
      return;
    }

    if (hasId && hasMethod) {
      this.handleInboundRequest(msg as JsonRpcRequest);
      return;
    }

    if (!hasId && hasMethod) {
      this.handleNotification(msg as JsonRpcNotification);
    }
  }

  private handleResponse(msg: JsonRpcResponse): void {
    if (typeof msg.id !== "number") return;
    const entry = this.pending.get(msg.id);
    if (!entry) return;
    if (entry.timer) clearTimeout(entry.timer);
    this.pending.delete(msg.id);

    if (msg.error !== undefined) {
      if (isAntigravitySignInRequiredError(msg.error)) {
        entry.reject(new AgySignInRequiredError());
      } else if (entry.method === "session/set_config_option" && msg.error?.code === -32602) {
        entry.reject(new Error("agy acp unsupported model selection"));
      } else {
        entry.reject(new Error("Antigravity の公式 CLI（agy）で処理に失敗しました。"));
      }
      return;
    }
    entry.resolve(msg.result);
  }

  private handleNotification(msg: JsonRpcNotification): void {
    if (msg.method !== "session/update" || !isRecord(msg.params)) return;
    const params = msg.params;
    if (
      typeof params.sessionId === "string" &&
      this.activeSessionId !== null &&
      params.sessionId !== this.activeSessionId
    ) {
      return;
    }

    const update = params.update;
    if (!isRecord(update)) return;
    const kind = update.sessionUpdate;

    if (kind === "current_mode_update" || kind === "config_option_update") {
      try {
        if (kind === "current_mode_update") {
          if (this.verifyMode !== undefined && update.currentModeId !== "default")
            throw modeError();
        } else {
          if (this.verifyMode !== undefined) checkMode(update, this.verifyMode);
          this.configOptions = parseConfigOptions(update.configOptions);
        }
      } catch (error) {
        this.modeFailure = error instanceof InvalidConfigId ? error : modeError();
        this.rejectAllPending(this.modeFailure);
        this.handleAbort();
      }
      return;
    }
    if (kind === "agent_message_chunk") {
      // The prompt response and later notifications can share one stdout read.
      if (
        params.sessionId !== this.activeSessionId ||
        ![...this.pending.values()].some((entry) => entry.method === "session/prompt")
      )
        return;
      const text = extractTextFromContent(update.content);
      if (text.length > 0) {
        this.chunks.push(text);
        try {
          this.ctx.emit(text);
        } catch (err) {
          const error = err instanceof Error ? err : new Error(String(err));
          this.rejectAllPending(error);
          void this.terminateProcess();
        }
      }
      return;
    }
  }

  private handleInboundRequest(req: JsonRpcRequest): void {
    if (req.method === "session/request_permission") {
      void this.handlePermissionRequest(req);
      return;
    }

    this.writeMessage({
      jsonrpc: "2.0",
      id: req.id,
      error: {
        code: -32601,
        message: `Unsupported client method: ${req.method}`,
      },
    });
  }

  private async handlePermissionRequest(req: JsonRpcRequest): Promise<void> {
    let responded = false;
    const sendOutcome = (
      outcome: { outcome: "cancelled" } | { outcome: "selected"; optionId: string },
    ) => {
      if (responded) return;
      responded = true;
      if (outcome.outcome === "cancelled" && !this.permissionsInvalid) {
        this.permissionsInvalid = true;
        this.ctx.invalidatePermission?.();
        for (const cancel of this.cancelPermissionCallbacks) cancel();
        this.cancelPermissionCallbacks.clear();
      }
      this.writeMessage({
        jsonrpc: "2.0",
        id: req.id,
        result: { outcome },
      });
    };

    const params = req.params;
    if (
      this.permissionsInvalid ||
      this.ctx.signal.aborted ||
      !isRecord(params) ||
      !this.activeSessionId ||
      params.sessionId !== this.activeSessionId ||
      this.seenRequestIds.has(req.id)
    ) {
      sendOutcome({ outcome: "cancelled" });
      return;
    }
    const options = parsePermissionOptions(params.options);
    const toolCall = parseToolCallInfo(params.toolCall);
    const nativeId = toolCall.toolCallId;
    const { labels, byLabel, byId } = buildOptionLabels(options);
    if (
      !nativeId?.trim() ||
      this.seenPermissionIds.has(nativeId) ||
      !Array.isArray(params.options) ||
      !options.length ||
      options.length !== params.options.length ||
      byId.size !== options.length ||
      byLabel.size !== options.length ||
      options.some(
        (o) =>
          !o.optionId.trim() ||
          !["allow_once", "allow_always", "reject_once", "reject_always"].includes(o.kind ?? ""),
      )
    ) {
      sendOutcome({ outcome: "cancelled" });
      return;
    }
    this.seenRequestIds.add(req.id);
    this.seenPermissionIds.add(nativeId);
    const promptText = formatPermissionPrompt(toolCall);
    const cancelNow = () => {
      sendOutcome({ outcome: "cancelled" });
    };
    this.cancelPermissionCallbacks.add(cancelNow);

    try {
      const selected = await this.ctx.ask(nativeId, promptText, labels);
      this.cancelPermissionCallbacks.delete(cancelNow);
      if (responded || this.ctx.signal.aborted || typeof selected !== "string") {
        sendOutcome({ outcome: "cancelled" });
        return;
      }
      const matched = byLabel.get(selected) ?? byId.get(selected);
      if (!matched) {
        sendOutcome({ outcome: "cancelled" });
        return;
      }
      if (matched.kind !== "allow_once" && matched.kind !== "allow_always")
        this.ctx.invalidatePermission?.();
      sendOutcome({ outcome: "selected", optionId: matched.optionId });
    } catch {
      this.cancelPermissionCallbacks.delete(cancelNow);
      sendOutcome({ outcome: "cancelled" });
    }
  }

  request(method: string, params: unknown, timeoutMs?: number): Promise<unknown> {
    if (this.modeFailure) return Promise.reject(this.modeFailure);
    if (
      method === "session/set_config_option" &&
      isRecord(params) &&
      typeof params.configId === "string" &&
      params.configId.trim().toLowerCase() === "mode"
    )
      return Promise.reject(modeError());
    if (this.ctx.signal.aborted) {
      return Promise.reject(createAbortError());
    }
    if (this.exited) {
      return Promise.reject(new Error(`Cannot send ${method}: agy acp process has exited`));
    }

    const id = this.nextId++;
    return new Promise<unknown>((resolve, reject) => {
      const entry: PendingRequest = { method, resolve, reject };
      if (timeoutMs !== undefined && timeoutMs > 0) {
        entry.timer = setTimeout(() => {
          if (!this.pending.has(id)) return;
          this.pending.delete(id);
          reject(new Error(`agy acp ${method} timed out after ${timeoutMs}ms`));
          void this.terminateProcess();
        }, timeoutMs);
        entry.timer.unref();
      }
      this.pending.set(id, entry);
      this.writeMessage({ jsonrpc: "2.0", id, method, params });
    });
  }

  async initialize(): Promise<void> {
    await this.request(
      "initialize",
      {
        protocolVersion: PROTOCOL_VERSION,
        clientCapabilities: {
          fs: { readTextFile: false, writeTextFile: false },
          terminal: false,
        },
        clientInfo: {
          name: "th2code",
          version: "0.1.0",
        },
      },
      this.controlTimeoutMs,
    );
  }

  async createSession(): Promise<string> {
    const raw = await this.request(
      "session/new",
      {
        cwd: this.ctx.cwd,
        mcpServers: [],
      },
      this.controlTimeoutMs,
    );
    if (!isRecord(raw) || typeof raw.sessionId !== "string" || raw.sessionId.length === 0) {
      throw new Error("agy acp session/new response missing sessionId");
    }
    if (this.verifyMode !== undefined) checkMode(raw, this.verifyMode);
    this.activeSessionId = raw.sessionId;
    this.configOptions = parseConfigOptions(raw.configOptions);
    return raw.sessionId;
  }

  getModels(): string[] {
    return extractModelIds(this.configOptions);
  }

  async selectModel(sessionId: string, modelId: string): Promise<void> {
    const requested = modelId.trim();
    if (!requested) throw new Error("Missing Antigravity model");

    const modelOption = findModelConfigOption(this.configOptions);
    if (!modelOption) {
      throw new Error(`agy acp session does not advertise a model configOption for "${requested}"`);
    }

    const available = extractModelIds(this.configOptions);
    if (!available.includes(requested)) {
      throw new Error(`Requested Antigravity model "${requested}" is not available`);
    }

    const raw = await this.request(
      "session/set_config_option",
      {
        sessionId,
        configId: modelOption.id,
        value: requested,
      },
      this.controlTimeoutMs,
    );

    const confirmed =
      isRecord(raw) && Array.isArray(raw.configOptions)
        ? parseConfigOptions(raw.configOptions)
        : [];
    const updated = findModelConfigOption(confirmed);
    if (updated?.id !== modelOption.id || updated?.currentValue !== requested) {
      throw new Error("agy acp model mismatch: selection not confirmed");
    }
    if (isRecord(raw)) checkMode(raw, this.verifyMode === true);
    this.configOptions = confirmed;
  }

  async probeEfforts(
    sessionId: string,
    models: string[],
    report: (modelId: string, efforts: string[]) => void,
  ): Promise<void> {
    const modelOption = findModelConfigOption(this.configOptions);
    if (!modelOption || findThoughtLevelOptions(this.configOptions).length === 0) return;
    for (const modelId of models.slice(0, MAX_EFFORT_PROBES)) {
      if (this.ctx.signal.aborted) throw createAbortError();
      let efforts: string[] | undefined;
      try {
        const raw = await this.request(
          "session/set_config_option",
          {
            sessionId,
            configId: modelOption.id,
            value: modelId,
          },
          this.controlTimeoutMs,
        );
        const confirmed = isRecord(raw) ? parseConfigOptions(raw.configOptions) : [];
        const updated = findModelConfigOption(confirmed);
        const levels = findThoughtLevelOptions(confirmed);
        const levelOption = levels.length === 1 ? levels[0] : undefined;
        if (levelOption && updated?.id === modelOption.id && updated?.currentValue === modelId) {
          const values = extractSelectValues(levelOption);
          if (values.length > 0) efforts = values;
        }
      } catch (error) {
        if (error instanceof InvalidConfigId) throw error;
        if (this.ctx.signal.aborted) throw createAbortError();
        // Skip this model; never fall back to another session's config.
      }
      if (this.ctx.signal.aborted) throw createAbortError();
      if (efforts) report(modelId, efforts);
    }
  }

  async selectEffort(sessionId: string, modelId: string, effort: string): Promise<void> {
    const requestedModel = modelId.trim();
    const modelOption = findModelConfigOption(this.configOptions);
    const levels = findThoughtLevelOptions(this.configOptions);
    const levelOption = levels.length === 1 ? levels[0] : undefined;
    if (!modelOption || modelOption.currentValue !== requestedModel || !levelOption) {
      throw new Error(
        "agy acp session does not advertise a thought_level configOption for the selected model",
      );
    }
    if (!extractSelectValues(levelOption).includes(effort)) {
      throw new Error(`Requested Antigravity thought_level "${effort}" is not available`);
    }

    const raw = await this.request(
      "session/set_config_option",
      {
        sessionId,
        configId: levelOption.id,
        value: effort,
      },
      this.controlTimeoutMs,
    );

    const confirmed =
      isRecord(raw) && Array.isArray(raw.configOptions)
        ? parseConfigOptions(raw.configOptions)
        : [];
    const updatedModel = findModelConfigOption(confirmed);
    const updatedLevels = findThoughtLevelOptions(confirmed);
    const updatedLevel = updatedLevels.length === 1 ? updatedLevels[0] : undefined;
    if (
      updatedModel?.id !== modelOption.id ||
      updatedModel?.currentValue !== requestedModel ||
      updatedLevel?.id !== levelOption.id ||
      updatedLevel?.currentValue !== effort
    ) {
      throw new Error("agy acp thought_level mismatch: selection not confirmed");
    }
    if (isRecord(raw)) checkMode(raw, this.verifyMode === true);
    this.configOptions = confirmed;
  }

  async prompt(sessionId: string, text: string): Promise<string> {
    this.chunks = [];
    const raw = await this.request("session/prompt", {
      sessionId,
      prompt: [{ type: "text", text }],
    });

    if (this.ctx.signal.aborted) {
      throw createAbortError();
    }

    if (this.modeFailure) throw this.modeFailure;
    if (!isRecord(raw) || typeof raw.stopReason !== "string") {
      throw new Error("agy acp prompt response missing stopReason");
    }
    if (raw.stopReason === "cancelled") throw createAbortError();
    if (raw.stopReason !== "end_turn") {
      throw new Error(`agy acp prompt stopped with reason: ${raw.stopReason}`);
    }

    return this.chunks.join("");
  }

  private async waitForExit(ms: number): Promise<boolean> {
    if (this.exited) return true;
    return new Promise<boolean>((resolve) => {
      const timer = setTimeout(() => resolve(this.exited), ms);
      timer.unref();
      void this.exitPromise.then(() => {
        clearTimeout(timer);
        resolve(true);
      });
    });
  }

  private terminateProcess(): Promise<void> {
    if (this.exited) return Promise.resolve();
    if (this.shutdownPromise) return this.shutdownPromise;
    this.shutdownPromise = (async () => {
      try {
        if (!this.child.stdin.destroyed) {
          this.child.stdin.end();
        }
      } catch {
        // Ignore close errors.
      }

      if (await this.waitForExit(SHUTDOWN_GRACE_MS)) return;

      try {
        this.child.kill("SIGTERM");
      } catch {
        return;
      }

      if (await this.waitForExit(SHUTDOWN_GRACE_MS)) return;

      try {
        this.child.kill("SIGKILL");
      } catch {
        // Process already terminated.
      }
      await this.waitForExit(SHUTDOWN_GRACE_MS);
    })();
    return this.shutdownPromise;
  }

  async close(): Promise<void> {
    if (this.closing) {
      await this.exitPromise;
      return;
    }
    this.closing = true;
    this.ctx.signal.removeEventListener("abort", this.onAbortHandler);
    for (const cancel of this.cancelPermissionCallbacks) {
      cancel();
    }
    this.cancelPermissionCallbacks.clear();
    await this.terminateProcess();
  }
}

function createAgyAdapter(verifyMode: boolean): Adapter {
  return {
    async models(c: Context): Promise<string[]> {
      if (c.signal.aborted) throw createAbortError();
      const client = new AcpSessionClient(c);
      try {
        await client.initialize();
        const sessionId = await client.createSession();
        const models = client.getModels();
        if (c.reportEfforts) {
          await client.probeEfforts(sessionId, models, (modelId, efforts) =>
            c.reportEfforts?.(modelId, efforts),
          );
        }
        return models;
      } finally {
        await client.close();
      }
    },

    async run(job: Job, c: Context): Promise<string> {
      if (job.target.provider !== "antigravity") {
        throw new Error(`Invalid provider for agy adapter: "${job.target.provider}"`);
      }
      if (c.signal.aborted) throw createAbortError();

      const client = new AcpSessionClient(c, verifyMode);
      try {
        await client.initialize();
        const sessionId = await client.createSession();
        await client.selectModel(sessionId, job.target.modelId);
        const effort = job.target.effort;
        if (effort !== undefined) await client.selectEffort(sessionId, job.target.modelId, effort);
        return await client.prompt(sessionId, job.task);
      } finally {
        await client.close();
      }
    },
  };
}

// Older ACP fixtures report only a model. Production runs must also report the mode.
export const agy = createAgyAdapter(false);
export const verifiedAgy = createAgyAdapter(true);
