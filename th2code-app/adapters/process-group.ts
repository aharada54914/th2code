import * as NodeFS from "node:fs";
import * as NodePath from "node:path";
import * as NodeProcess from "node:process";
import * as NodeChildProcess from "node:child_process";

export const hostPlatform = NodeProcess.platform;

// A detached POSIX child is a session and process-group leader. Keep it
// referenced so the parent can still await shutdown. Never target a group on
// Windows, or for injected test doubles.
export const detached = hostPlatform !== "win32";

const groups = new WeakSet<NodeChildProcess.ChildProcess>();
const supervised = new WeakSet<NodeChildProcess.ChildProcess>();

// Resolve only from the application, never the project, PATH or CLI settings.
function macHelper() {
  const base = import.meta.dirname;
  const parent = NodePath.dirname(base);
  if (NodePath.basename(parent) === "app.asar")
    return NodePath.join(process.resourcesPath, "th2-mac-job");
  const replay = NodePath.basename(base) === "replay" && NodePath.basename(parent) === ".audit";
  return NodePath.join(
    replay ? NodePath.dirname(parent) : parent,
    "native-bin",
    NodeProcess.arch,
    "th2-mac-job",
  );
}

// Bundled into main.cjs so ASAR and source use identical code. Neither cwd nor
// PATH chooses the interpreter. Only the CLI inherits the caller's PATH lookup.
const python = "/usr/bin/python3";
const supervisor = String.raw`
import ctypes, os, signal, sys, time

if sys.version_info < (3, 9) or not hasattr(os, "waitid"):
    os._exit(125)

events = {signal.SIGTERM, signal.SIGCHLD}
previous = signal.pthread_sigmask(signal.SIG_BLOCK, events)
signal.signal(signal.SIGCHLD, signal.SIG_DFL)
prctl = ctypes.CDLL(None).prctl
if (prctl(36, 1, 0, 0, 0) or                  # PR_SET_CHILD_SUBREAPER
    prctl(1, signal.SIGTERM, 0, 0, 0) or      # PR_SET_PDEATHSIG
    os.getppid() != int(sys.argv[1])):
    os._exit(125)

children = "/proc/thread-self/children"
with open(children) as f:
    f.read()
leader = os.fork()
if not leader:
    try:
        signal.signal(signal.SIGPIPE, signal.SIG_DFL)
        signal.pthread_sigmask(signal.SIG_SETMASK, previous)
        os.execvp(sys.argv[2], sys.argv[2:])
    except OSError:
        os._exit(127)
for fd in range(3):
    os.close(fd)

result = 125
while True:
    pid, status = os.waitpid(-1, os.WNOHANG)
    if pid == leader:
        result = os.waitstatus_to_exitcode(status)
        break
    if not pid and signal.sigwait(events) == signal.SIGTERM:
        break

# Each generation becomes our direct children when its parents die. Never
# signal a group or trust procfs alone. waitid validates kernel ownership,
# and this single thread retains even exited children until the next reap.
def unconfirmed():
    # Preserve all CLI exit codes, including 126.
    signal.signal(signal.SIGUSR1, signal.SIG_DFL)
    signal.pthread_sigmask(signal.SIG_UNBLOCK, {signal.SIGUSR1})
    signal.raise_signal(signal.SIGUSR1)

deadline = time.monotonic() + 5
while True:
    try:
        while os.waitpid(-1, os.WNOHANG)[0]:
            pass
    except ChildProcessError:
        os._exit(result if result >= 0 else 128 - result)
    if time.monotonic() >= deadline:
        unconfirmed()
    with open(children) as f:
        for pid in map(int, f.read().split()):
            try:
                if pid > 1 and os.waitid(os.P_PID, pid, os.WEXITED | os.WNOHANG | os.WNOWAIT) is None:
                    os.kill(pid, signal.SIGKILL)
            except (ChildProcessError, ProcessLookupError):
                pass
            except PermissionError:
                continue
    signal.sigtimedwait(events, 0.01)
`;

