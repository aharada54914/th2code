"""Native desktop sampler. Requires two instrumented packaged executables, in Electron/Tauri order.

Use fresh profiles (no OS cache flush). The shell writes TH2_BENCH_DIR/ready after
the first successful host state and two animation frames on the mounted UI.
"""
import argparse
from contextlib import contextmanager
import ctypes
import json
import os
from pathlib import Path
import platform
import signal
import statistics
import subprocess
import sys
import tempfile
import time


def package(executable):
    if sys.platform == "darwin":
        root = executable.parents[2]
        if root.suffix != ".app" or executable.parent != root / "Contents/MacOS":
            raise ValueError("Expected a packaged .app/Contents/MacOS executable")
    elif executable.suffix.lower() == ".appimage":
        root = executable
    elif sys.platform == "linux" and executable.name == "th2code":
        root = executable.parent.parent
        if executable.parent.name != "bin" or not (root / "lib/th2code/runtime").is_dir():
            raise ValueError("Expected a dedicated Linux installation with bin/th2code and lib/th2code/runtime")
    else:
        root = executable.parent  # dedicated unpacked installation directory
    files = [root] if root.is_file() else root.rglob("*")
    size = sum(p.stat().st_size for p in files if not p.is_symlink() and p.is_file())
    return dict(path=str(root), logicalFileBytes=size)


def processes():
    if os.name == "nt":
        cmd = ("Get-CimInstance Win32_Process | ForEach-Object { "
               '"$($_.ProcessId) $($_.ParentProcessId) $($_.WorkingSetSize) $($_.Name)" }')
        args = ["powershell.exe", "-NoProfile", "-NonInteractive", "-Command", cmd]
        scale = 1
    else:
        args = ["ps", "-axo", "pid=,ppid=,rss=,comm="]
        scale = 1024
    output = subprocess.check_output(args, timeout=15, text=True, errors="replace")
    rows = {}
    for line in output.splitlines():
        pid, parent, rss, *name = line.split(None, 3)
        rows[int(pid)] = (int(parent), int(rss) * scale, Path(name[0]).name if name else "")
    return rows


def sample(root, rows, baseline=None):
    tree = {root}
    while True:
        children = {pid for pid, (parent, _, _) in rows.items() if parent in tree} - tree
        if not children:
            break
        tree.update(children)
    helpers = set()
    attribution = "tree"
    if sys.platform == "darwin":
        # WebKit XPC services are parented by launchd. Never sum all system WebKit processes.
        owner = getattr(ctypes.CDLL(None), "responsibility_get_pid_responsible_for_pid", None)
        if owner:
            helpers = {pid for pid, (_, _, name) in rows.items() if pid not in tree
                       and name.startswith("com.apple.WebKit.") and owner(pid) in tree}
            if helpers:
                attribution = "direct"
            # A process launched from a terminal can inherit the launcher's
            # responsibility PID. Accept only one fresh, unambiguous XPC trio.
            elif baseline is not None and owner(root) > 0:
                candidates = {pid for pid, (_, _, name) in rows.items()
                              if pid not in baseline and pid not in tree and
                              name.startswith("com.apple.WebKit.") and owner(pid) == owner(root)}
                kinds = sorted(rows[p][2].split(".")[-1] for p in candidates)
                if kinds == ["GPU", "Networking", "WebContent"]:
                    helpers = candidates
                    attribution = "new shared-responsibility trio (estimate)"
    return dict(webKitAttribution=attribution, treeProcesses=len(tree), treeRssBytes=sum(rows[p][1] for p in tree),
                treeWebKit=sorted(rows[p][2] for p in tree if rows[p][2].startswith("WebKit")),
                extraWebKit=[dict(name=rows[p][2], rssBytes=rows[p][1]) for p in sorted(helpers)],
                observedRssBytes=sum(rows[p][1] for p in tree | helpers))


