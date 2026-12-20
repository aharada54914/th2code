import { observeFrame } from "../adapters/desktop-mcp.ts";
import {
  ownedCommand,
  ownGroup,
  stopSubgroups,
  terminateOwnedGroup,
} from "../adapters/process-group.ts";
import { spawn } from "node:child_process";
import { accessSync, constants, mkdtempSync, realpathSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, isAbsolute, join } from "node:path";

import { setTimeout as delay } from "node:timers/promises";

async function groupGone(pid: number) {
  for (let i = 0; i < 100; i++) {
    try {
      process.kill(-pid, 0);
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code;
      if (code === "ESRCH") return true;
      if (code !== "EPERM") return false;
    }
    await delay(10);
  }
  return false;
}

const windows = process.platform === "win32";
function executablePath(input: string, name: string) {
  try {
    if (isAbsolute(input)) {
      const path = realpathSync(input);
      const matches = (p: string) =>
        windows ? basename(p).toLowerCase() === name + ".exe" : basename(p) === name;
      if (matches(input) && matches(path) && statSync(path).isFile()) {
        accessSync(path, constants.X_OK);
        return path;
      }
    }
  } catch {
    /* Keep private filesystem details out of renderer errors. */
  }
  throw Error(name + " の実行ファイルを選択してください");
}

function desktopEnv(cwd: string, source: "freefall" | "localdive") {
  const env: NodeJS.ProcessEnv = {};
  for (const key of [
    "PATH",
    "SystemRoot",
    "TEMP",
    "TMP",
    "TMPDIR",
    "LANG",
    "LC_ALL",
    "DISPLAY",
    "WAYLAND_DISPLAY",
    "XAUTHORITY",
    "XDG_RUNTIME_DIR",
    "XDG_SESSION_TYPE",
    "DBUS_SESSION_BUS_ADDRESS",
  ]) {
    if (process.env[key]) env[key] = process.env[key];
  }
  // Localdive records actions, including target names, under the platform data directory.
  Object.assign(env, {
    HOME: cwd,
    USERPROFILE: cwd,
    APPDATA: cwd,
    LOCALAPPDATA: cwd,
    XDG_DATA_HOME: cwd,
    XDG_CONFIG_HOME: cwd,
    XDG_CACHE_HOME: cwd,
    XDG_STATE_HOME: cwd,
    OTEL_SDK_DISABLED: "true",
    DO_NOT_TRACK: "1",
    PIP_DISABLE_PIP_VERSION_CHECK: "1",
    PYTHONDONTWRITEBYTECODE: "1",
    PYTHONNOUSERSITE: "1",
  });
  if (source === "freefall") env.FREEFALL_LOG_SESSIONS = "0";
  if (windows) {
    // platformdirs can resolve the real profile via the Windows shell API.
    env.WIN_PD_OVERRIDE_APPDATA = cwd;
    env.WIN_PD_OVERRIDE_LOCAL_APPDATA = cwd;
  }
  return env;
}

export class Desktop {
  private readonly enabled = { freefall: false, localdive: false };
  get optIn() {
    return { ...this.enabled };
  }
  setOptIn(source: "freefall" | "localdive", enabled: boolean) {
    this.enabled[source] = enabled;
    if (!enabled && this.source === source) this.stop();
  }
  async selectEnabled(...args: Parameters<Desktop["select"]>) {
    const [source, , request] = args;
    if (!this.enabled[source] || (request && source !== "localdive"))
      throw Error("このPC操作は無効です");
    await this.select(...args);
  }

