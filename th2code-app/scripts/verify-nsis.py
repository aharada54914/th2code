"""Compare local NSIS builds with the verified portable ZIPs without running them."""
import argparse
import hashlib
import json
from pathlib import Path
import subprocess
import tempfile
import zipfile


def digest(path):
    with path.open("rb") as file:
        return hashlib.file_digest(file, "sha256").hexdigest()


def inspect(root, arch, tool):
    installer, = (root / f"nsis-{arch}").glob("*.exe")
    portable = root / f"th2code-win-{arch}.zip"
    with tempfile.TemporaryDirectory() as temp:
        def extract(archive, target):
            subprocess.run([tool, "x", str(archive), "-o" + str(target), "-y"],
                           check=True, stdout=subprocess.DEVNULL)

        extract(installer, temp)
        payload, = (Path(temp) / "$PLUGINSDIR").glob("app-*.7z")
        target = Path(temp) / "app"
        extract(payload, target)
        with zipfile.ZipFile(portable) as archive:
            expected = {}
            for info in archive.infolist():
                if info.is_dir():
                    continue
                if info.filename in expected:
                    raise ValueError(info.filename)
                with archive.open(info) as stream:
                    expected[info.filename] = hashlib.file_digest(stream, "sha256").hexdigest()
        actual = {p.relative_to(target).as_posix(): digest(p)
                  for p in target.rglob("*") if p.is_file()}
        if actual != expected:
            raise ValueError(sorted(k for k in actual.keys() | expected.keys()
                                    if actual.get(k) != expected.get(k)))
        return dict(arch=arch, installer=digest(installer), portable=digest(portable),
                    payload=payload.name, identicalFiles=len(actual),
                    asar=actual["resources/app.asar"], job=actual["resources/th2-job.exe"],
                    installed=False)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("root", type=Path)
    parser.add_argument("--tool", default="7zz")
    args = parser.parse_args()
    print(json.dumps([inspect(args.root, arch, args.tool)
                      for arch in ("x64", "arm64")], indent=2))
