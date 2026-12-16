"""Run from a clean, disposable extraction with a valid CHROMIUM_PATH. No QML actions."""
import os,sys,shutil,subprocess,json,hashlib
from pathlib import Path
def run(name,argv):
 print(name,flush=True)
 p=subprocess.run(argv,stdout=subprocess.PIPE,stderr=subprocess.STDOUT)
 Path('evidence',name+'.log').write_text(p.stdout.decode(errors='replace').replace(str(Path.cwd()),'<source>'))
 p.check_returncode()
Path('evidence').mkdir(exist_ok=True)
pnpm=shutil.which('pnpm')
run('clean-install',[pnpm,'install','--frozen-lockfile'])
run('voyage',[sys.executable,'-B','ops/test_voyage.py','-v'])
run('site',[sys.executable,'-B','-m','unittest','discover','-s','site','-p','test_*.py','-v'])
run('acquire',[sys.executable,'-B','gpu/test_acquire.py','-v'])
run('ledger-validator',[sys.executable,'-B','tools/verify_completion_checker.py'])
run('recovery',['node','site/rehearsal.ts'])
run('local-summary',[sys.executable,'tests/record.py'])
engines={k:shutil.which(k) for k in ['docker','podman','nerdctl']}
Path('evidence/engines.json').write_text(json.dumps(engines))
if engines['docker']:run('image',['sh','ops/check-image.sh'])
else:print('Docker engine unavailable. sh ops/check-image.sh remains NOT_RUN')
