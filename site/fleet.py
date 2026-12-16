"""Root-owned QML broker. No network listener or lifecycle authority over foreign services."""
import argparse, contextlib, fcntl, hashlib, http.client, http.server, json, math, os, re, secrets, socketserver, struct, subprocess, threading, time
from pathlib import Path
from urllib.parse import urlsplit
from uuid import uuid4
import jsonschema
ROOT=Path('/data/agent-team')
MON=ROOT/'state/monitor'
DB=ROOT/'fleet'
HERE=Path(__file__).resolve().parent
def require(ok,reason):
    if not ok: raise ValueError(reason)
def load(p): return json.loads(Path(p).read_bytes())
def pack(v): return json.dumps(v,sort_keys=True,allow_nan=False,separators=(',',':')).encode()
def digest(v): return hashlib.sha256(pack(v)).hexdigest()
def clock(): return time.time_ns()//1000000
def write(p,v,mode=0o600):
    tmp=p.with_name(p.name+uuid4().hex)
    with tmp.open('xb') as f:
        os.fchmod(f.fileno(),mode);f.write(pack(v));f.flush();os.fsync(f.fileno())
    os.replace(tmp,p)
    fd=os.open(p.parent,os.O_DIRECTORY)
    try:os.fsync(fd)
    finally:os.close(fd)
def checksum(p):
    with Path(p).open('rb') as f:return hashlib.file_digest(f,'sha256').hexdigest()
def run(*a):return subprocess.check_output(a,text=True,timeout=8).strip()
def audit(kind,**row):
    with (DB/'events.jsonl').open('ab') as f:
        f.write(pack(dict(at=clock(),kind=kind,**row))+b'\n');f.flush();os.fsync(f.fileno())
def private(p):
    p=Path(p)
    require(p.resolve()==p and p.is_file() and p.stat().st_uid==0 and not p.stat().st_mode&0o077,'private file required')
    return p
def registry(c):
    jsonschema.validate(c,load(HERE/'fleet.schema.json'))
    services=c['services']
    for k in ('id','unit','endpoint'):
        require(len(set(s[k] for s in services))==len(services),'duplicate '+k)
    for s in services:
        require(0<urlsplit(s['endpoint']).port<=65535,'port')
        require(set(s['grants'])<=dict(managed={'observe','managed'},adopted={'observe','probe','infer'},observed={'observe'})[s['mode']],'grant')
        require('observe' in s['grants'],'missing observe')
        if s['mode']=='adopted':require(s['id']==c['candidate'],'single candidate')
        if s['mode']=='adopted':
            require(s['kind']=='llama' and s.get('model') and s.get('tokenFile'),'adoption metadata')
            m=s['model']
            require(m['concurrency']==1 and m['architecture']=='sm_70' and m['parser']=='openai-tools','unsupported adapter')
            require(len(set(d['uuid'] for d in m['devices']))==len(m['devices']),'duplicate GPU')
    return services
def process(s):
    unit=s['unit']
    if unit.startswith('docker:'):
        info=json.loads(run('docker','inspect','--type','container',unit[7:]))[0]
        require(info['Id']==unit[7:] and info['State']['Running'],'container')
        pid=info['State']['Pid']
    else: pid=int(run('systemctl','show',unit,'-p','MainPID','--value'))
    require(pid>1,'not running')
    p=Path('/proc')/str(pid)
    ident=[pid,(p/'stat').read_text().rsplit(')',1)[1].split()[19],(p/'exe').stat().st_ino]
    require(checksum(p/'exe')==s['runtimeSha256'],'binary drift')
    return ident
def listener(pid,port):
    fds={os.readlink(f) for f in Path(f'/proc/{pid}/fd').iterdir() if f.is_symlink()}
    for line in Path('/proc/net/tcp').read_text().splitlines()[1:]:
        cols=line.split()
        if cols[1]==f'0100007F:{port:04X}' and cols[3]=='0A' and 'socket:['+cols[9]+']' in fds:return
    raise ValueError('unbound loopback listener')
instance=threading.local()
def docker_info(s,pid):
    cid=s['unit'][7:]
    require(re.fullmatch('[0-9a-f]{64}',cid),'full container ID')
    info=json.loads(run('docker','inspect','--type','container',cid))[0]
    require(info['Id']==cid and info['State']['Running'] and info['State']['Pid']==pid,'container drift')
    return info

