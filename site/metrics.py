"""Read llama.cpp Prometheus values with explicit field mapping. Missing fields stay absent."""
from fleet import *
def metrics(text,mapping):
    data={}
    for line in text.splitlines():
        if not line or line.startswith('#'):continue
        parts=line.split()
        if len(parts)<2:continue
        if parts[0] in mapping.values():
            require(parts[0] not in data,'ambiguous sample')
            val=float(parts[1]);require(math.isfinite(val) and val>=0,'invalid sample')
            data[parts[0]]=int(val) if val.is_integer() else val
    return {k:data[v] for k,v in mapping.items() if v in data and k in 'ttftMs prefillMs decodeTps requestMs queue active requests errors oom'.split()}
if __name__=='__main__':
    c=load(private(sys.argv[1]));s=next(s for s in registry(c) if s['id']==c['candidate'])
    require(s['kind']=='llama' and s['telemetry']=='/run/agent-team/llama.json' and c['machine']==hashlib.sha256(Path('/etc/machine-id').read_text().strip().encode()).hexdigest(),'source')
    mapping=load(private(sys.argv[2]))
    while True:
        try:
            pid=process(s);at=clock()
            values=metrics(request(s,'/metrics').decode(),mapping)
            require(pid==process(s),'pid')
            write(Path(s['telemetry']),dict(pid=pid[0],instance=pid,at=at,service=s['id'],**values))
        except Exception:print('metrics unavailable',file=sys.stderr)
        time.sleep(1)