def environment(home):
    keys = ("PATH", "LANG", "LC_ALL", "SystemRoot", "WINDIR", "COMSPEC", "PATHEXT",
            "DISPLAY", "WAYLAND_DISPLAY", "XDG_RUNTIME_DIR", "XAUTHORITY", "DBUS_SESSION_BUS_ADDRESS")
    env = {k: os.environ[k] for k in keys if k in os.environ}
    for key in ("HOME", "CFFIXED_USER_HOME", "USERPROFILE"):
        env[key] = home
    for key in ("XDG_DATA_HOME", "XDG_CACHE_HOME", "XDG_CONFIG_HOME", "XDG_STATE_HOME",
                "APPDATA", "LOCALAPPDATA", "TMP", "TEMP", "TMPDIR"):
        folder = Path(home, key)
        folder.mkdir()
        env[key] = str(folder) + os.sep
    profile = Path(home, "profile")
    profile.mkdir()
    env["TH2_BENCH_DIR"] = str(profile)
    env["WEBVIEW2_USER_DATA_FOLDER"] = str(Path(home, "webview2"))
    return env


def stop(child):
    if os.name == "nt":
        if child.poll() is None:
            subprocess.run(["taskkill", "/PID", str(child.pid), "/T", "/F"],
                           stdout=subprocess.DEVNULL, timeout=10, check=True)
    else:
        try:
            os.killpg(child.pid, signal.SIGTERM)
            try:
                child.wait(timeout=3)
            except subprocess.TimeoutExpired:
                os.killpg(child.pid, signal.SIGKILL)
        except ProcessLookupError:
            pass
    child.wait(timeout=5)


@contextmanager
def temporary_home():
    directory = tempfile.TemporaryDirectory(prefix="th2-bench-")
    try:
        yield directory.name
    finally:
        # Windows may release WebView2 file handles a little after taskkill returns.
        deadline = time.monotonic() + 5
        while True:
            try:
                directory.cleanup()
                break
            except OSError as error:
                if getattr(error, "winerror", None) not in (32, 33, 145) or time.monotonic() >= deadline:
                    raise
                time.sleep(0.1)


def run(binary, idle):
    with temporary_home() as home:
        env = environment(home)
        marker = Path(env["TH2_BENCH_DIR"], "ready")
        baseline = set(processes()) if sys.platform == "darwin" else None
        start = time.perf_counter()
        child = subprocess.Popen([binary], cwd=home, env=env, start_new_session=os.name != "nt",
                                 stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL)
        try:
            while not marker.is_file():
                if child.poll() is not None or time.perf_counter() - start > 30:
                    raise RuntimeError(f"{binary.name}: missing ready marker, exit={child.returncode}")
                time.sleep(0.002)
            ready_ms = (time.perf_counter() - start) * 1000
            time.sleep(idle)
            memory = sample(child.pid, processes(), baseline)
            if child.poll() is not None:
                raise RuntimeError(f"{binary.name} exited before memory sample")
            return dict(readyMs=round(ready_ms, 2), **memory)
        finally:
            stop(child)


def benchmark(binaries, rounds, idle):
    report = dict(machine=platform.platform(), idleSeconds=idle,
                  startup="Spawn to ready marker, 2 ms polling, fresh profile, OS caches retained",
                  memory="RSS sum (Windows working set), shared pages may repeat. Detached processes "
                         "excluded except attributable macOS WebKit helpers. Empty extraWebKit on "
                         "macOS Tauri indicates incomplete coverage. Not physical footprint.",
                  packages={k: package(v) for k, v in binaries.items()}, runs=[], summary={})
    for i in range(rounds):
        for name in reversed(binaries) if i % 2 else binaries:
            row = dict(app=name, round=i + 1, **run(binaries[name], idle))
            report["runs"].append(row)
            print(json.dumps(row), file=sys.stderr, flush=True)
    for name in binaries:
        rows = [row for row in report["runs"] if row["app"] == name]
        summary = report["summary"][name] = {}
        for metric in ("readyMs", "treeRssBytes", "observedRssBytes"):
            values = [row[metric] for row in rows]
            summary[metric] = dict(min=min(values), median=statistics.median(values), max=max(values))
    return report


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("electron", type=Path)
    parser.add_argument("tauri", type=Path)
    parser.add_argument("--rounds", type=int, default=5)
    parser.add_argument("--idle", type=float, default=5, help="seconds after ready")
    opts = parser.parse_args()
    binaries = {name: getattr(opts, name).resolve(strict=True) for name in ("electron", "tauri")}
    if opts.rounds < 1 or opts.idle < 0 or len(set(binaries.values())) != 2:
        parser.error("provide distinct executables, positive rounds and nonnegative idle seconds")
    print(json.dumps(benchmark(binaries, opts.rounds, opts.idle), indent=2))
