import { claudeAccount, observeClaudeQuota } from "./claude-quota.ts";
import { detached, ownGroup, ownedCommand } from "./process-group.ts";
import { tokenSum } from "./usage.ts";
import { spawn } from "node:child_process";
import type { Readable, Writable } from "node:stream";

import type { Adapter, Context, Job } from "../contract.ts";

/**
 * 公式 Claude Code CLI を `--output-format stream-json` で駆動する。
 * - ネイティブツールは無効（`--tools ""`）。ツール呼出しが流れてきたら即座に失敗させる。
 * - MCP・スラッシュコマンド・セッション保存を使わない。
 * - プロセスは必ず終了を待ってから結果を返す（孤児プロセスを残さない）。
 */

const CLAUDE_BIN = "claude";

const MODEL_RE = /^[A-Za-z0-9][A-Za-z0-9._:\-[\]]*$/;
const KILL_GRACE_MS = 3000;
const STDERR_KEEP = 2000;

/** 他社向けの秘密値を Claude の子プロセスへ渡さない。 */
const FOREIGN_SECRET = /^(OPENAI|CODEX|GEMINI|GOOGLE|AZURE_OPENAI|ANTIGRAVITY)_/i;

export type ChildLike = {
  stdin: Writable;
  stdout: Readable;
  stderr: Readable;
  kill(signal?: NodeJS.Signals): boolean;
  on(event: "error", listener: (error: Error) => void): unknown;
  on(
    event: "close",
    listener: (code: number | null, signal: NodeJS.Signals | null) => void,
  ): unknown;
};

export type Spawn = (
  command: string,
  args: string[],
  options: { cwd: string; env: NodeJS.ProcessEnv; signal?: AbortSignal },
) => ChildLike;

const realSpawn: Spawn = (command, args, options) =>
  ownGroup(
    spawn(...ownedCommand(command, args, options.env), {
      cwd: options.cwd,
      env: options.env,
      stdio: ["pipe", "pipe", "pipe"],
      windowsHide: true,
      detached,
    }),
    options.signal,
  );

function buildArgs(model: string): string[] {
  return [
    "-p",
    "--output-format",
    "stream-json",
    "--verbose",
    "--tools",
    "",
    "--max-turns",
    "1",
    "--no-session-persistence",
    "--strict-mcp-config",
    "--disable-slash-commands",
    "--model",
    model,
  ];
}

function buildEnv(base: NodeJS.ProcessEnv, key: string | undefined): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = {};
  for (const [name, value] of Object.entries(base)) {
    if (value === undefined || FOREIGN_SECRET.test(name)) continue;
    env[name] = value;
  }
  if (key) env.ANTHROPIC_API_KEY = key;
  return env;
}

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null;
}

type Outcome = { code: number | null; stderr: string };

/** 終了を待つ。中断・失敗時は SIGTERM→猶予後 SIGKILL。 */
function drive(
  spawnFn: Spawn,
  args: string[],
  input: string | undefined,
  c: Context,
  onLine: (line: string, fail: (e: Error) => void) => void,
): Promise<Outcome> {
  return new Promise<Outcome>((resolve, reject) => {
    const child = spawnFn(CLAUDE_BIN, args, {
      cwd: c.cwd,
      env: buildEnv(c.env, c.key),
      signal: c.signal,
    });
    let failure: Error | undefined;
    let settled = false;
    let buffer = "";
    let stderr = "";
    let escalate: NodeJS.Timeout | undefined;

    const redact = (text: string) => (c.key ? text.split(c.key).join("[redacted]") : text);

    const finish = (code: number | null) => {
      if (settled) return;
      settled = true;
      if (escalate) clearTimeout(escalate);
      c.signal.removeEventListener("abort", onAbort);
      if (failure) reject(failure);
      else resolve({ code, stderr: redact(stderr) });
    };

    const fail = (error: Error) => {
      if (failure) return;
      failure = error;
      child.kill("SIGTERM");
      escalate = setTimeout(() => child.kill("SIGKILL"), KILL_GRACE_MS);
      escalate.unref();
    };

    const onAbort = () => fail(new Error("cancelled: 停止要求を受けたため Claude を終了しました"));

    child.on("error", (error) => {
      failure ??= error;
      finish(null);
    });
    child.on("close", (code) => {
      if (buffer.trim() !== "" && !failure) onLine(buffer, fail);
      buffer = "";
      finish(code);
    });

    child.stderr.setEncoding("utf8");
    child.stderr.on("data", (chunk: string) => {
      stderr = (stderr + chunk).slice(-STDERR_KEEP);
    });
    child.stdout.setEncoding("utf8");
    child.stdout.on("data", (chunk: string) => {
      buffer += chunk;
      let newline = buffer.indexOf("\n");
      while (newline >= 0) {
        const line = buffer.slice(0, newline);
        buffer = buffer.slice(newline + 1);
        if (line.trim() !== "" && !failure) onLine(line, fail);
        newline = buffer.indexOf("\n");
      }
    });

    child.stdin.on("error", () => {
      /* 子が先に終了した場合の EPIPE は close 側で扱う */
    });
    child.stdin.end(input);

    c.signal.addEventListener("abort", onAbort, { once: true });
    if (c.signal.aborted) onAbort();
  });
}

type Final = { isError: boolean; subtype: string; text: string };

