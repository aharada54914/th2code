import { randomUUID } from "node:crypto";
import { spawn } from "node:child_process";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { detached, ownedCommand, ownGroup } from "../adapters/process-group.ts";
import { guardExternal, cliEnvironment, context, cleanup } from "./engine.ts";
import type { WorkJob, Step } from "../work.ts";
import { gemini } from "../adapters/gemini.ts";
import { localProtocol, type Confirm } from "./localProtocol.ts";

export function launchSpec(step: Step, paths: string[]) {
  const { command, model, servers } = step;
  const args = step.args ?? [];
  if (step.kind === "shell")
    return process.platform === "win32"
      ? { file: "cmd.exe", args: ["/d", "/s", "/c", command] }
      : { file: "/bin/sh", args: ["-c", command] };
  if (step.kind === "git") return { file: "git", args: [command, ...args] };
  if (step.kind !== "agent") return { file: command, args };
  const selection = model ? ["--model", model] : [];
  if (command === "codex") {
    const config = Object.entries(servers ?? {}).flatMap(([name, s]) => [
      "-c",
      "mcp_servers." +
        name +
        "={ command = " +
        JSON.stringify(s.command) +
        ", args = " +
        JSON.stringify(s.args) +
        " }",
    ]);
    return {
      file: "codex",
      args: [
        ...config,
        "exec",
        "--sandbox",
        "workspace-write",
        ...selection,
        ...paths.flatMap((p) => ["--image", p]),
        "-",
      ],
      stdin: step.input,
    };
  }
  if (command === "claude") {
    const mcp = servers ? ["--mcp-config", JSON.stringify({ mcpServers: servers })] : [];
    const content = [
      { type: "text", text: step.input },
      ...(step.images ?? []).map((i) => ({
        type: "image",
        source: {
          type: "base64",
          media_type: i.data.split(";")[0].slice(5),
          data: i.data.split(",")[1],
        },
      })),
    ];
    return {
      file: "claude",
      args: [
        "-p",
        "--permission-mode",
        "acceptEdits",
        ...selection,
        ...mcp,
        ...(step.images?.length
          ? ["--input-format", "stream-json", "--output-format", "stream-json", "--verbose"]
          : []),
      ],
      stdin: step.images?.length
        ? JSON.stringify({ type: "user", message: { role: "user", content } }) + "\n"
        : step.input,
    };
  }
  if (step.images?.length) throw Error("画像は Codex・Claude・対応する ACP を選択してください");
  if (servers && Object.keys(servers).length)
    throw Error("MCP は Codex・Claude・ACP で指定できます");
  // Keep prompts off the shell command line for providers with piped input.
  if (command === "opencode")
    return { file: command, args: ["run", ...selection], stdin: step.input };
  if (command === "pi") return { file: command, args: ["-p", ...selection], stdin: step.input };
  if (command === "gemini")
    return { file: command, args: ["-p", "-", ...selection], stdin: step.input };
  if (command === "cursor")
    return { file: "agent", args: ["--print", ...selection], stdin: step.input };
  throw Error("未登録の CLI です。ACP を選択してください");
}

