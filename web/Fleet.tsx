import {useRemote} from './api.tsx'
export default function Fleet({en}:{en:boolean}){
 const {data:f}=useRemote('/fleet',5000)
 if(!f?.services?.length)return null
 const t=(a:string,b:string)=>en?b:a
 return <section className="fleet-live">
 <header className="spread"><strong>{t("บริการบน QML","QML services")}</strong>
 <span>{f.stale?t("ข้อมูลเก่า","Stale"):Math.floor(f.age/1000)+" s"} · {f.admitted?t("รับงานได้","Admitted"):t("พักรับงาน","Paused")}</span></header>
 <p>DR p95 {f.qa.p95??'—'} / {f.objective} ms · {t("อายุข้อมูล QA","QA age")} {f.qa.at?Math.floor((Date.now()-f.qa.at)/1000)+' s':'—'} · Drain {String(f.qa.drain??'—')} · Lease {f.lease??'—'}</p>
 {f.services.map((s:any)=><details key={s.id}><summary>{s.model??s.id} · {s.owner} · {s.mode} · {s.status} · HTTP {s.httpMs??'—'} ms</summary>
 <p>PID {s.pid??'—'} · {s.id} · {s.runtime.slice(0,12)}</p>
 {Object.entries(f.gpu).map(([uuid,g]:[string,any])=>g.owners[s.id]!=null&&<p key={uuid}>{uuid} · {g.owners[s.id]} MiB</p>)}
 <dl>{Object.entries({ttftMs:'TTFT (ms)',prefillMs:'Prefill (ms)',decodeTps:'Decode (tok/s)',requestMs:'Request (ms)',queue:t('รอคิว','Queue'),active:t('กำลังทำงาน','Active'),requests:'Requests',errors:'Errors',oom:'OOM'}).map(([k,v])=><div key={k}><dt>{v}</dt><dd>{s.metrics?.[k]??'—'}</dd></div>)}</dl>
 <small>— {en?s.reason:t('ไม่มีข้อมูลที่ตรวจสอบได้จากบริการ','Unavailable')}</small></details>)}
 </section>
}
