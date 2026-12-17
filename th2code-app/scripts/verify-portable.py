"""Verify the six portable archives without running foreign executables."""
import hashlib
import json
from pathlib import Path
import argparse
import stat
import tarfile
import zipfile


def check(condition, message):
    if not condition:
        raise ValueError(message)


def machine(data, os):
    if os == 'linux':
        check(data.startswith(b'\x7fELF\x02\x01'), 'Expected ELF64 LE')
        return {62: 'x64', 183: 'arm64'}[int.from_bytes(data[18:20], 'little')]
    if os == 'win':
        check(data.startswith(b'MZ'), 'Expected DOS header')
        offset = int.from_bytes(data[60:64], 'little')
        check(data[offset:offset+4] == b'PE\0\0', 'Expected PE')
        check(data[offset+24:offset+26] == b'\x0b\x02', 'Expected PE32+')
        return {0x8664: 'x64', 0xaa64: 'arm64'}[int.from_bytes(data[offset+4:offset+6], 'little')]
    check(data.startswith(b'\xcf\xfa\xed\xfe'), 'Expected Mach-O 64 LE')
    return {0x1000007: 'x64', 0x100000c: 'arm64'}[int.from_bytes(data[4:8], 'little')]


def inspect(path, os, arch, executable, reference, jobs, single_asar=False,
            mac_jobs=Path('native-bin')):
    zipped = path.suffix == '.zip'
    with (zipfile.ZipFile(path) if zipped else tarfile.open(path)) as archive:
        names = archive.namelist() if zipped else archive.getnames()
        reader = archive.open if zipped else archive.extractfile
        asars = [n for n in names if Path(n).name == 'app.asar']
        if single_asar:
            expected = ('th2code.app/Contents/Resources/app.asar' if os == 'mac'
                        else 'resources/app.asar')
            all_asars = [Path(n).as_posix() for n in names if n.lower().endswith('.asar')]
            check(all_asars == [expected], f'{path} unexpected ASAR layout {all_asars}')
        binaries = [n for n in names if Path(n).as_posix() == executable]
        check(len(asars) == len(binaries) == 1, str((path, asars, binaries)))
        with reader(asars[0]) as stream:
            digest = hashlib.sha256(stream.read()).hexdigest()
        check(digest == reference, f'{path} ASAR mismatch')
        with reader(binaries[0]) as stream:
            detected = machine(stream.read(65536), os)
        check(detected == arch, f'{path} CPU mismatch')
        result = dict(archive=path.name, executable=executable, cpu=detected, asar=digest)
        helpers = [n for n in names if Path(n).name.lower() == 'th2-job.exe']
        if os == 'win' and jobs:
            check(helpers == ['resources/th2-job.exe'], f'{path} job helper location')
            expected = (jobs / arch / 'th2-job.exe').read_bytes()
            with reader(helpers[0]) as stream:
                check(stream.read(len(expected)+1) == expected, f'{path} job helper mismatch')
            check(machine(expected, os) == arch, f'{path} job helper CPU')
            result['job'] = hashlib.sha256(expected).hexdigest()
        else:
            check(not helpers, f'{path} unexpected job helper, specify --jobs for new Windows builds')
        mac_helpers = [n for n in names if Path(n.replace('\\', '/')).name.lower() == 'th2-mac-job']
        if os == 'mac' and mac_jobs is not None:
            check(mac_helpers == ['th2code.app/Contents/Resources/th2-mac-job'],
                  f'{path} mac job helper location')
            entry = archive.getinfo(mac_helpers[0])
            mode = entry.external_attr >> 16
            check(entry.create_system == 3 and stat.S_ISREG(mode) and mode & 0o111 == 0o111,
                  f'{path} mac job helper executable mode')
            expected = (mac_jobs / arch / 'th2-mac-job').read_bytes()
            with reader(entry) as stream:
                check(stream.read(len(expected)+1) == expected, f'{path} mac job helper mismatch')
            check(machine(expected, os) == arch, f'{path} mac job helper CPU')
            check(len(expected) >= 32 and int.from_bytes(expected[12:16], 'little') == 2,
                  f'{path} expected Mach-O executable')
            result['macJob'] = hashlib.sha256(expected).hexdigest()
        else:
            check(not mac_helpers, f'{path} unexpected mac job helper')
        return result


if __name__ == '__main__':
    parser = argparse.ArgumentParser()
    parser.add_argument('folder', type=Path)
    parser.add_argument('asar', type=Path)
    parser.add_argument('--jobs', type=Path)
    parser.add_argument('--single-asar', action='store_true')
    mac_options = parser.add_mutually_exclusive_group()
    mac_options.add_argument('--mac-jobs', type=Path, default=Path('native-bin'),
                             help='macOS helper reference directory (default: native-bin)')
    mac_options.add_argument('--legacy-no-mac-job', action='store_true',
                             help='require old archives without a macOS helper')
    args = parser.parse_args()
    folder = args.folder
    reference = json.loads(args.asar.read_text())['sha256']
    executables = {'win': 'th2code.exe', 'mac': 'th2code.app/Contents/MacOS/th2code',
                   'linux': 'th2code'}
    results = []
    for os, executable in executables.items():
        ext = 'tar.gz' if os == 'linux' else 'zip'
        for arch in ('x64', 'arm64'):
            path = folder / f'th2code-{os}-{arch}.{ext}'
            results.append(inspect(path, os, arch, executable, reference, args.jobs, args.single_asar,
                                   None if args.legacy_no_mac_job else args.mac_jobs))
    print(json.dumps(results, indent=2))
