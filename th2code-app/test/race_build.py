"""From repo root: python3 test/race_build.py <mac-control.json> [27845e9|1114481|e822e3a|05d428a].

Only the proof schema and package selection are exercised. Synthetic records
are temporary test inputs and never evidence of a Windows run.
"""
import hashlib
import json
from pathlib import Path
import subprocess
import sys
from tempfile import TemporaryDirectory
from zipfile import ZipFile

BUILD = sys.argv[2] if len(sys.argv) > 2 else '27845e9'
RELEASES = ('2a1f3bb', '27845e9', '1114481', 'e822e3a', '05d428a')
if BUILD not in RELEASES[1:]:
    raise ValueError('unsupported test build')
CHECK = 'scripts/check-race-proof.mjs'
RUN = 'scripts/windows-race.mjs'
BASE = json.loads(Path(sys.argv[1]).read_text())
DIGESTS = (Path('artifacts/verification') / BUILD / 'packages/portable.sha256').read_text().splitlines()


def expect(args, code, phase=None):
    result = subprocess.run(['node', *args], capture_output=True, text=True, timeout=15)
    if result.returncode != code:
        raise ValueError((args[0], result.returncode, result.stderr))
    if phase and json.loads(result.stdout).get('phase') != phase:
        raise ValueError((args[0], phase, result.stdout))
    return result


def package(os, arch):
    archive = Path('release') / BUILD / f'th2code-{os}-{arch}.zip'
    if f'{hashlib.sha256(archive.read_bytes()).hexdigest()}  {archive.as_posix()}' not in DIGESTS:
        raise ValueError(archive.name)
    mac = os == 'mac'
    root = 'th2code.app/Contents/Resources/' if mac else 'resources/'
    files = {
        'binary': 'th2code.app/Contents/MacOS/th2code' if mac else 'th2code.exe',
        'asar': root + 'app.asar',
        'helper': root + ('th2-mac-job' if mac else 'th2-job.exe'),
    }
    with ZipFile(archive) as z:
        return {k: hashlib.sha256(z.read(name)).hexdigest() for k, name in files.items()}


with TemporaryDirectory() as folder:
    path = Path(folder) / 'synthetic.json'
    args = [CHECK, '--build', BUILD, str(path)]
    for os in ('win', 'mac'):
        for arch in ('x64', 'arm64'):
            proof = dict(BASE, **package(os, arch), arch=arch, electronArch=arch)
            if os == 'win':
                host = dict(build=22631, cpu=[9 if arch == 'x64' else 12], osArch=arch, shellArch=arch)
                proof.update(platform='win32', osRelease='10.0.22631', windows=host)
            path.write_text(json.dumps(proof))
            expect(args, 0)
            expect([CHECK, str(path)], 1, 'proof')
            for previous in RELEASES[:RELEASES.index(BUILD)]:
                expect([CHECK, '--build', previous, str(path)], 1, 'proof')
            for key in ('binary', 'asar', 'helper', 'manifestCommit', 'build'):
                path.write_text(json.dumps({**proof, key: '0' * len(proof[key])}))
                expect(args, 1, 'proof')
            print(os, arch, 'ZIP and synthetic input match; rejected default, old build and 5 mutations')
    path.write_text(json.dumps(BASE))
    for invalid in ('0000000', '../27845e9', 'constructor', '__proto__'):
        expect([CHECK, '--build', invalid, str(path)], 1, 'input')
        result = expect([RUN, '--build', invalid], 1)
        if 'unregistered race build' not in result.stderr:
            raise ValueError(invalid)
    expect([*args, '--build', BUILD], 1, 'input')
    expect([CHECK, str(path), '--build'], 1, 'input')
    print('Rejected 4 unregistered inputs on both commands, and duplicate/missing build on checker')
