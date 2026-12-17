"""Run reviewed MCP entry points with synthetic capture and a CPython audit hook."""
import atexit
import json
import runpy
import socket
import sys
from pathlib import Path

report = Path(sys.argv[1])
source = sys.argv[2]
sys.argv = sys.argv[2:]
assert sys.argv == [source, "mcp"] and source in ("freefall", "localdive")
stats = dict(network=0, unix=0, child=0, control=0)


def monitor(event, args):
    if event in ("socket.connect", "socket.sendto", "socket.sendmsg"):
        if args[0].family == socket.AF_UNIX:
            stats["unix"] += 1
            return
    elif event in ("subprocess.Popen", "os.posix_spawn", "os.system", "os.exec"):
        stats["child"] += 1
        raise PermissionError()
    elif event not in ("socket.getaddrinfo", "socket.gethostbyname", "socket.gethostbyaddr", "socket.getnameinfo"):
        return
    stats["network"] += 1
    raise PermissionError()


sys.addaudithook(monitor)
try:
    sys.audit("socket.getaddrinfo", "control.invalid", 443, 0, 0, 0)
except PermissionError:
    stats["control"] = stats["network"]
    stats["network"] = 0


@atexit.register
def finish():
    stats["logs"] = len(list(Path.cwd().rglob("*.jsonl")))
    stats["cwd"] = str(Path.cwd())
    report.write_text(json.dumps(stats))


from PIL import Image

image = Image.new("RGB", (96, 96), "navy")
if source == "localdive":
    import localdive
    from localdive.perception.screen import MSSScreen, Shot
    from platformdirs import user_data_dir

    assert localdive.__version__ == "0.1.0"
    assert Path(user_data_dir("localdive")).is_relative_to(Path.cwd())
    MSSScreen.capture = lambda self, monitor: Shot(image, 1, (0, 0), 1.0)
    runpy.run_module("localdive", run_name="__main__")
else:
    import freefall
    from freefall.capture import backends, displays
    from freefall.types import DisplayGeometry
    from freefall.config import load_config
    from freefall.cli import main

    assert freefall.__version__ == "0.2.0"
    assert load_config().log_sessions is False

    class Dummy:
        name = "dummy"

        def grab(self, *args):
            return image

    backends.make_backend = lambda *args: Dummy()
    displays.pick_display = lambda *args: DisplayGeometry(1, 0, 0, 96, 96, 1.0)
    sys.exit(main())