def mapped(s,pid,path,st):
    target=path
    if s['unit'].startswith('docker:'):
        mounts=[m for m in docker_info(s,pid)['Mounts'] if m['Type']=='bind' and not m['RW'] and path.is_relative_to(m['Source'])]
        require(len(mounts)==1,'read-only model bind required')
        m=mounts[0]
        target=Path(m['Destination'])/path.relative_to(m['Source'])
        require(target.is_absolute() and '..' not in target.parts,'mount destination')
        other=(Path('/proc')/str(pid)/'root'/target.relative_to('/')).stat()
        require((other.st_dev,other.st_ino)==(st.st_dev,st.st_ino),'mount identity')
    for line in Path(f'/proc/{pid}/maps').read_text().splitlines():
        fields=line.split(None,5)
        if len(fields)==6 and fields[5]==str(target) and int(fields[4])==st.st_ino:
            major,minor=map(lambda x:int(x,16),fields[3].split(':'))
            if os.makedev(major,minor)==st.st_dev:return True
    return False

def bound(s,pid,port):
    proc=Path(f'/proc/{pid}')
    if not s['unit'].startswith('docker:') or (proc/'ns/net').samefile('/proc/1/ns/net'):
        listener(pid,port)
        return pid
    info=docker_info(s,pid)
    net=info['NetworkSettings']
    matches=[k for k,v in net['Ports'].items() if k.endswith('/tcp') and v==[{'HostIp':'127.0.0.1','HostPort':str(port)}]]
    require(len(matches)==1 and len(net['Networks'])==1,'ambiguous docker binding')
    internal=int(matches[0].split('/')[0])
    ip=next(iter(net['Networks'].values()))['IPAddress']
    import ipaddress
    addr=ipaddress.IPv4Address(ip)
    require(addr.is_private and not addr.is_loopback and not addr.is_unspecified,'container address')
    fds={os.readlink(f) for f in (proc/'fd').iterdir() if f.is_symlink()}
    rows=[r.split() for r in (proc/'net/tcp').read_text().splitlines()[1:]]
    ports={f'{a}:{internal:04X}' for a in ('00000000',addr.packed[::-1].hex().upper())}
    rows=[r for r in rows if r[1] in ports and r[3]=='0A']
    require(len(rows)==1 and 'socket:['+rows[0][9]+']' in fds,'container socket owner')
    expected=['/usr/bin/docker-proxy','-proto','tcp','-host-ip','127.0.0.1','-host-port',str(port),'-container-ip',ip,'-container-port',str(internal)]
    proxies=[]
    for x in Path('/proc').glob('[0-9]*'):
        try:
            if x.stat().st_uid or (x/'comm').read_text().strip()!='docker-proxy':continue
            args=(x/'cmdline').read_bytes().decode().rstrip('\0').split('\0')
            if args in (expected,expected+['-use-listen-fd']) and (x/'exe').samefile(expected[0]):
                proxies.append(int(x.name))
        except (FileNotFoundError,ProcessLookupError):continue
    require(len(proxies)==1,'unverified proxy')
    listener(proxies[0],port)
    return proxies[0],rows[0][9],ip,internal



def request(s,path,data=None,timeout=12):
    port=urlsplit(s['endpoint']).port
    pid=process(s)
    binding=bound(s,pid[0],port)
    conn=http.client.HTTPConnection('127.0.0.1',port,timeout=timeout)
    headers={'Content-Type':'application/json'}
    if s.get('tokenFile'):
        token=private(s['tokenFile']).read_text().strip()
        require(len(token)>=16,'missing credential')
        headers['Authorization']='Bearer '+token
    try:
        conn.connect()
        require(process(s)==pid,'restarted');require(bound(s,pid[0],port)==binding,'proxy drift')
        if data is not None and s['mode']=='adopted':
            require(artifact(s,False)[0]==pid and pid==getattr(instance,'expected',None),'instance drift')
            instance.preflight()
        conn.request('GET' if data is None else 'POST',path,None if data is None else pack(data),headers)
        r=conn.getresponse()
        require(r.status==200,'HTTP '+str(r.status))
        body=r.read(8388609)
        require(len(body)<=8388608,'response limit')
        return body
    finally:conn.close()
