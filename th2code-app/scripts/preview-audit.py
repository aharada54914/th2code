"""Test-only CPython socket audit for real MCP previews. Never log addresses."""
import ipaddress
import json
from pathlib import Path
import runpy
import socket
import sys

out = Path(sys.argv[1])
source = sys.argv[2]
sys.argv = sys.argv[2:]
if source not in ("localdive", "freefall") or sys.argv[1:] != ["mcp"]:
    raise SystemExit(2)

stats = dict(local=0, unix=0, external=0, subprocesses=0)
controls = None


def checkpoint(status="incomplete"):
    # Keep the previous complete snapshot if the child is killed mid-write.
    temp = out.with_suffix(".tmp")
    temp.write_text(json.dumps(dict(
        source=source, status=status,
        controls=stats if controls is None else controls,
        observed=None if controls is None else stats,
    )))
    temp.replace(out)


def monitor(name, args):
    if name in ("subprocess.Popen", "os.posix_spawn", "os.system", "os.exec"):
        stats["subprocesses"] += 1
        checkpoint()
        return
    if name in ("socket.connect", "socket.sendto", "socket.sendmsg"):
        if args[0].family == socket.AF_UNIX:
            stats["unix"] += 1
            checkpoint()
            return
        if args[1] is None and name == "socket.sendmsg":
            return
        host = args[1][0]
    elif name in ("socket.getaddrinfo", "socket.gethostbyname", "socket.gethostbyaddr"):
        host = args[0]
    elif name == "socket.getnameinfo":
        host = args[0][0]
    else:
        return
    try:
        local = ipaddress.ip_address(host).is_loopback
    except ValueError:
        local = False
    if local:
        stats["local"] += 1
        checkpoint()
    else:
        stats["external"] += 1
        checkpoint()
        raise PermissionError("unexpected network attempt")


checkpoint()
sys.addaudithook(monitor)
# Synthetic external event never enters the resolver.
try:
    sys.audit("socket.getaddrinfo", "control.invalid", 443, 0, 0, 0)
except PermissionError:
    pass
with socket.socket() as listener:
    listener.bind(("127.0.0.1", 0))
    listener.listen()
    with socket.create_connection(listener.getsockname(), timeout=2):
        pass
if stats["external"] != 1 or stats["local"] < 2:
    raise RuntimeError("audit control missed")
controls = stats.copy()
stats.update(local=0, external=0, unix=0, subprocesses=0)
checkpoint()
try:
    if source == "localdive":
        runpy.run_module("localdive", run_name="__main__")
    else:
        from freefall.cli import main
        sys.exit(main())
except SystemExit as exc:
    if exc.code is None or exc.code == 0:
        checkpoint("complete")
    raise
else:
    checkpoint("complete")
