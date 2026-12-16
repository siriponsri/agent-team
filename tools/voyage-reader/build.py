from pathlib import Path as P
import hashlib,tempfile,subprocess,shutil,os
base=P(__file__).resolve().parent
r=base.parents[1]
with tempfile.TemporaryDirectory(prefix='mv-reader-',dir=r) as tmp:
 w=P(tmp)
 for n in ['theme.css','voyage.css','ResourceChart.tsx','resource.css','modelvoyage.svg']:
  src=r/'web'/n if not n.endswith('svg') else r/'web/public'/n
  shutil.copyfile(src,w/n)
 s=(r/'web/Voyage.tsx').read_text(encoding='utf8')
 assert hashlib.sha256(s.encode()).hexdigest()=='c24e958b47bb874b210f25a79907acec0867d2a9efd98c08b2e1fca6fbb981be'
 lines=s.splitlines()
 skip=set([249,250,251,0,2,116,118,272,273,336,498,*range(123,139),*range(141,169),*range(505,517)])
 src='\n'.join(l for i,l in enumerate(lines[:633]) if i not in skip)
 src=src.replace('const source = useRemote("/voyage", 10000),','const source = useRemote();').replace('[find, setFind] = useState(""),','[find, setFind] = useState("");')
 src=src.replace('export default function Voyage({ en, admin }: { en: boolean; admin: boolean }) {','export default function Voyage(){const en=false,admin=false;')
 src=src[:src.index('  function download()')]+src[src.index('  const badge ='):]
 src=src.replace('\u3000\u00b7\u3000',', ').replace(' \u00b7 ', ', ').replace('"\u2014"','"No data"')
 src=src.replace('<Load source={source} />','<Load source={source} />').replace('{source.data && (','{source.data && servers.length>0 && (')
 src=src.replace('เวลาตรวจรายการวัดจากการขอรายชื่อโมเดล เครื่องหมาย — หมายถึงไม่มีค่าที่วัดได้','No data หมายถึงยังไม่มีค่าที่วัดได้').replace('·',',').replace('  , ', '  {", "}')
 chart=w/'ResourceChart.tsx'
 chart.write_text(chart.read_text().replace(' · ', ', ').replace('"—"','"No data"'))
 src=src.replace(',\n              {rows.length}',',{ " " }\n              {rows.length}').replace(',\n              {t("ตรวจทุก',',{ " " }\n              {t("ตรวจทุก')
 src=src.replace('ตรวจทุก 10 วินาที','ตรวจทุก 10 วินาที').replace('{t("ตรวจทุก 10 วินาที", "Checks every 10 seconds")}','{document.body.dataset.mode==="demo"?"ตัวอย่าง":t("ตรวจทุก 10 วินาที", "Checks every 10 seconds")}')
 src+='</section>);}\n'
 (w/'Voyage.tsx').write_text(src,encoding='utf8')
 for n in ['reader.css','index.html','main.tsx','api.tsx']:
  shutil.copyfile(base/(n+'.in' if n.endswith('.tsx') else n),w/n)
 subprocess.run(['node',str(r/'node_modules/vite/bin/vite.js'),'build',str(w)],cwd=r,check=True)
 out=P(os.environ.get('MV_OUTPUT',str(base/'dist'))).resolve()
 if out.exists():raise SystemExit('Choose a fresh output directory')
 shutil.copytree(w/'dist',out)
 shutil.copyfile(base/'_headers',out/'_headers')
 (out/'status.json').write_text('{"servers":[]}\n')