def gguf(p):
    # Read only bounded scalar metadata, skipping tokenizer arrays.
    with p.open('rb') as f:
        def number(n):return int.from_bytes(f.read(n),'little')
        def string():
            n=number(8); require(n<=1048576,'metadata size');return f.read(n).decode()
        require(f.read(4)==b'GGUF' and number(4) in (2,3),'GGUF')
        number(8);count=number(8);require(0<count<100000,'metadata')
        widths={0:1,1:1,2:2,3:2,4:4,5:4,6:4,7:1,10:8,11:8,12:8}
        fields={}
        for _ in range(count):
            key=string();kind=number(4)
            if kind==8:
                v=string()
                if key in ('general.architecture','general.name','tokenizer.chat_template'):fields[key]=v
            elif kind==9:
                t,n=number(4),number(8);require(n<=10000000,'array size')
                if t==8:
                    for _ in range(n):f.seek(number(8),1)
                else:f.seek(widths[t]*n,1)
            else:
                v=number(widths[kind])
                if key=='general.file_type':fields[key]=v
        return fields
def shards(m):
    rows=[dict(path=m['path'],sha256=m['sha256']),*m.get('shards',[])]
    found=re.fullmatch(r'(.+)-00001-of-([0-9]{5})[.]gguf',m['path'])
    if found:
        require(len(rows)==int(found[2]) and all(r['path']==f'{found[1]}-{i:05d}-of-{found[2]}.gguf' for i,r in enumerate(rows,1)),'missing shard')
    else:require(len(rows)==1 and not re.search(r'-[0-9]{5}-of-[0-9]{5}[.]gguf$',m['path']),'unexpected shard')
    return rows
def artifact(s,full):
    m=s['model'];p=Path(m['path'])
    require(p.resolve()==p and p.is_file() and any(p.is_relative_to(r) for r in ('/data/shared/models','/data/agent-team/models','/data/agent-team/cache')),'artifact path')
    stat=p.stat()
    require(not stat.st_mode&0o002,'writable artifact')
    if full:
        require(checksum(p)==m['sha256'],'artifact drift')
        h=gguf(p)
        require(h['general.architecture']==m['ggufArchitecture'] and h['general.file_type']==m['fileType'] and hashlib.sha256(h['tokenizer.chat_template'].encode()).hexdigest()==m['templateSha256'],'GGUF identity')
    pid=process(s)
    require(mapped(s,pid[0],p,stat),'model mapping')
    result=[pid,stat.st_dev,stat.st_ino,stat.st_size,stat.st_ctime_ns]
    for row in shards(m)[1:]:
        part=Path(row['path'])
        require(part.resolve()==part and part.is_file() and not part.stat().st_mode&0o002,'shard path')
        if full:require(checksum(part)==row['sha256'],'shard hash')
        st=part.stat()
        require(mapped(s,pid[0],part,st),'shard mapping')
        result.append([st.st_dev,st.st_ino,st.st_size,st.st_ctime_ns])
    return result
def inventory(services):
    gpu={}
    for line in run('nvidia-smi','--query-gpu=uuid,compute_cap,memory.free','--format=csv,noheader,nounits').splitlines():
        uid,cap,free=line.split(', ');gpu[uid]=dict(sm=cap,free=int(free),owners={})
    known={}
    for s in services:
        try:known[process(s)[0]]=s['id']
        except Exception:continue
    for line in run('nvidia-smi','--query-compute-apps=gpu_uuid,pid,used_memory','--format=csv,noheader,nounits').splitlines():
        uid,pid,used=line.split(', ')
        gpu[uid]['owners'][known.get(int(pid),'unknown-'+pid)]=int(used)
    ram=int(re.search(r'MemAvailable:\s+(\d+)',Path('/proc/meminfo').read_text())[1])//1024
    return gpu,ram
