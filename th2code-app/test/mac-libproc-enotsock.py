"""Standalone non-root Darwin test. No application or network connections."""
import ctypes as ct
import errno
import json
import os
from pathlib import Path
import runpy
import select
import subprocess
import sys
import tempfile

if sys.platform != "darwin" or os.getuid() == 0 or not __debug__:
    sys.exit("Require non-root macOS and enabled assertions")

sampler = runpy.run_path(str(Path(__file__).resolve().parents[1]/"scripts/mac-libproc-sample.py"))
names = sampler["COUNTERS"]
child = """
import os, socket, sys
fd = socket.socket().detach()
print(fd, flush=True)
for line in sys.stdin:
    if line.strip() == "replace":
        os.dup2(0, fd)
    if line.strip() == "close":
        os.close(fd)
    print("ready", flush=True)
"""
# A barrier between LISTFDS and PIDFDSOCKETINFO. Only explicitly injected
# cases override the kernel return; the pipe replacement uses real libproc.
probe = """
static int mode, observed;
static void (*barrier)(int,int);
void configure(int which, void (*cb)(int,int)){mode=which;barrier=cb;observed=0;}
int observed_error(void){return observed;}
static int lookup(int pid,int fd,int flavor,void *buf,int size){
 barrier(pid,fd);
 if(mode){errno=ENOTSOCK;observed=errno;return -1;}
 int n=proc_pidfdinfo(pid,fd,flavor,buf,size);
 observed=errno;
 return n;
}
"""


def compile_lib(folder, source, name):
    path = Path(folder)/(name+".dylib")
    subprocess.run(["/usr/bin/clang", "-dynamiclib", "-Wall", "-Werror", "-O2",
                    "-x", "c", "-", "-o", path], input=source.encode(), check=True)
    lib = ct.CDLL(str(path))
    lib.walk.restype = None
    return lib


def line(proc):
    assert select.select([proc.stdout], [], [], 5)[0], "child timeout"
    return proc.stdout.readline().strip()


def check(lib, folder, action, mode, expected):
    with subprocess.Popen([sys.executable, "-I", "-S", "-c", child],
                          stdin=subprocess.PIPE, stdout=subprocess.PIPE, cwd=folder,
                          env={"HOME": folder, "TMPDIR": folder}) as proc:
        try:
            fd = int(line(proc))
            calls, samples = [], []

            @ct.CFUNCTYPE(None, ct.c_int, ct.c_int)
            def barrier(pid, number):
                if (pid, number) == (proc.pid, fd):
                    proc.stdin.write(action.encode()+b"\n")
                    proc.stdin.flush()
                    calls.append(line(proc))

            @ct.CFUNCTYPE(None, ct.POINTER(sampler["Sample"]))
            def emit(ptr):
                samples.append((ptr.contents.pid, ptr.contents.depth, ptr.contents.family))

            lib.configure(mode, barrier)
            totals = (ct.c_int * len(names))()
            lib.walk(proc.pid, os.getpid(), 0, emit, totals, None)
            assert calls == [b"ready"] and samples == [(proc.pid, 0, 0)]
            proc.stdin.close()
            assert proc.wait(timeout=5) == 0
        finally:
            if proc.poll() is None:
                proc.kill()
    r = dict(zip(names, totals))
    error = lib.observed_error()
    clean = sampler["clean_sample"](dict(r, exit=0, decodeErrors=0))
    if expected:
        assert error == errno.ENOTSOCK and not clean
        assert r["otherErrors"] == r[expected] == 1 and sum(totals) == 3, r
    else:
        assert not error and clean and r["socketSamples"] == 1 and sum(totals) == 2, r
    return dict(action=action, injected=bool(mode), identityMismatch=mode == 2,
                errno=error, clean=clean, **r)


with tempfile.TemporaryDirectory() as folder:
    source = sampler["SOURCE"]
    compile_lib(folder, source, "original")
    assert source.count("proc_pidfdinfo(") == source.count("recheck(&b,") == 1
    source = source.replace("proc_pidfdinfo(", "lookup(").replace(
        "void walk(", probe+"void walk(").replace(
        "if(error==ENOTSOCK)", "if(mode==2)b.pbi_start_tvsec++;if(error==ENOTSOCK)")
    lib = compile_lib(folder, source, "instrumented")
    lib.configure.restype = None
    results = [check(lib, folder, *case) for case in [
        ("keep", 0, None),
        ("replace", 0, "enotsockNonSocketNow"),
        ("keep", 1, "enotsockSocketNow"),
        ("close", 1, "enotsockAbsentNow"),
        ("keep", 2, "enotsockUnverified"),
    ]]
print(json.dumps(results, indent=2))
