import { pool } from "./store.ts";
import { sockets } from "./bridge.ts";

// Owner-only status projection. Never forward prompts, tool arguments, paths or model credentials.
// Share a short-lived read among concurrent owner tabs. No workspace execution here.
let cached: ReturnType<typeof snapshot> | undefined;
export function topology() {
  if (!cached) {
    cached = snapshot();
    setTimeout(() => {
      cached = undefined;
    }, 350).unref();
  }
  return cached;
}
async function snapshot() {
  const { rows } = await pool.query(`
 WITH chosen AS (
 SELECT id,state,target,seq,created,data FROM jobs
 ORDER BY (state not in ('completed','failed','cancelled')) DESC,created DESC,id LIMIT 25)
 SELECT j.id,j.state,j.target,j.seq,t.name,
 j.data->>'mode' as mode,j.data->>'preset_id' as preset,
 j.data#>>'{client_context,adapter_id}' as adapter,
 e.data->>'type' as event,e.data->>'occurred_at' as at,
 e.data#>>'{payload,tool}' as tool,e.data#>>'{payload,task_id}' as actor,
 (select json_agg(json_build_object('id',v->>'task_id','role',v->>'role','state',v->>'state',
 'depends',v->'depends_on','model',j.data->'models'->(v->>'role')->>'profile_id') order by ord)
 from jsonb_array_elements(j.data->'tasks') with ordinality a(v,ord)) as tasks
 FROM chosen j JOIN targets t ON t.id=j.target LEFT JOIN events e ON e.job=j.id AND e.seq=j.seq
 ORDER BY (j.state not in ('completed','failed','cancelled')) DESC,j.created DESC,j.id`);
  return rows.map((r) => ({
    ...r,
    online: sockets.has(r.target),
    tasks: r.tasks || [],
  }));
}