def idle_devices(s,info):
    host=info['HostConfig']
    req=host['DeviceRequests']
    devices=[d['uuid'] for d in s['model']['devices']]
    require(len(devices)==1 and len(req)==1 and req[0]['Count']==0 and
            req[0]['DeviceIDs']==devices and req[0]['Capabilities']==[['gpu']],'GPU assignment')
    require(host['Privileged'] is False and not host['Devices'] and not host['DeviceCgroupRules'],'device isolation')
    require([e for e in info['Config']['Env'] if e.startswith('NVIDIA_VISIBLE_DEVICES=')]==
            ['NVIDIA_VISIBLE_DEVICES='+devices[0]],'visible GPU')
    require(all(m['Destination']!='/dev' and not m['Destination'].startswith('/dev/') for m in info['Mounts']),'device mount')

def idle_evidence(qa):
    counts=('samples','requests','successfulSamples','errors','oom','queued','ready','running','unresolved')
    return (qa.get('status')=='verified-idle' and qa.get('verifiedIdle') is True and qa.get('complete') is True
        and qa.get('healthy') is True and qa.get('drain') is False
        and qa.get('p95',False) is None and qa.get('errorRatePct',False) is None
        and all(type(qa.get(k)) is int and qa[k]==0 for k in counts))

def admit(s,c,qa,gpu,ram,now,probe=False,*,verified_idle=False):
    require(s['mode']=='adopted' and ('probe' if probe else 'infer') in s['grants'],'permission')
    q=c['qa']
    require(all(type(qa[x]) in (int,float) and math.isfinite(qa[x]) and qa[x]>=0 for x in ['at','samples','errors','oom','queue','active']),'invalid telemetry')
    require(0<=now-qa['at']<=q['ageMs'] and qa['source']==q['source'] and qa['drain'] is False and qa['errors']==qa['oom']==0,'QA')
    if verified_idle:
        require(idle_evidence(qa),'idle proof')
        dr=qa['scope']['uuid']
        require(dr in gpu and not gpu[dr]['owners'] and gpu[dr]['free']>=11264,'DR device busy')
        require(all(d['uuid']!=dr for d in s['model']['devices']),'DR overlap')
        require({u for u,g in gpu.items() if s['id'] in g['owners']}=={d['uuid'] for d in s['model']['devices']},'device drift')
    else:
        require(qa['samples']>=q['samples'] and type(qa['p95']) in (float,int) and 0<qa['p95']<=min(q['maxP95'],q['baseline']*(1+q['degradationPct']/100)),'QA latency')
    require(qa['queue']==0 and qa['active']==0,'busy')
    m=s['model']
    require(ram>=q['ramReserve']+m['ramHeadroom'],'RAM')
    for g in gpu.values():
        require(not any(i.startswith('unknown-') for i in g['owners']),'unknown workload')
    for d in m['devices']:
        g=gpu[d['uuid']];owned=g['owners'].get(s['id'],0)
        require(g['sm']=='7.0' and 0<owned<=d['peak'] and g['free']>=d['reserve']+d['peak']-owned,'GPU budget')
    return {'at':now,'qa':qa['p95'],'freeMiB':ram}
DR_POLICY=Path('/etc/agent-team/dr-policy.json')
def dr_policy():
    p=DR_POLICY
    for item in (p,*p.parents):
        st=item.stat()
        require(item.resolve()==item and st.st_uid==0 and not st.st_mode&0o022,'DR policy permissions')
    require(p.is_file(),'DR policy type')
    raw=p.read_bytes()
    policy=json.loads(raw)
    require(policy.get('maintenanceHold') is False,'DR maintenance')
    return {**policy['probe'],'maxPsi':policy.get('maxPsi'),'policyDigest':hashlib.sha256(raw).hexdigest(),'ingress':policy.get('ingress')}

def verify_projection(signal,policy,now):
    require(signal['policyDigest']==policy['policyDigest'],'DR policy changed')
    idle=signal.get('status')=='verified-idle'
    if idle:
        require(type(policy['minSamples']) is int and policy['minSamples']>=20,'sample policy')
        require(policy.get('allowVerifiedIdle') is True and idle_evidence(signal),'idle disabled or incomplete')
    require(type(policy['maxQAms']) in (int,float) and math.isfinite(policy['maxQAms']) and policy['maxQAms']>0 and (idle or 0<signal['p95']<=policy['maxQAms']),'DR policy latency')
    scope=policy['scope']
    require(signal['scope']==scope and all(type(scope[k]) is str and scope[k].strip()
        for k in ('source','kind','model','build','revision','uuid')),'DR identity')
    require(type(signal['at']) is int and 0<=now-signal['at']<=min(3000 if idle else 10000,policy['maxAgeMs']),'DR expiry')
    require(type(signal['samples']) is int and (idle or signal['samples']>=max(20,policy['minSamples']))
        and policy['windowMs']==300000,'DR coverage')

