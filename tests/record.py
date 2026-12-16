"""Capture the actual local release gate. Replaces previous local evidence only."""
from pathlib import Path
from datetime import datetime, timezone
import hashlib, json, os, subprocess,platform,shutil,sys
def digest(path):return hashlib.sha256(path.read_bytes()).hexdigest()
def now():return datetime.now(timezone.utc).isoformat()
files=[f for d in 'control web runner clients catalog gpu ops pi migrations tests'.split() for f in Path(d).rglob('*') if f.is_file() and not set(f.parts).intersection({'node_modules','dist','__pycache__'})]
data={'started':now(),'platform':platform.system()+' '+platform.machine(),'command':'pnpm run verify:local','revision':hashlib.sha256('\n'.join(str(f)+digest(f) for f in sorted(files)).encode()).hexdigest(),'lock':digest(Path('pnpm-lock.yaml'))}
e=Path('evidence')
env=dict(os.environ,SCREEN_DIR=str(e/'screens'),RECORD_EVIDENCE='1',NO_COLOR='1')
p=subprocess.run([shutil.which('pnpm'),'run','verify:local'],env=env,stdout=subprocess.PIPE,stderr=subprocess.STDOUT)
log=p.stdout.decode(errors='replace').replace(str(Path.cwd()),'<source>')
(e/'verify.log').write_text(log,encoding='utf8')
data.update(ended=now(),result='PASS' if p.returncode==0 else 'FAIL',exit_code=p.returncode,log_sha256=digest(e/'verify.log'))
(e/'verification.json').write_text(json.dumps(data,indent=2))
print(log[-1600:]);sys.exit(p.returncode)
