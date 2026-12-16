import unittest,copy,tempfile,json,hashlib,sys
from pathlib import Path
from unittest.mock import patch
import fleet as f
import knowledge as k
class Fleet(unittest.TestCase):
    def setUp(self):
        self.s=dict(id='q',unit='test.service',runtimeSha256='b'*64,artifactRef='demo',owner='team',mode='adopted',endpoint='http://127.0.0.1:8080',tokenFile='/etc/test',telemetry='/run/metrics',policy='internal',kind='llama',grants=['observe','infer','probe'],model=dict(alias='test',sha256='a'*64,revision='rev',license='test',path='/data/shared/models/example',templateSha256='a'*64,ggufArchitecture='toy',fileType=1,quantization='q',architecture='sm_70',parser='openai-tools',context=4096,concurrency=1,ramHeadroom=300,devices=[dict(uuid='GPU-ab',peak=100,reserve=80)],numa='1',offload='none',kv='f16',kernel='test',totalParams=1,activeParams=1))
        self.c=dict(version=1,machine='1'*64,candidate='q',services=[self.s],qa=dict(file='/run/qa',ageMs=1000,source='dr',baseline=100,samples=5,maxP95=150,degradationPct=10,ramReserve=500))
        self.qa=dict(source='dr',samples=5,p95=105,drain=False,errors=0,oom=0,at=2000,queue=0,active=0)
        self.g={'GPU-ab':dict(sm='7.0',free=130,owners={'q':50})}
    def test_shard_order(self):
        m=dict(path='/data/shared/models/test-00001-of-00002.gguf',sha256='a'*64)
        with self.assertRaises(ValueError):f.shards(m)
        m['shards']=[dict(path=m['path'].replace('00001','00002'),sha256='b'*64)]
        self.assertEqual(len(f.shards(m)),2)
    def test_registry(self):
        f.registry(self.c)
        for key,val in [('mode','observed'),('endpoint','http://remote:8080'),('grants',['observe','stop']),('unit','bad;curl')]:
            with self.assertRaises(Exception):f.registry(dict(self.c,services=[dict(self.s,**{key:val})]))
    def test_pressure(self):
        check=lambda q:f.admit(self.s,self.c,q,self.g,800,2500)
        check(self.qa)
        for key,val in [('source','other'),('p95',111),('at',1000),('at',3000),('oom',1),('drain',True),('queue',1),('samples',4)]:
            with self.assertRaises(ValueError):check(dict(self.qa,**{key:val}))
        self.g['GPU-ab']['free']-=1
        with self.assertRaises(ValueError):check(self.qa)
        self.g['GPU-ab'].update(free=200,owners={'q':50,'unknown-99':1})
        with self.assertRaises(ValueError):check(self.qa)
    def test_no_inference_observed(self):
        self.s['mode']='observed'
        with patch.object(f,'request') as call:
            with self.assertRaises(ValueError):f.challenge(self.s,self.c)
            call.assert_not_called()
    def test_nonce_and_instance(self):
        def reply(s,path,b=None,*args):
            if not b:return b'{"data":[{"id":"test"}]}'
            n=b['messages'][0]['content'].split()[-1]
            return f.pack(dict(model='test',choices=[dict(message=dict(tool_calls=[dict(function=dict(name='verify',arguments=json.dumps({'nonce':n}))) ]))]))
        with tempfile.TemporaryDirectory() as folder,patch.object(f,'DB',Path(folder)),patch.object(f,'artifact',return_value=[1]) as art,patch.object(f,'request',side_effect=reply),patch.object(f,'check'):
            r=f.challenge(self.s,self.c);art.return_value=[2]
            with self.assertRaises(ValueError):f.review(self.s,self.c,r)
    def test_private(self):
        with tempfile.TemporaryDirectory() as d:
            p=Path(d)/'out'
            with self.assertRaises(ValueError):k.export([{'kind':'desktop-private'}],p)
            self.assertFalse(p.exists())
    def test_pinned_command(self):
        spec=dict(kind='skill',source='qml-resource-check',workspace='w',role='main',expires=f.clock()+10000,version=hashlib.sha256(b'ok').hexdigest())
        run=lambda *a,**kw:type('Result',(),dict(stdout='ok'))()
        self.assertEqual(k.capture(spec,run)['text'],'ok')
        with self.assertRaises(ValueError):k.capture(dict(spec,source='--propose'),run)
    def test_prometheus(self):
        from metrics import metrics
        names=dict(queue='llama_queue',active='llama_active',ttftMs='unavailable')
        self.assertEqual(metrics('llama_queue 0\nllama_active 2',names),dict(queue=0,active=2))
        with self.assertRaises(ValueError):metrics('llama_queue NaN',names)
    def test_local_listener_and_refused_redirect(self):
        from http.server import HTTPServer,BaseHTTPRequestHandler
        import os,threading
        class Handler(BaseHTTPRequestHandler):
            def do_GET(self):
                self.send_response(200 if self.path=='/health' else 302)
                self.end_headers();self.wfile.write(b'ok')
            def log_message(self,*a):pass
        with HTTPServer(('127.0.0.1',0),Handler) as srv:
            pid=os.getpid()
            s=dict(self.s,endpoint='http://127.0.0.1:'+str(srv.server_port),runtimeSha256=f.checksum('/proc/self/exe'),tokenFile=None)
            thread=threading.Thread(target=srv.serve_forever,daemon=True);thread.start()
            try:
                with patch.object(f,'run',return_value=str(pid)):
                    self.assertEqual(f.request(s,'/health'),b'ok')
                    with self.assertRaises(ValueError):f.request(s,'/redirect')
                    with self.assertRaises(ValueError):f.request(dict(s,runtimeSha256='0'*64),'/health')
            finally:srv.shutdown();thread.join()
    def test_stream_pin(self):
        frames=b'data: {"model":"demo"}\n\ndata: [DONE]\n'
        f.validate_stream(frames,'demo')
        with self.assertRaises(ValueError):f.validate_stream(frames,'other')
        with self.assertRaises(ValueError):f.validate_stream(frames.split(b'[DONE]')[0],'demo')
    def test_compare_grant_refuses_observed(self):
        import compare
        cfg=copy.deepcopy(self.c)
        second=dict(cfg['services'][0],id='other',unit='other.service',endpoint='http://127.0.0.1:8090',mode='observed',grants=['observe'])
        cfg['services'].append(second)
        grant=dict(purpose='synthetic-paired',expires=f.clock()+50000,input=f.digest({}),binding=f.digest(cfg),ids=['q','other'])
        with patch.object(compare,'request') as send:
            with self.assertRaises(ValueError):compare.compare(cfg,grant,{})
            send.assert_not_called()