def host_pressure(limit,pressure):
    require(type(limit) in (int,float) and math.isfinite(limit) and 0<=limit<=100,'pressure policy')
    rows=re.findall(r'^some avg10=([0-9]+(?:[.][0-9]+)?) ',pressure,re.M)
    require(len(rows)==1 and 0<=float(rows[0])<=limit,'memory pressure')
    return float(rows[0])

def swap_activity():
    raw=Path('/proc/vmstat').read_text()
    hits=re.findall(r'^(pswpin|pswpout) ([0-9]+)$',raw,re.M)
    require(len(hits)==2 and len(dict(hits))==2,'swap counters')
    return dict(hits)

def check(s,c,probe=False):
    policy=dr_policy()
    started=clock()
    swap_before=swap_activity()
    gpu,ram=inventory(c['services'])
    q=Path(c['qa']['file'])
    require(q.is_file() and q.resolve()==q and q.stat().st_uid==0 and not q.stat().st_mode&0o022,'QA source')
    signal=load(q)
    ident=process(s)
    require(signal['pid']==ident[0] and signal['instance']==ident,'queue identity')
    ingress=policy['ingress']
    require(ingress['exclusive'] is True and ingress['service']==s['id'] and ingress['instance']==ident and ingress['unit']==s['unit'],'exclusive ingress required')
    args=Path('/proc',str(ident[0]),'cmdline').read_bytes().split(bytes([0]))
    require([args[i+1] for i,a in enumerate(args[:-1]) if a in (b'-np',b'--parallel')]==[b'1'],'single slot required')
    now=clock()
    require(0<=now-started<=min(10000,c['qa']['ageMs']),'host inventory stale')
    require(signal.get('schema')=='dr-qa/v1' and signal.get('status') in ('healthy','verified-idle') and signal.get('windowMs')==300000,'DR contract')
    scope=signal['scope']
    require(scope['source']==c['qa']['source'] and scope['uuid'] in gpu,'DR scope')
    require(all(d['reserve']>0 and d['peak']>0 for d in s['model']['devices']) and c['qa']['ramReserve']>0,'unconfigured reserves')
    require(swap_activity()==swap_before,'swap activity')
    psi=host_pressure(policy['maxPsi'],Path('/proc/pressure/memory').read_text())
    require(dr_policy()==policy,'DR policy drift')
    now=clock()
    require(0<=now-started<=min(10000,c['qa']['ageMs']),'host inventory expired')
    if signal.get('status')=='verified-idle':
        require(s['unit'].startswith('docker:'),'verified idle requires isolated container')
        idle_devices(s,docker_info(s,ident[0]))
        now=clock()
        require(0<=now-started<=min(10000,c['qa']['ageMs']),'device check expired')
    verify_projection(signal,policy,now)
    return dict(admit(s,c,signal,gpu,ram,now,probe,verified_idle=signal["status"]=="verified-idle"),psi=psi,policyDigest=policy['policyDigest'])
def challenge(s,c):
    require(s['mode']=='adopted' and 'probe' in s['grants'],'probe denied')
    ident=artifact(s,True)
    model=s['model']['alias']
    ids=[r['id'] for r in json.loads(request(s,'/v1/models'))['data']]
    require(ids==[model],'model mismatch')
    task=secrets.token_hex(12)
    body=dict(model=model,max_tokens=128,temperature=0,messages=[dict(role='user',content='Call verify with nonce '+task)],tools=[dict(type='function',function=dict(name='verify',parameters=dict(type='object',properties=dict(nonce=dict(type='string')),required=['nonce'])))],tool_choice='required')
    before=check(s,c,True);start=clock()
    instance.expected=ident[0]
    require(not (DB/'unknown').exists() and not (DB/'drain').exists(),'probe held')
    write(DB/'unknown',dict(lease=str(uuid4()),kind='probe',at=clock()))
    instance.preflight=lambda:confirm_dispatch(s,c,before,True)
    raw=request(s,'/v1/chat/completions',body,120)
    elapsed=clock()-start
    reply=json.loads(raw);call=reply['choices'][0]['message']['tool_calls'][0]['function']
    require(reply['model']==model and call['name']=='verify' and json.loads(call['arguments'])=={'nonce':task},'tool failure')
    require(artifact(s,False)==ident,'changed runtime')
    after=check(s,c,True)
    require(before['policyDigest']==after['policyDigest'],'policy changed during probe')
    result=dict(binding=digest(c),policyDigest=before['policyDigest'],service=s['id'],instance=ident,before=before,after=after,ms=elapsed,tool=digest(reply),at=clock())
    (DB/'unknown').unlink()
    return result
