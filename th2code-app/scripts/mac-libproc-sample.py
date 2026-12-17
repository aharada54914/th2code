"""macOS-only A10 sampling. Never enumerate global sockets or process lists."""
import shutil
import ctypes as ct
import hashlib
import hmac
import ipaddress
import json
import os
from pathlib import Path
import secrets
import socket
import subprocess
import sys
import tempfile
import time

# Use the installed SDK definitions rather than copying OS-specific struct offsets.
SOURCE = r"""
#include <arpa/inet.h>
#include <libproc.h>
#include <string.h>
#include <unistd.h>
#include <errno.h>
struct sample {
 int pid,depth,is_codex,is_claude,family,proto,port,local,established;
 unsigned long long birth;
 unsigned char addr[16];
};
typedef void (*report)(struct sample*);
struct totals {int processes, sockets, vanished, denied, omitted, other_errors, identity_errors;
 int enotsock_other_fd, enotsock_absent, enotsock_socket, enotsock_unverified;
};
static int same_child(const struct proc_bsdinfo *b) {
 struct proc_bsdinfo now={0};
 return proc_pidinfo(b->pbi_pid,PROC_PIDTBSDINFO,0,&now,sizeof(now))==sizeof(now)
   && now.pbi_pid==b->pbi_pid && now.pbi_ppid==b->pbi_ppid && now.pbi_uid==b->pbi_uid
   && now.pbi_start_tvsec==b->pbi_start_tvsec && now.pbi_start_tvusec==b->pbi_start_tvusec;
}
// This is a later snapshot. It cannot recover the missing socket observation.
static void recheck(const struct proc_bsdinfo *b,int fd,struct totals *t) {
 struct proc_fdinfo fds[1024];
 if(!same_child(b)){t->enotsock_unverified++;return;}
 errno=0;
 int bytes=proc_pidinfo(b->pbi_pid,PROC_PIDLISTFDS,0,fds,sizeof(fds));
 if(bytes<0 || (!bytes && errno) || bytes>=sizeof(fds) || bytes%sizeof(*fds) || !same_child(b)){
   t->enotsock_unverified++;return;
 }
 for(int i=0;i<bytes/(int)sizeof(*fds);i++){
   if(fds[i].proc_fd!=fd)continue;
   if(fds[i].proc_fdtype==PROX_FDTYPE_SOCKET)t->enotsock_socket++;
   else t->enotsock_other_fd++;
   return;
 }
 t->enotsock_absent++;
}
static void problem(struct totals *t) {
 if(errno==ESRCH || errno==ENOENT || errno==EBADF) t->vanished++;
 else if(errno==EPERM || errno==EACCES) t->denied++;
 else t->other_errors++;
}
void walk(int pid,int parent,int depth,report emit,struct totals *t,const char *claude) {
 if(depth>16){t->omitted++;return;}
 struct proc_bsdinfo b={0};
 errno=0;
 if(proc_pidinfo(pid,PROC_PIDTBSDINFO,0,&b,sizeof(b))!=sizeof(b)){problem(t);return;}
 if(b.pbi_pid!=(unsigned)pid||b.pbi_ppid!=(unsigned)parent||b.pbi_uid!=getuid()){t->omitted++;return;}
 struct sample s={.pid=pid,.depth=depth,.is_codex=!strcmp(b.pbi_comm,"codex"),
 .birth=b.pbi_start_tvsec*1000000ULL+b.pbi_start_tvusec};
 if(claude && depth>0){
    char executable[PROC_PIDPATHINFO_MAXSIZE]={0};
    errno=0;
    if(proc_pidpath(pid,executable,sizeof(executable))>0)
       s.is_claude=!strcmp(executable,claude);
    else { t->identity_errors++; problem(t); }
 }
 t->processes++;
 emit(&s);
 struct proc_fdinfo fds[1024];
 errno=0;
 int bytes=proc_pidinfo(pid,PROC_PIDLISTFDS,0,fds,sizeof(fds));
 if(bytes<0 || (!bytes && errno))problem(t);
 if(bytes==sizeof(fds))t->omitted++;
 for(int i=0;i<bytes/(int)sizeof(*fds);i++){
   if(fds[i].proc_fdtype!=PROX_FDTYPE_SOCKET)continue;
   struct socket_fdinfo f={0};
   errno=0;
   if(proc_pidfdinfo(pid,fds[i].proc_fd,PROC_PIDFDSOCKETINFO,&f,sizeof(f))!=sizeof(f)){
     int error=errno;
     problem(t);
     if(error==ENOTSOCK)recheck(&b,fds[i].proc_fd,t);
     continue;
   }
   t->sockets++;
   struct socket_info *k=&f.psi;
   if(k->soi_family!=AF_INET && k->soi_family!=AF_INET6)continue;
   if(k->soi_kind!=SOCKINFO_TCP && k->soi_kind!=SOCKINFO_IN){t->omitted++;continue;}
   struct in_sockinfo *a=k->soi_kind==SOCKINFO_TCP?&k->soi_proto.pri_tcp.tcpsi_ini:&k->soi_proto.pri_in;
   if(!a->insi_fport)continue;
   s.family=k->soi_family==AF_INET?4:6;
   s.proto=k->soi_protocol;
   s.port=ntohs(a->insi_fport);
   s.local=ntohs(a->insi_lport);
   s.established=k->soi_kind==SOCKINFO_TCP && k->soi_proto.pri_tcp.tcpsi_state==TSI_S_ESTABLISHED;
   if(s.family==4)memcpy(s.addr,&a->insi_faddr.ina_46.i46a_addr4,4);
   else memcpy(s.addr,&a->insi_faddr.ina_6,16);
   emit(&s);
 }
 int children[128]={0};
 errno=0;
 int n=proc_listchildpids(pid,children,sizeof(children));
 if(n<0 || (!n && errno))problem(t);
 if(n>=128)t->omitted++;
 for(int i=0;i<n && i<128;i++)
   if(children[i]>0)walk(children[i],pid,depth+1,emit,t,claude);
}
"""


