"""Offline, append-only target failure and correction packets. No deployment privileges."""
import hashlib,json,os,re,sys,tempfile
from pathlib import Path
def require(x):
 if not x:raise ValueError('invalid defect packet')
def digest(b):return hashlib.sha256(b).hexdigest()
def hexid(x):return isinstance(x,str) and re.fullmatch('[0-9a-f]{64}',x)
def redact(s):
 require(isinstance(s,str) and s.strip())
 s=re.sub(r'(?i)(?:authorization|bearer|password|credential|token|api.key|secret|private.key|postgres(?:ql)?://|https?://|cookie|sk-|ghp_|hf_).*','[REDACTED]',s)
 return ''.join(c for c in s if c.isprintable() or c=='\n')[:2048]
def store(root,data):
 root=Path(root)
 root.mkdir(mode=0o700,parents=True,exist_ok=True)
 require(not root.is_symlink() and root.stat().st_uid==os.getuid() and not root.stat().st_mode&0o077)
 b=json.dumps(data,sort_keys=True,ensure_ascii=False).encode()
 out=root/(digest(b)+'.json')
 with tempfile.NamedTemporaryFile(dir=root) as f:
  f.write(b);f.flush();os.fsync(f.fileno())
  try:os.link(f.name,out)
  except FileExistsError:require(not out.is_symlink() and out.read_bytes()==b)
 fd=os.open(root,os.O_DIRECTORY)
 try:os.fsync(fd)
 finally:os.close(fd)
 return out.stem
def capture(root,x):
 fields={k:x[k] for k in ('source','image','profile','site','operation')}
 require(all(hexid(v) for v in fields.values()))
 category={'configuration':'SITE','permissions':'SITE','qa-pressure':'LIMIT','unsupported-capacity':'LIMIT','adapter':'WORK','migration':'WORK','runtime':'WORK','missing-feature':'WORK','unknown':'WORK'}[x['cause']]
 require(x['result'] in ('FAIL','BLOCKED','NOT_RUN') and re.fullmatch('[A-Z][0-9]{2}',x['requirement']))
 return store(root,dict(**fields,category=category,reopen=category=='WORK',result=x['result'],cause=x['cause'],requirement=x['requirement'],**{k:redact(x[k]) for k in ('reproduce','expected','observed','safeState','log')}))
def correction(root,x):
 parent=x['parent']
 require(hexid(parent) and hexid(x['newSource']))
 file=Path(root)/(parent+'.json')
 require(not file.is_symlink() and digest(file.read_bytes())==parent)
 old=json.loads(file.read_bytes())
 require(old['reopen'] and x['newSource']!=old['source'])
 proof=Path(x['regression']).read_bytes()
 require(digest(proof)==x['regressionDigest'])
 v=json.loads(proof)
 require(v['result']=='PASS' and v['tree']==x['newSource'] and old['requirement'] in v['cases'] and hexid(v['log']) and digest(Path(x['log']).read_bytes())==v['log'] and Path(x['log']).stat().st_size)
 return store(root,dict(parent=parent,source=x['newSource'],regression=digest(proof),recheck=redact(x['recheck']),requirement=old['requirement'],result='NOT_RUN',reopen=True))
if __name__=='__main__':
 _,action,root,path=sys.argv
 print({'capture':capture,'correction':correction}[action](root,json.loads(Path(path).read_bytes())))