def confirm_dispatch(s,c,facts,probe=False):
    latest=check(s,c,probe)
    if 'qa' in facts:
        require((latest['qa'] is None)==(facts['qa'] is None),'DR state changed')
    require(latest['policyDigest']==facts['policyDigest'] and not (DB/'drain').exists(),'dispatch held')

def review(s,c,receipt):
    require(receipt['binding']==digest(c) and receipt['service']==s['id'] and receipt['instance']==artifact(s,False) and receipt['tool'],'stale qualification')
    facts=check(s,c)
    require(receipt.get('policyDigest')==facts['policyDigest'],'policy changed since probe')
    return facts
def observe(s):
    out=dict(id=s['id'],owner=s['owner'],kind=s['kind'],mode=s['mode'],model=s.get('model',{}).get('alias'),runtime=s['runtimeSha256'],source=s['telemetry'],status='unavailable',reason='No verified service metrics')
    try:
        out['pid']=process(s)[0];start=clock()
        path=dict(llama='/health',medgemma='/health',lens='/health',comfy='/system_stats')[s['kind']]
        request(s,path)
        out.update(httpMs=clock()-start,status='online')
        r=load(s['telemetry'])
        require(r['pid']==out['pid'] and 0<=clock()-r['at']<=10000 and r['service']==s['id'],'stale')
        fields='ttftMs prefillMs decodeTps requestMs queue requests errors oom active'.split()
        out['metrics']={k:r[k] for k in fields if type(r.get(k)) in (int,float) and math.isfinite(r[k]) and r[k]>=0}
        out.update(at=r['at'],reason='Undisclosed by exporter')
    except Exception:pass
    return out
def validate_stream(raw,alias):
    rows=[line[5:].strip() for line in raw.splitlines() if line.startswith(b'data:')]
    require(len(rows)>=2 and rows[-1]==b'[DONE]' and all(json.loads(r).get('model')==alias for r in rows[:-1]),'model stream')
def serve(s,c,receipt):
    socket=MON/'coding.sock'
    gate=threading.Lock()
    state={'lease':None,'last':None}
    class Handler(http.server.BaseHTTPRequestHandler):
        def log_message(self,*a):pass
        def do_POST(self):
            if not gate.acquire(False):self.send_error(429);return
            lease=str(uuid4());ok=False
            try:
                self.connection.settimeout(180)
                n=int(self.headers['Content-Length']);require(0<n<=4000000,'length')
                body=json.loads(self.rfile.read(n))
                require(self.path=='/v1/chat/completions' and self.headers.get('X-Profile')==digest(receipt) and body['model']==s['model']['alias'] and body['stream'] is True,'pin')
                require(not (set(body)&{'lora','chat_template','grammar_file','image_url','api_key'}),'override')
                facts=review(s,c,receipt)
                require(not (DB/'drain').exists() and not (DB/'unknown').exists(),'draining')
                state['lease']=lease;audit('admit',lease=lease,profile=digest(receipt),facts=facts)
                write(DB/'unknown',{'lease':lease})
                start=clock()
                instance.expected=receipt['instance'][0]
                instance.preflight=lambda:confirm_dispatch(s,c,facts)
                raw=request(s,self.path,body,300)
                validate_stream(raw,body['model'])
                state['last']=clock()-start
                (DB/'unknown').unlink()
                self.send_response(200);self.send_header('Content-Type','text/event-stream');self.end_headers();self.wfile.write(raw);ok=True
            except Exception as e:
                audit('blocked',lease=lease,error=type(e).__name__)
                with contextlib.suppress(Exception):self.send_error(503)
            finally:
                state['lease']=None;gate.release();audit('release',lease=lease,ok=ok)
    def watch():
        while True:
            try:
                ready=False
                try:review(s,c,receipt);ready=not (DB/'drain').exists() and not (DB/'unknown').exists()
                except Exception:pass
                m=s['model']
                row=dict(id=s['id'],digest=digest(receipt),model=m['alias'],context=m['context'],artifact_digest=m['sha256'],template_digest=m['templateSha256'],runtime_digest=s['runtimeSha256'],parser=m['parser'],at=clock(),ready=ready,**state)
                write(MON/'adoption.json',row,0o644)
            except Exception:pass
            time.sleep(2)
    if socket.is_socket():socket.unlink()
    with socketserver.ThreadingUnixStreamServer(str(socket),Handler) as srv:
        os.chown(socket,1000,1000);socket.chmod(0o600)
        threading.Thread(target=watch,daemon=True).start()
        srv.serve_forever()