class Sample(ct.Structure):
    _fields_ = [(k, ct.c_int) for k in
                "pid depth codex claude family proto port local established".split()] + [
                    ("birth", ct.c_ulonglong), ("addr", ct.c_ubyte * 16)]


COUNTERS = ("processSamples socketSamples vanished denied omitted otherErrors identityErrors "
            "enotsockNonSocketNow enotsockAbsentNow enotsockSocketNow enotsockUnverified").split()


def clean_sample(r):
    return not any(r[k] for k in ("exit", "decodeErrors", "denied", "omitted", "otherErrors", "identityErrors"))


def observe(lib, cmd, env, claude=None):
    # Keep the direct child unreaped throughout each walk; descendants are
    # rediscovered by parent PID at every sample, never by process name.
    proc = subprocess.Popen(cmd, stdout=subprocess.PIPE, stderr=subprocess.DEVNULL,
                            env=env, stdin=subprocess.DEVNULL)
    key = secrets.token_bytes(32)
    procs, flows, totals = {}, {}, (ct.c_int * len(COUNTERS))()
    errors = 0
    claude_ids = set()

    @ct.CFUNCTYPE(None, ct.POINTER(Sample))
    def emit(ptr):
        nonlocal errors
        try:
            s = ptr.contents
            identity = (s.pid, s.birth)
            num = procs.setdefault(identity, len(procs) + 1)
            if s.claude:
                claude_ids.add(num)
            if not s.family:
                return
            ip = ipaddress.ip_address(bytes(s.addr[:4 if s.family == 4 else 16]))
            if s.family == 6:
                ip = ip.ipv4_mapped or ip
            peer = hmac.digest(key, ip.packed, "sha256").hex()
            ix = (num, s.proto, s.local, peer, s.port, s.depth, s.claude)
            row = flows.setdefault(ix, dict(process=num, depth=s.depth, codex=bool(s.codex), claude=bool(s.claude),
                protocol=s.proto, port=s.port, peer=peer, loopback=ip.is_loopback,
                unspecified=ip.is_unspecified, established=False, samples=0))
            row["samples"] += 1
            row["established"] |= bool(s.established)
        except Exception:
            errors += 1

    start = last = time.monotonic_ns()
    gaps = []
    while proc.poll() is None:
        now = time.monotonic_ns()
        gaps.append(now - last)
        last = now
        lib.walk(proc.pid, os.getpid(), 0, emit, totals, claude)
        time.sleep(.0008)
    gaps.append(time.monotonic_ns() - last)
    report = dict(exit=proc.returncode, elapsedMs=(time.monotonic_ns()-start)//1000000,
                  processCount=len(procs), samples=len(gaps)-1, maxGapUs=max(gaps)//1000,
                  meanGapUs=sum(gaps)//len(gaps)//1000, decodeErrors=errors,
                  **dict(zip(COUNTERS, totals)),
                  flows=list(flows.values()), claudeProcessIds=sorted(claude_ids))
    by_depth = {}
    for f in report["flows"]:
        if f["loopback"] or f["unspecified"]:
            continue
        role = "claude" if f["claude"] else "codex" if f["codex"] else "other"
        row = by_depth.setdefault(str(f["depth"]), {}).setdefault(role, {"tuples":0, "established":0})
        row["tuples"] += 1
        row["established"] += int(f["established"])
    report["nonLoopbackByDepth"] = by_depth
    return report, proc.stdout.read()


