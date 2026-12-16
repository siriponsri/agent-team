"""Confirm local API admission before TLS exposure. No secrets in output."""
from fleet import *
def smoke():
    values=dict(line.split('=',1) for line in private(ROOT/'secrets/service.env').read_text().splitlines())
    pin=load(ROOT/'config/adopt.json')
    receipt=load(DB/'probe.json')
    require(digest(receipt)==pin['digest'] and pin['id']==receipt['service'],'profile')
    def get(path,auth=True):
        conn=http.client.HTTPConnection('127.0.0.1',4310,timeout=10)
        try:
            conn.request('GET','/api/v1/'+path,headers={'Authorization':'Bearer '+values['OWNER_TOKEN']} if auth else {})
            r=conn.getresponse()
            require(r.status==(200 if auth else 401),'API status')
            return json.loads(r.read(1000000))
        finally:conn.close()
    get('fleet',False)
    data=get('fleet')
    require(data['admitted'] and not data['stale'] and any(x['id']==pin['id'] and x['status']=='online' for x in data['services']),'fleet')
    aliases=get('resources')
    require(aliases['mode']=='qml' and aliases['provider']=='pi' and {a['alias'] for a in aliases['profiles']}=={'main','coder','reviewer','planner'} and all(a['admitted'] and a['digest']==pin['digest'] for a in aliases['profiles']),'alias')
    require(get('capabilities')['releaseScope']=='coding','scope')
    return dict(at=clock(),scope='loopback readiness only',profile=pin['digest'],qa=data['qa'],api='PASS')
if __name__=='__main__':
    r=smoke();write(DB/'smoke.json',r);print(json.dumps(r))