def snapshot(c):
    rows=[observe(r) for r in c['services']]
    gpu,ram=inventory(c['services'])
    q=c['qa']
    try:
        qa=load(q['file'])
        report={k:qa[k] for k in ['at','p95','errors','oom','drain','queue','active'] if type(qa[k]) in (bool,int,float)}
    except Exception:report={}
    record=dict(at=clock(),services=rows,gpu=gpu,ram=ram,qa=report,objective=q['maxP95'])
    write(MON/'fleet.json',record,0o644)
    audit('metrics',sample=record)
    return record
def main():
    ap=argparse.ArgumentParser()
    ap.add_argument('action',choices=['validate','inventory','probe','serve','observe','drain','resume','reconcile','rollback'])
    ap.add_argument('config',type=Path)
    args=ap.parse_args();c=load(args.config);rows=registry(c)
    if args.action=='validate':print(digest(c));return
    private(args.config)
    require(os.geteuid()==0 and hashlib.sha256(Path('/etc/machine-id').read_text().strip().encode()).hexdigest()==c['machine'] and os.path.ismount('/data'),'host')
    os.umask(0o077)
    DB.mkdir(exist_ok=True);require(DB.resolve()==DB and DB.stat().st_uid==0 and not DB.stat().st_mode&0o077,'state')
    require(MON.resolve()==MON and MON.is_dir() and MON.stat().st_uid==0 and not MON.stat().st_mode&0o022,'monitor')
    act=args.action
    if act=='inventory':print(json.dumps(snapshot(c)));return
    if act=='observe':
        while True:
            try:snapshot(c)
            except Exception as e:audit('observer-error',reason=type(e).__name__)
            time.sleep(10)
    s=next(r for r in rows if r['id']==c['candidate'])
    proof=DB/'probe.json'
    if act=='drain':write(DB/'drain',{'at':clock()});return
    if act=='resume':review(s,c,load(proof));(DB/'drain').unlink(missing_ok=True);return
    if act=='reconcile':
        require((DB/'drain').exists() and not (MON/'coding.sock').exists(),'stop broker first')
        check(s,c);audit('idle-reconciled',receipt=load(DB/'unknown'));(DB/'unknown').unlink();return
    if act=='rollback':
        require((DB/'drain').exists() and not (DB/'unknown').exists() and not (MON/'coding.sock').exists(),'drain first')
        (MON/'adoption.json').unlink(missing_ok=True);proof.unlink(missing_ok=True);audit('detached');return
    with (DB/'lock').open('a') as lock:
        fcntl.flock(lock,fcntl.LOCK_EX|fcntl.LOCK_NB)
        if act=='probe':
            require(not (DB/'unknown').exists() and not (DB/'drain').exists(),'reconcile before probe')
            try:r=challenge(s,c)
            except Exception as e:
                audit('probe-failed',binding=digest(c),reason=type(e).__name__);raise
            write(proof,r);audit('probe',receipt=r);print(digest(r));return
        r=load(proof);review(s,c,r)
        try:serve(s,c,r)
        finally:(MON/'coding.sock').unlink(missing_ok=True)
if __name__=='__main__':main()