def run(folder):
    # The observer's listening socket is never sampled. Only a grandchild of
    # the wrapper connects. Validate both destination port and depth.
    libpath = Path(folder)/"sample.dylib"
    subprocess.run(["/usr/bin/clang", "-dynamiclib", "-Wall", "-Werror", "-O2",
                    "-x", "c", "-", "-o", libpath], input=SOURCE.encode(), check=True)
    lib = ct.CDLL(str(libpath))
    lib.walk.restype = None
    env = {k: os.environ[k] for k in ("PATH","HOME","TMPDIR","LANG") if k in os.environ}
    report = dict(method="libproc descendant snapshots; IP HMAC key discarded",
                  limits="Cannot exclude short flows, unconnected UDP, reparented processes or attribute domains.",
                  controls=[], inferenceAttempted=False)
    for ms in (10, 30):
        with socket.socket() as listener:
            listener.bind(("127.0.0.1", 0))
            listener.listen()
            port = listener.getsockname()[1]
            client = f"import socket,time;s=socket.create_connection(('127.0.0.1',{port}));time.sleep({ms}/1000);s.close()"
            code = f"import subprocess,sys;subprocess.run([sys.executable,'-I','-c',{client!r}],check=True)"
            r, _ = observe(lib, [sys.executable, "-I", "-c", code], env)
            r["holdMs"] = ms
            r["detected"] = clean_sample(r) and any(
                f["depth"] == 1 and f["loopback"] and f["port"] == port and f["established"]
                for f in r["flows"])
            report["controls"].append(r)
            if not r["detected"]:
                return report
    if sys.argv[1] in ("--infer-codex", "--infer-claude"):
        claude = None
        if sys.argv[1] == "--infer-claude":
            claude = os.fsencode(os.path.realpath(shutil.which("claude")))
            env["USER"] = os.environ["USER"]
            report["identity"] = "proc_pidpath exact match to resolved Claude executable; process numbers local to sample"
            report["request"] = "claude-opus-5-5 high"
            report["boundarySha256"] = hashlib.sha256(Path("scripts/live-cli-boundary.ts").read_bytes()).hexdigest()
        report["inferenceAttempted"] = True
        r, raw = observe(lib, ["node","--import","tsx","scripts/live-cli-boundary.ts",sys.argv[1]], env, claude)
        report["inference"] = r
        allowed = "opusAvailable opusStarted opusConfirmed opusMismatch blockedPromptControls blockedControls forwardedControlBytes blockedStorageControls launches stdin discovery threads turns denied response events dbChecked walChecked pass".split()
        for line in raw.splitlines():
            try:
                data = json.loads(line)
                if isinstance(data, dict):
                    r.setdefault("boundary", {}).update({k:data[k] for k in allowed if type(data.get(k)) in (int,bool)})
            except ValueError:
                continue
        role = "claude" if claude else "codex"
        report["observedProviderTcp"] = any(f[role] and f["protocol"] == 6 and f["depth"]>0 and f["established"]
             and not f["loopback"] and not f["unspecified"] for f in r["flows"])
        report["observedClaudeTcp" if claude else "observedCodexTcp"] = report["observedProviderTcp"]
    return report


if __name__ == "__main__":
    if sys.platform!="darwin" or os.getuid()==0 or sys.argv[1:] not in (["--controls"],["--infer-codex"],["--infer-claude"]):
        sys.exit("Require non-root macOS and explicit --controls, --infer-codex or --infer-claude")
    out = Path(".audit/os533" if sys.argv[1]=="--infer-claude" else ".audit/os319")
    out.mkdir(parents=True, exist_ok=True)
    with tempfile.TemporaryDirectory() as folder:
        result = run(folder)
    result["scriptSha256"] = hashlib.sha256(Path(__file__).read_bytes()).hexdigest()
    with (out/f"sample-{time.time_ns()}.json").open("x") as f:
        json.dump(result,f,indent=2)
    print("control detections", [c["detected"] for c in result["controls"]])
    print("attempted",result["inferenceAttempted"],"observed",result.get("observedProviderTcp"))
    if not all(c["detected"] for c in result["controls"]):
        sys.exit(2)
    if result["inferenceAttempted"] and not (result["inference"].get("boundary", {}).get("pass") and result["observedProviderTcp"] and clean_sample(result["inference"])):
        sys.exit(3)