export function createClaude(deps: { spawn: Spawn }): Adapter {
  return {
    async models(c) {
      c.signal.throwIfAborted();
      const outcome = await drive(deps.spawn, ["--version"], undefined, c, () => undefined);
      if (outcome.code !== 0) {
        throw new Error(`Claude CLI を実行できません（終了コード ${outcome.code}）`);
      }
      const models = new Set<string>();
      const init =
        JSON.stringify({
          type: "control_request",
          request_id: "init",
          request: { subtype: "initialize" },
        }) + "\n";
      const probe = await drive(
        deps.spawn,
        [
          "-p",
          "--input-format",
          "stream-json",
          "--output-format",
          "stream-json",
          "--verbose",
          "--tools",
          "",
          "--strict-mcp-config",
          "--no-session-persistence",
          "--disable-slash-commands",
        ],
        init,
        c,
        (line, fail) => {
          try {
            const msg = JSON.parse(line);
            if (msg.type === "control_response" && msg.response?.request_id === "init")
              for (const entry of msg.response.response.models) {
                const value = entry?.value;
                if (typeof value === "string" && value !== "default" && MODEL_RE.test(value)) {
                  models.add(value);
                  // 初期化応答が明示した effort のみ。未提示なら送らない。
                  const levels =
                    entry.supportsEffort === true && Array.isArray(entry.supportedEffortLevels)
                      ? entry.supportedEffortLevels.filter(
                          (e: unknown): e is string => typeof e === "string",
                        )
                      : [];
                  c.reportEfforts?.(value, levels);
                }
              }
          } catch {
            fail(Error("Claude 初期化応答が不正です"));
          }
        },
      );
      if (probe.code !== 0 || !models.size) throw Error("Claude モデル候補取得失敗");
      return [...models];
    },

    async run(job: Job, c: Context) {
      if (job.target.provider !== "claude-code") {
        throw new Error(
          `誤配: claude アダプターに ${job.target.provider} 宛てのジョブが届きました`,
        );
      }
      const model = job.target.modelId;
      if (!MODEL_RE.test(model)) throw new Error(`不正なモデルID: ${model}`);
      const effort = job.target.effort;
      if (
        effort !== undefined &&
        !(c.supportedEfforts ?? ["low", "medium", "high"]).includes(effort)
      )
        throw new Error("Claude では指定した推論レベルを利用できません");
      c.signal.throwIfAborted();

      const account =
        !c.key && job.target.connectionId === "claude-code" ? claudeAccount(c.env) : undefined;
      let quotaUpdate: Promise<void> | undefined;
      const texts: string[] = [];
      const seen: { final?: Final; tokens?: number } = {};

      const outcome = await drive(
        deps.spawn,
        [...buildArgs(model), ...(job.target.effort ? ["--effort", job.target.effort] : [])],
        job.task,
        c,
        (line, fail) => {
          let message: unknown;
          try {
            message = JSON.parse(line);
          } catch {
            fail(new Error("stream-json が壊れています（JSON として読めない行）"));
            return;
          }
          if (!isRecord(message)) {
            fail(new Error("stream-json が壊れています（オブジェクトではない行）"));
            return;
          }
          if (message.type === "rate_limit_event" && account) {
            const info = message.rate_limit_info;
            const now = Date.now();
            quotaUpdate = account.then((id) => {
              if (id) observeClaudeQuota(id, info, now, model);
            });
          } else if (
            message.type === "assistant" &&
            isRecord(message.message) &&
            Array.isArray(message.message.content)
          ) {
            for (const block of message.message.content) {
              if (!isRecord(block)) continue;
              if (block.type === "tool_use") {
                fail(new Error(`ネイティブツールの呼出しを拒否しました: ${String(block.name)}`));
                return;
              }
              if (block.type === "text" && typeof block.text === "string" && block.text !== "") {
                texts.push(block.text);
                c.emit(block.text);
              }
            }
          } else if (message.type === "result") {
            const subtype = typeof message.subtype === "string" ? message.subtype : "";
            const u = message.usage;
            seen.tokens =
              !seen.final && isRecord(u)
                ? tokenSum(
                    u.input_tokens,
                    u.cache_read_input_tokens,
                    u.cache_creation_input_tokens,
                    u.output_tokens,
                  )
                : NaN;
            seen.final = {
              isError: message.is_error === true || (subtype !== "" && subtype !== "success"),
              subtype,
              text: typeof message.result === "string" ? message.result : "",
            };
          }
        },
      );

      if (quotaUpdate) await quotaUpdate;
      const tail = outcome.stderr.trim().slice(-300);
      const final = seen.final;
      if (!final) {
        throw new Error(
          `Claude が結果を返さず終了しました（終了コード ${outcome.code}）${tail ? `: ${tail}` : ""}`,
        );
      }
      if (seen.tokens !== undefined) c.reportTokens?.(seen.tokens);
      c.signal.throwIfAborted();
      if (final.isError) {
        throw new Error(
          `Claude がエラーを返しました（${final.subtype || "error"}）${final.text ? `: ${final.text}` : ""}`,
        );
      }
      if (outcome.code !== 0) {
        throw new Error(`Claude の終了コードが ${outcome.code} でした${tail ? `: ${tail}` : ""}`);
      }
      return final.text !== "" ? final.text : texts.join("\n");
    },
  };
}

export const claude: Adapter = createClaude({ spawn: realSpawn });