// Query only numeric ownership information, never command lines or environment.
// The leader must still be our direct child. Recheck ancestry before signaling
// any independently led group, deepest first, while the CLI is still alive.
function descendants(root: number, skipDirect: boolean) {
  const rows = NodeChildProcess.execFileSync(
    "/bin/ps",
    ["-U", String(process.getuid!()), "-o", "pid=,ppid=,pgid="],
    {
      encoding: "utf8",
      env: { LC_ALL: "C" },
      cwd: "/",
      timeout: 500,
      killSignal: "SIGKILL",
      stdio: ["ignore", "pipe", "ignore"],
    },
  );
  const children = new Map<number, number[]>();
  const leaders = new Set<number>();
  for (const line of rows.trim().split("\n")) {
    if (!/^\s*\d+\s+\d+\s+\d+\s*$/.test(line)) throw Error("プロセス情報が不正です");
    const [pid, parent, group] = line.trim().split(/\s+/).map(Number);
    if (pid <= 1 || pid === process.pid) continue;
    if (pid === group) leaders.add(pid);
    const list = children.get(parent) ?? [];
    list.push(pid);
    children.set(parent, list);
  }
  const found = new Map<number, string>();
  if (!leaders.has(root) || !children.get(process.pid)?.includes(root))
    throw Error("管理対象の親子関係を確認できません");
  const queue: [number, string][] = [[root, String(root)]];
  const seen = new Set([root]);
  for (const [parent, path] of queue) {
    for (const pid of children.get(parent) ?? []) {
      if (seen.has(pid)) continue;
      seen.add(pid);
      const chain = path + "/" + pid;
      queue.push([pid, chain]);
      // The native supervisor owns its direct CLI group.
      if (leaders.has(pid) && !(skipDirect && parent === root)) found.set(pid, chain);
    }
  }
  return found;
}

export function stopSubgroups(child: NodeChildProcess.ChildProcess) {
  const root = child.pid;
  const stopped: number[] = [];
  if (!groups.has(child) || !root || child.exitCode !== null || child.signalCode !== null)
    return stopped;
  const native = supervised.has(child);
  if (native && hostPlatform !== "darwin") return stopped;
  const first = descendants(root, native);
  if (!first.size) return stopped;
  const confirmed = descendants(root, native);
  let uncertain = confirmed.size !== first.size;
  for (const [pid, path] of [...first].reverse()) {
    if (confirmed.get(pid) !== path) {
      uncertain = true;
      continue;
    }
    try {
      process.kill(-pid, "SIGKILL");
      stopped.push(pid);
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== "ESRCH") uncertain = true;
    }
  }
  if (uncertain) throw Error("停止対象の再確認に失敗しました");
  return stopped;
}

// Consume ownership only after the signal succeeds. A second kill on leader
// exit can hit a disappearing process group (EPERM on macOS).
export function terminateOwnedGroup(child: NodeChildProcess.ChildProcess) {
  const pid = child.pid;
  if (!groups.has(child) || !pid || pid <= 1) throw Error("未管理のプロセスです");
  if (supervised.has(child)) {
    if (!child.kill("SIGTERM")) throw Error("CLI を停止できません");
    return;
  }
  process.kill(-pid, "SIGKILL");
  groups.delete(child);
}

export function ownGroup<T extends NodeChildProcess.ChildProcess>(
  child: T,
  signal?: AbortSignal,
): T {
  const pid = child.pid;
  if (detached && pid && pid > 1) {
    groups.add(child);
    if (
      (hostPlatform === "linux" &&
        child.spawnfile === python &&
        child.spawnargs[4] === supervisor) ||
      (hostPlatform === "darwin" &&
        child.spawnfile === macHelper() &&
        child.spawnargs[1] === String(process.pid))
    ) {
      supervised.add(child);
      // Keep the supervisor alive until its TERM cleanup finishes.
      const kill = child.kill.bind(child);
      child.kill = (sig) => kill(sig === "SIGKILL" || sig === 9 ? "SIGTERM" : sig);
      let uncertain = false;
      const cancel = () => {
        // Stop independent sessions before adapters close the CLI's stdin.
        if (hostPlatform === "darwin") {
          try {
            stopSubgroups(child);
          } catch {
            uncertain = true;
          }
        }
        child.kill("SIGTERM");
      };
      signal?.addEventListener("abort", cancel, { once: true });
      child.once("exit", (_code, reason) => {
        groups.delete(child);
        signal?.removeEventListener("abort", cancel);
        if (uncertain || (reason && reason !== "SIGTERM"))
          child.emit("error", Error("CLI 子プロセスの停止を確認できません"));
      });
      if (signal?.aborted) cancel();
      return child;
    }
    let uncertain = false;
    const cancel = () => {
      try {
        stopSubgroups(child);
      } catch {
        uncertain = true;
      }
    };
    signal?.addEventListener("abort", cancel, { once: true });
    // A helper can hold a pipe open past leader exit, so close is too late.
    child.once("exit", () => {
      signal?.removeEventListener("abort", cancel);
      if (!groups.has(child)) return;
      try {
        terminateOwnedGroup(child);
      } catch (err) {
        if ((err as NodeJS.ErrnoException).code !== "ESRCH") uncertain = true;
      }
      // An early error event would make the adapter skip killing its leader.
      if (uncertain) child.emit("error", new Error("CLI 子プロセスの停止を確認できません"));
    });
  }
  return child;
}