type Job = WorkJob & { controller: AbortController; write?: (text: string) => void };
export class WorkJobs {
  private jobs = new Map<string, Job>();
  confirm: Confirm;
  constructor(confirm: Confirm) {
    this.confirm = confirm;
  }
  list(root: string) {
    return [...this.jobs.values()]
      .filter((j) => j.project === root)
      .map(({ controller, write, ...rest }) => rest)
      .reverse();
  }
  stopAll() {
    for (const j of this.jobs.values()) if (j.running) j.controller.abort();
  }
  control(root: string, id: string, text?: string) {
    const j = this.jobs.get(id);
    if (!j || !j.running || j.project !== root) throw Error("対象が終了しています");
    if (text === undefined) j.controller.abort();
    else if (j.write) {
      guardExternal(text);
      j.write(text + "\n");
    } else throw Error("入力を受け付けていません");
  }
  start(project: string, steps: Step[]) {
    if ([...this.jobs.values()].filter((j) => j.running).length >= 8)
      throw Error("同時実行は8件までです");
    const job: Job = {
      id: randomUUID(),
      title: steps
        .map((s) => s.command)
        .join(" → ")
        .slice(0, 120),
      project,
      running: true,
      output: "",
      controller: new AbortController(),
    };
    this.jobs.set(job.id, job);
    if (this.jobs.size > 40)
      for (const [id, j] of this.jobs)
        if (!j.running) {
          this.jobs.delete(id);
          break;
        }
    void this.run(job, steps);
    return job.id;
  }
  private async run(job: Job, steps: Step[]) {
    const emit = (s: string) => {
      const next = (job.output + s).slice(-256000);
      try {
        guardExternal(next);
        job.output = next;
      } catch {
        job.output = "[秘密値を含む出力を破棄しました]";
        job.controller.abort();
      }
    };
    const timer = setTimeout(() => job.controller.abort(), 4 * 3600000);
    let tmp = "";
    try {
      for (const [idx, step] of steps.entries()) {
        job.controller.signal.throwIfAborted();
        if (steps.length > 1) emit("\n[" + String(idx + 1) + "] " + step.command + "\n");
        const paths: string[] = [];
        if (step.images?.length) {
          for (const image of step.images) {
            const data = Buffer.from(image.data.split(",")[1], "base64");
            guardExternal(data);
            if (step.kind !== "agent" || step.command !== "codex") continue;
            if (!tmp) tmp = await mkdtemp(join(tmpdir(), "th2-media-"));
            const path = join(tmp, randomUUID() + "." + image.data.split(";")[0].slice(11));
            await writeFile(path, data, { mode: 0o600 });
            paths.push(path);
          }
        }
        const code = await this.execute(job, step, paths, emit);
        job.code = code;
        if (code !== 0) break;
      }
    } catch (e) {
      job.code = 1;
      emit("\n" + (job.controller.signal.aborted ? "停止しました" : String(e)));
    } finally {
      clearTimeout(timer);
      if (tmp)
        await rm(tmp, { recursive: true, force: true }).catch(() =>
          emit("\n添付の一時領域を削除できませんでした"),
        );
      job.running = false;
    }
  }
  private async execute(job: Job, step: Step, paths: string[], emit: (s: string) => void) {
    if (
      step.kind === "agent" &&
      (step.command === "gemini-api" || step.command === "gemini-secondary")
    ) {
      if (step.servers && Object.keys(step.servers).length)
        throw Error("この接続では MCP を利用できません");
      const c = context("gemini-api", job.controller.signal, step.command);
      try {
        const result = await gemini.run(
          {
            role: "custom",
            target: {
              provider: "gemini-api",
              connectionId: step.command,
              modelId: step.model ?? "",
            },
            task: step.input || "添付を説明してください",
            sessionId: job.id,
            runId: randomUUID(),
            attempt: 1,
            media: (step.images ?? []).map((i) => ({
              mimeType: i.data.split(";")[0].slice(5),
              data: i.data.split(",")[1],
            })),
            parentAgentId: null,
            agentId: job.id,
            workspaceId: job.id,
            contextManifestId: job.id,
            budgetId: job.id,
            baseRevision: "",
            scopeId: "attached files only",
          },
          c,
        );
        guardExternal(result);
        emit(result);
        return 0;
      } finally {
        cleanup(c);
      }
    }
    const spec = launchSpec(step, paths);
    const env: NodeJS.ProcessEnv = {
      ...cliEnvironment(),
      TERM: "xterm-256color",
      DO_NOT_TRACK: "1",
      OTEL_SDK_DISABLED: "true",
      DISABLE_TELEMETRY: "1",
      CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: "1",
    };
    for (const key of [
      "USER",
      "SHELL",
      "COMSPEC",
      "PATHEXT",
      "SSH_AUTH_SOCK",
      "GIT_SSH",
      "CODEX_HOME",
      "CLAUDE_CONFIG_DIR",
      "XDG_CONFIG_HOME",
      "XDG_DATA_HOME",
      "LC_ALL",
      "DISPLAY",
      "WAYLAND_DISPLAY",
      "XDG_RUNTIME_DIR",
    ])
      if (process.env[key]) env[key] = process.env[key];
    const [file, args] = ownedCommand(spec.file, spec.args, env);
    const controller = new AbortController();
    const signal = AbortSignal.any([job.controller.signal, controller.signal]);
    signal.throwIfAborted();
    const child = ownGroup(
      spawn(file, args, { cwd: job.project, env, stdio: "pipe", windowsHide: true, detached }),
      signal,
    );
    const finished = new Promise<number>((resolve, reject) => {
      child.once("error", reject);
      child.once("close", (code) => resolve(code ?? 1));
    });
    child.stdin.on("error", () => {});
    child.stderr.setEncoding("utf8").on("data", emit);
    try {
      if (step.kind === "mcp" || step.kind === "acp") {
        const protocol = localProtocol(child, step, job.project, emit, this.confirm, signal);
        await Promise.race([protocol, finished.then(() => protocol)]);
        controller.abort();
        await finished;
        job.controller.signal.throwIfAborted();
        return 0;
      }
      child.stdout.setEncoding("utf8").on("data", emit);
      if (step.kind === "shell") job.write = (text) => child.stdin.write(text);
      else child.stdin.end(spec.stdin);
      const code = await finished;
      job.controller.signal.throwIfAborted();
      return code;
    } finally {
      delete job.write;
      controller.abort();
    }
  }
}
