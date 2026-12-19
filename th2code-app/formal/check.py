"""Run the finite design model and require independent negative controls."""
import hashlib, json, re, subprocess, sys, tempfile
from pathlib import Path
ROOT = Path(__file__).resolve().parent
digest = 'b6cd3c359d6b9f5ee8af6699fb8e0e87606cbbff644954fbe79fd8f4b68da6f7'
if len(sys.argv) not in (2,3) or (len(sys.argv)==3 and sys.argv[2] not in ("Delegation","Recovery")):
    raise SystemExit("python3 formal/check.py /path/to/tla2tools.jar [Delegation|Recovery]")
jar = Path(sys.argv[1]).resolve()
if hashlib.sha256(jar.read_bytes()).hexdigest() != digest:
    raise SystemExit('Unexpected tla2tools.jar. Supply the v1.8.0 release.')
name = sys.argv[2] if len(sys.argv)==3 else 'Delegation'
cfg = (ROOT/f'{name}.cfg').read_text()
spec = (ROOT/f'{name}.tla').read_bytes()
expect = {'none':None,'budget':'Capacity','grant':'GrantedBeforeWrite','stale':'NoStaleWrite',
          'late':'NoWriteAfterStop','duplicate':'UniqueDelivery'}
if name == 'Recovery':
    expect = {'none':None,'old':'Current','split':'AtomicOutbox','replay':'Once',
              'late':'NoLateWrite','resend':'NoAutoResend','resume':'NoResume'}
summary = {'model':name,'tla2tools_sha256':digest,'spec_sha256':hashlib.sha256(spec).hexdigest(),
           'config_sha256':hashlib.sha256(cfg.encode()).hexdigest(),'cases':[]}
for fault,prop in expect.items():
    with tempfile.TemporaryDirectory() as temp:
        d=Path(temp)
        (d/f'{name}.tla').write_bytes(spec)
        (d/f'{name}.cfg').write_text(cfg.replace('Fault = "none"',f'Fault = "{fault}"'))
        r=subprocess.run(['java','-XX:+UseParallelGC','-Xmx512m','-cp',str(jar),'tlc2.TLC',
                          '-workers','1','-config',f'{name}.cfg',f'{name}.tla'],
                         cwd=temp,stdout=subprocess.PIPE,stderr=subprocess.STDOUT,timeout=120)
        out=r.stdout.decode(errors='replace')
        counts=re.search(r'([\d,]+) states generated, ([\d,]+) distinct states found',out)
        steps=re.findall(r'^State \d+: <([^\n>]+)>',out,re.M)
        kind = 'Action property' if prop in ('NoAutoResend','NoResume') else 'Invariant'
        ok=(r.returncode != 0 and f'{kind} {prop} is violated' in out and bool(steps)) if prop else (
            r.returncode==0 and 'No error has been found' in out and 'Finished checking temporal properties' in out)
        if not ok or not counts: raise SystemExit(f"Unexpected outcome: {fault}\n{out[-3000:]}")
        summary['cases'].append({'fault':fault,'expected_violation':prop,'distinct':int(counts[2].replace(',','')),
                                  'trace':[s.split(' line ')[0] for s in steps]})
        print(f"PASS {fault}: {prop or 'no errors'}",file=sys.stderr)
print(json.dumps(summary,indent=2))