  private started = 0;
  private elapsed = 0;
  private source = "";
  private digest = "";
  get report() {
    return {
      source: this.source,
      elapsedMs: this.cancel ? Date.now() - this.started : this.elapsed,
      digest: this.digest,
    };
  }
  private steps: string[] = [];
  get actions() {
    return this.steps.slice();
  }
  private label = "未起動";
  private cancel?: (timeout: boolean) => void;
  private selecting?: AbortController;
  private closing?: Promise<void>;
  private disconnect?: () => void;
  private disposed = false;
  async select(
    source: "freefall" | "localdive",
    pick: () => Promise<string | undefined>,
    request?: { task: string; dryRun: boolean },
    confirm?: (path: string) => Promise<boolean>,
  ) {
    this.assertIdle();
    const controller = new AbortController();
    this.selecting = controller;
    this.steps = [];
    this.digest = "";
    this.source = source;
    this.elapsed = 0;
    this.label = "選択中";
    let path: string | undefined;
    try {
      path = await pick();
      if (!path || controller.signal.aborted) return;
      if (request && !request.dryRun) {
        this.label = "操作確認中";
        if (!confirm || !(await confirm(path)) || controller.signal.aborted) return;
      }
    } finally {
      this.selecting = undefined;
      this.label = controller.signal.aborted ? "停止済み" : "キャンセル";
    }
    if (request) this.run(path, request.task, request.dryRun);
    else this.observe(path, source);
  }
  private assertIdle() {
    if (this.disposed) throw Error("終了中です");
    if (this.selecting || this.cancel) throw Error("PC操作は実行中です");
  }
  shutdown() {
    this.disposed = true;
    this.stop();
    // Detached descendants may still hold inherited pipe handles. Do not
    // wait for unrelated writers while quitting. Still await child close.
    this.disconnect?.();
    return this.closing;
  }
  get status() {
    return this.label;
  }
  stop() {
    if (this.selecting) {
      this.selecting.abort();
      this.label = "停止済み";
    }
    this.cancel?.(false);
  }
  run(executable: string, task: string, dryRun: boolean) {
    return this.start(executable, task, dryRun, false);
  }
  observe(executable: string, source: "freefall" | "localdive" = "freefall") {
    return this.start(executable, "observe", true, source);
  }
  private start(
    executable: string,
    task: string,
    dryRun: boolean,
    mcp: false | "freefall" | "localdive",
  ) {
    this.assertIdle();
    const name = mcp || "localdive";
    if (
      typeof task !== "string" ||
      !task.trim() ||
      task.length > 2000 ||
      /[\p{Cc}\p{Zl}\p{Zp}]/u.test(task) ||
      typeof dryRun !== "boolean"
    )
      throw Error("操作内容を2000文字以内の1行で入力してください");
    const file = executablePath(executable, name);

    const cwd = mkdtempSync(join(realpathSync(tmpdir()), "th2-pc-"));
    const env = desktopEnv(cwd, name);
    const cleanup = () => {
      try {
        rmSync(cwd, { recursive: true, force: true });
      } catch {
        this.label = "一時領域の削除失敗";
      }
    };
    const args = mcp
      ? ["mcp"]
      : ["do", "--profile", "balanced", ...(dryRun ? ["--dry-run"] : []), "--", task];
    let child: ReturnType<typeof spawn>;
    try {
      child = ownGroup(
        spawn(...ownedCommand(file, args, env), {
          cwd,
          env,
          stdio: [mcp ? "pipe" : "ignore", "pipe", "ignore"],
          shell: false,
          windowsHide: true,
          detached: !windows,
        }),
      );
    } catch {
      cleanup();
      throw Error(name + " を起動できません");
    }
    this.steps = [];
    this.source = name;
    this.started = Date.now();
    this.digest = "";
    const names = new Map(
      Object.entries({
        click: "クリック",
        type_text: "文字入力",
        scroll: "スクロール",
        press_keys: "キー操作",
        drag: "ドラッグ",
        open: "開く",
        wait: "待機",
        done: "完了",
      }),
    );
    let tail = "";
    if (!mcp)
      child.stdout?.on("data", (chunk: Buffer) => {
        const rows = (tail + chunk.toString("latin1")).split(/\r?\n/);
        const last = rows.pop() ?? "";
        tail = last.length > 80 ? "#" : last;
        for (const line of rows) {
          const action = /^([a-z_]+): done$/.exec(line);
          const name = action && names.get(action[1]);
          if (name && this.steps.length < 25) this.steps.push(name);
        }
      });
    this.label = dryRun ? "試行中" : "実行中";
    let terminal = "";
    let stoppedGroups: number[] = [];
    const timer = setTimeout(() => this.cancel?.(true), 120000);
    timer.unref();
    this.cancel = (timeout) => {
      if (terminal || !child.pid || child.exitCode !== null || child.signalCode !== null) return;
      this.label = "停止中";
      terminal = timeout ? "時間切れ" : "停止済み";
      try {
        if (windows) {
          if (!child.kill("SIGKILL")) throw Error();
        } else {
          try {
            stoppedGroups = stopSubgroups(child);
          } catch {
            terminal = "子プロセスの停止未確認";
          }
          terminateOwnedGroup(child);
          stoppedGroups.push(child.pid);
        }
      } catch {
        this.label = terminal = "子プロセスの停止未確認";
        child.kill("SIGKILL");
      }
    };
    let frame = "";
    if (mcp)
      observeFrame(
        mcp,
        child,
        (hash) => {
          frame = hash;
        },
        () => {
          if (!terminal) {
            this.cancel?.(false);
            terminal = "画面取得失敗";
          }
        },
      );
    child.on("error", () => {
      terminal = "起動・停止失敗";
    });
    this.disconnect = () => {
      child.stdin?.destroy();
      child.stdout?.destroy();
    };
    let finished!: () => void;
    this.closing = new Promise<void>((resolve) => {
      finished = resolve;
    });
    child.once("close", async (code) => {
      clearTimeout(timer);
      if ((await Promise.all(stoppedGroups.map(groupGone))).includes(false))
        terminal = "子プロセスの停止未確認";
      this.elapsed = Date.now() - this.started;
      this.cancel = undefined;
      if (mcp && !terminal && code === 0 && frame) {
        this.steps = ["画面取得"];
        this.digest = frame;
      }
      this.label =
        terminal || (code !== 0 || (mcp && !frame) ? "実行失敗" : dryRun ? "試行終了" : "実行終了");
      cleanup();
      this.disconnect = undefined;
      this.closing = undefined;
      finished();
    });
  }
}