// Only absolute native executables are allowed. Do not interpret a project-relative
// PATH entry or launch a command shim via cmd.exe.
export function windowsExe(
  command: string,
  env: NodeJS.ProcessEnv,
  isFile = (p: string) => {
    try {
      return NodeFS.statSync(p, { throwIfNoEntry: false })?.isFile() ?? false;
    } catch {
      return false;
    }
  },
) {
  const absolute = (p: string) => /^[a-z]:[\\/]/i.test(p) && !/[:"\x00-\x1f]/.test(p.slice(2));
  if (absolute(command) && /\.exe$/i.test(command) && isFile(command)) return command;
  if (/^[a-z0-9_-]+$/i.test(command)) {
    const dirs = (env.PATH ?? env.Path ?? "").split(";");
    const home = env.USERPROFILE || env.HOME;
    if (home && absolute(home) && ["agy", "codex", "claude"].includes(command)) {
      dirs.push(NodePath.win32.join(home, ".local", "bin"));
      if (command === "codex") dirs.push(NodePath.win32.join(home, ".codex", "bin"));
    }
    for (const entry of dirs) {
      const dir = entry.replace(/^"([^"]+)"$/, "$1");
      if (!absolute(dir)) continue;
      const p = NodePath.win32.join(dir, command + ".exe");
      if (isFile(p)) return p;
    }
    if (command === "codex" && env.APPDATA && absolute(env.APPDATA)) {
      const modules = NodePath.win32.join(env.APPDATA, "npm", "node_modules", "@openai", "codex");
      for (const root of [
        NodePath.win32.join(modules, "node_modules", "@openai", "codex-win32-x64"),
        modules,
      ]) {
        const exe = NodePath.win32.join(
          root,
          "vendor",
          "x86_64-pc-windows-msvc",
          "codex",
          "codex.exe",
        );
        if (isFile(exe)) return exe;
      }
    }
  }
  throw Error("Windows の CLI にはローカルの .exe が必要です");
}

export function ownedCommand(
  command: string,
  args: string[],
  env: NodeJS.ProcessEnv,
): [string, string[]] {
  if (hostPlatform === "linux") {
    try {
      NodeFS.accessSync(python, NodeFS.constants.X_OK);
      if (!NodeFS.statSync(python).isFile()) throw Error();
    } catch {
      throw Error("Linux CLI の管理には /usr/bin/python3（3.9 以上）が必要です");
    }
    return [python, ["-I", "-S", "-c", supervisor, String(process.pid), command, ...args]];
  }
  if (hostPlatform === "darwin") {
    const helper = macHelper();
    try {
      if (!NodeFS.lstatSync(helper).isFile()) throw Error();
      NodeFS.accessSync(helper, NodeFS.constants.X_OK);
    } catch {
      throw Error("macOS のプロセス管理機能を確認できません");
    }
    return [helper, [String(process.pid), command, ...args]];
  }
  if (detached) return [command, args];
  const file = windowsExe(command, env);
  const base = import.meta.dirname;
  const helper =
    NodePath.win32.basename(NodePath.win32.dirname(base)) === "app.asar"
      ? NodePath.join(process.resourcesPath, "th2-job.exe")
      : NodePath.join(base, "..", "native-bin", NodeProcess.arch, "th2-job.exe");
  if (!NodeFS.statSync(helper).isFile()) throw Error("Windows のプロセス管理機能を確認できません");
  return [helper, [String(process.pid), file, ...args]];
}
