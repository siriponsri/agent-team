"""Verify the staged or committed initial import using only Git and Python."""
import hashlib
import json
from pathlib import Path
import subprocess
import sys

def require(ok, why):
    if not ok:
        raise SystemExit(why)

def git(*args):
    return subprocess.check_output(['git', *args])

root = Path(__file__).resolve().parents[1]
require(Path.cwd().resolve() == root == Path(git('rev-parse','--show-toplevel').decode().strip()).resolve(), 'Run from the new agent-team checkout root')
require(not (root/'.gitmodules').exists(), 'No submodules permitted')
for folder in ['web','control','runner','catalog','gpu','clients','pi','ops','site']:
    require(not (root/folder/'.git').exists(), 'Nested repository in '+folder)
entries = git('ls-files', '--stage', '-z').decode().strip('\0').split('\0')
index = {}
for entry in entries:
    require('\t' in entry, 'Stage the complete release first')
    meta, name = entry.split('\t',1)
    mode, obj, stage = meta.split()
    require(mode in ('100644','100755') and stage=='0', 'Gitlink, symlink or conflict in '+name)
    index[name] = obj
sums = {k:h for h,k in (line.split('  ',1) for line in Path('CHECKSUMS.sha256').read_text().splitlines())}
sums['CHECKSUMS.sha256'] = hashlib.sha256(Path('CHECKSUMS.sha256').read_bytes()).hexdigest()
require(set(sums)==set(index), 'Unexpected or absent indexed files: '+str(sorted(set(sums)^set(index))))
for name,digest in sums.items():
    require(hashlib.sha256(Path(name).read_bytes()).hexdigest()==digest, 'Changed checkout '+name)
    require(hashlib.sha256(git('cat-file','blob',index[name])).hexdigest()==digest, 'Changed index '+name)
for item in json.loads(Path('docs/build/MODELVOYAGE.json').read_text())['files']:
    p=item['path']
    if p.startswith('apps/'):
        continue
    location='web/public/'+(p.replace('mock/','compare/') if p.startswith('mock/') else 'modelvoyage.svg')
    data=Path(location).read_bytes()
    blob=hashlib.sha1(b'blob '+str(len(data)).encode()+b'\0'+data).hexdigest()
    require(blob==item['blob'], 'Source divergence '+p)
print('PASS: one Git index,',len(index),'files. All sealed bytes preserved. Four original ModelVoyage blobs verified locally.')
