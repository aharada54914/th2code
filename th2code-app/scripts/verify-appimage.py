"""Check local AppImage runtime and compare embedded files with the verified tarball."""
import argparse
import hashlib
import json
from pathlib import Path
import struct
import subprocess
import tarfile
import tempfile


def digest(path):
    with path.open("rb") as stream:
        return hashlib.file_digest(stream, "sha256").hexdigest()


def inspect(root, arch, tool, variant):
    image, = (root / f"{variant}-{arch}").glob("*.AppImage")
    archive = root / f"th2code-linux-{arch}.tar.gz"
    with image.open("rb") as stream:
        header = stream.read(64)
        if (header[:6] != b"\x7fELF\x02\x01" or header[8:11] != b"AI\x02"
                or int.from_bytes(header[18:20], "little") != {"arm64": 183, "x64": 62}[arch]):
            raise ValueError(image)
        size, count = struct.unpack_from("<HH", header, 58)
        offset = struct.unpack_from("<Q", header, 40)[0] + size * count
        stream.seek(offset)
        if stream.read(4) != b"hsqs":
            raise ValueError("Missing SquashFS after the ELF section table")
    with tempfile.TemporaryDirectory() as temp:
        target = Path(temp) / "payload"
        subprocess.run([tool, "-o", str(offset), "-d", str(target), str(image)],
                       check=True, stdout=subprocess.DEVNULL)
        for name in ("AppRun", "th2code"):
            if not (target / name).stat().st_mode & 0o111:
                raise ValueError(name)
        checked = set()
        with tarfile.open(archive) as source:
            for member in source:
                if not member.isfile():
                    continue
                name = Path(member.name).as_posix()
                with source.extractfile(member) as stream:
                    expected = hashlib.file_digest(stream, "sha256").hexdigest()
                if name in checked or digest(target / name) != expected:
                    raise ValueError(name)
                checked.add(name)
        if not {"resources/app.asar", "th2code"} <= checked:
            raise ValueError("Missing application")
        return dict(arch=arch, variant=variant, image=digest(image), archive=digest(archive),
                    identicalFiles=len(checked), asar=digest(target / "resources/app.asar"),
                    extras=sorted(p.relative_to(target).as_posix() for p in target.rglob("*")
                                  if p.is_file() and p.relative_to(target).as_posix() not in checked),
                    launched=False)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("root", type=Path)
    parser.add_argument("--tool", default="unsquashfs")
    parser.add_argument("--variant", choices=["appimage", "fuse2"], default="appimage")
    args = parser.parse_args()
    print(json.dumps([inspect(args.root, arch, args.tool, args.variant)
                      for arch in ("x64", "arm64")], indent=2))
