/** ModelVoyage offline paired-run simulator. No network, model loading, or clinical inference. */
export const SCHEMA_VERSION = '0.2.0';
export const TARGET_LABELS = Object.freeze({ 'dr-train': 'dr-train', qml: 'QML' });
export const TARGETS = Object.freeze(Object.keys(TARGET_LABELS));
export const LIMITS = Object.freeze({ files: 20, fileBytes: 15 * 1024 * 1024, totalBytes: 150 * 1024 * 1024, pixels: 40_000_000 });
export const PROFILES = deepFreeze({
  'retfound-cfp': { name: 'RETFound', model_id: 'retfound-aptos5', modality: 'CFP', task_kind: 'VISION_CLASSIFICATION' },
  'uspec-uwf': { name: 'USPEC', model_id: 'uspec-uwf-grading', modality: 'UWF', task_kind: 'VISION_CLASSIFICATION' },
  'prism-cfp': { name: 'PRISM', model_id: 'prism-dr-5fold', modality: 'CFP', task_kind: 'VISION_DETECTION' }
});
export const TERMINAL = Object.freeze(['SUCCEEDED', 'FAILED', 'TIMED_OUT', 'BLOCKED', 'CANCELLED']);
const STATES = ['WAITING', 'RUNNING', 'PAUSED', 'COMPLETED', 'PARTIAL', 'STOPPED', 'FAILED', 'RECONCILIATION_REQUIRED'];
const RESULT_STATES = ['QUEUED', 'RUNNING', ...TERMINAL, 'UNCERTAIN_EXECUTION'];
export function copy(value) { return JSON.parse(JSON.stringify(value)); }
export function deepFreeze(value) { if (value && typeof value === 'object' && !Object.isFrozen(value)) { Object.freeze(value); for (const child of Object.values(value)) deepFreeze(child); } return value; }
export function uid(prefix = 'id', cryptoApi = globalThis.crypto) {
  if (!cryptoApi?.getRandomValues) throw new Error('CRYPTO_UNAVAILABLE');
  const bytes = cryptoApi.getRandomValues(new Uint8Array(16));
  return `${prefix}_${Array.from(bytes, b => b.toString(16).padStart(2, '0')).join('')}`;
}
export function hasWebCrypto(cryptoApi = globalThis.crypto) { return !!(cryptoApi?.subtle?.digest && cryptoApi?.getRandomValues); }
export async function contentFingerprint(bytes, cryptoApi = globalThis.crypto) {
  if (!hasWebCrypto(cryptoApi)) throw new Error('SHA256_UNAVAILABLE');
  const digest = await cryptoApi.subtle.digest('SHA-256', bytes);
  return Array.from(new Uint8Array(digest), b => b.toString(16).padStart(2, '0')).join('');
}
function requireCondition(ok, code) { if (!ok) throw new Error(code); }
function int(value, min, max) { return Number.isSafeInteger(value) && value >= min && value <= max; }
function finite(value, min = 0, max = Number.MAX_SAFE_INTEGER) { return Number.isFinite(value) && value >= min && value <= max; }
function safeId(value) { return typeof value === 'string' && /^[A-Za-z0-9_-]{1,90}$/.test(value); }

/** Read encoded dimensions before decoding; reject oversized supported rasters early. */
export function inspectRaster(input) {
  const b = input instanceof Uint8Array ? input : new Uint8Array(input);
  requireCondition(b.byteLength > 0 && b.byteLength <= LIMITS.fileBytes, 'FILE_SIZE_LIMIT');
  const dv = new DataView(b.buffer, b.byteOffset, b.byteLength);
  const str = (start, n) => String.fromCharCode(...b.subarray(start, start + n));
  let width, height, mime;
  if (b.length >= 24 && [137,80,78,71,13,10,26,10].every((v, i) => b[i] === v)) {
    requireCondition(str(12, 4) === 'IHDR' && dv.getUint32(8) === 13, 'PNG_HEADER_INVALID');
    width = dv.getUint32(16); height = dv.getUint32(20); mime = 'image/png';
  } else if (b.length >= 4 && b[0] === 255 && b[1] === 216) {
    mime = 'image/jpeg'; let p = 2;
    while (p + 3 < b.length) {
      requireCondition(b[p] === 255, 'JPEG_HEADER_INVALID');
      while (b[p] === 255) p++;
      const marker = b[p++];
      if (marker === 0xd9 || marker === 0xda) break;
      if (marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) continue;
      requireCondition(p + 2 <= b.length, 'JPEG_HEADER_INVALID');
      const length = dv.getUint16(p);
      requireCondition(length >= 2 && p + length <= b.length, 'JPEG_HEADER_INVALID');
      if ([0xc0,0xc1,0xc2,0xc3,0xc5,0xc6,0xc7,0xc9,0xca,0xcb,0xcd,0xce,0xcf].includes(marker)) {
        requireCondition(length >= 8, 'JPEG_HEADER_INVALID');
        height = dv.getUint16(p + 3); width = dv.getUint16(p + 5); break;
      }
      p += length;
    }
  } else if (b.length >= 20 && str(0, 4) === 'RIFF' && str(8, 4) === 'WEBP') {
    mime = 'image/webp'; requireCondition(dv.getUint32(4, true) + 8 === b.length, 'WEBP_HEADER_INVALID');
    let p = 12;
    while (p + 8 <= b.length) {
      const chunk = str(p, 4), length = dv.getUint32(p + 4, true), data = p + 8;
      requireCondition(data + length <= b.length, 'WEBP_HEADER_INVALID');
      if (chunk === 'VP8X' && length >= 10) {
        requireCondition((b[data] & 2) === 0, 'ANIMATED_IMAGE_UNSUPPORTED');
        width = 1 + b[data+4] + (b[data+5]<<8) + (b[data+6]<<16);
        height = 1 + b[data+7] + (b[data+8]<<8) + (b[data+9]<<16); break;
      }
      if (chunk === 'VP8L' && length >= 5 && b[data] === 0x2f) {
        const bits = dv.getUint32(data+1, true); width = (bits & 0x3fff) + 1; height = ((bits >>> 14) & 0x3fff) + 1; break;
      }
      if (chunk === 'VP8 ' && length >= 10 && b[data+3] === 0x9d && b[data+4] === 1 && b[data+5] === 0x2a) {
        width = dv.getUint16(data+6, true) & 0x3fff; height = dv.getUint16(data+8, true) & 0x3fff; break;
      }
      p = data + length + (length & 1);
    }
  } else throw new Error('FORMAT_UNSUPPORTED');
  requireCondition(int(width, 1, 100_000) && int(height, 1, 100_000), 'IMAGE_DIMENSIONS_INVALID');
  requireCondition(width * height <= LIMITS.pixels, 'DECODE_PIXEL_LIMIT');
  return { mime, width, height, bytes: b.byteLength };
}

function cleanCase(c, index) {
  requireCondition(safeId(c.case_id), 'CASE_ID_INVALID');
  requireCondition(['LOCAL_FILE', 'NONCLINICAL_SYNTHETIC'].includes(c.input_origin), 'INPUT_ORIGIN_INVALID');
  requireCondition(int(c.width, 1, 100_000) && int(c.height, 1, 100_000) && c.width*c.height <= LIMITS.pixels, 'DECODE_PIXEL_LIMIT');
  requireCondition(int(c.bytes, 1, LIMITS.fileBytes), 'FILE_SIZE_LIMIT');
  requireCondition(['image/jpeg', 'image/png', 'image/webp'].includes(c.mime), 'FORMAT_UNSUPPORTED');
  return { case_id: c.case_id, case_index: index+1, input_origin: c.input_origin, width: c.width, height: c.height, bytes: c.bytes, mime: c.mime };
}
export function createManifest({ profile_id, cases, seed = 'voyage-20', scenario = 'faults', workspace_id = uid('ws'), workspace_revision = 1, session_id = uid('session') }) {
  requireCondition(Object.hasOwn(PROFILES, profile_id), 'PROFILE_INVALID');
  requireCondition(Array.isArray(cases) && cases.length > 0 && cases.length <= LIMITS.files, 'FILE_COUNT_LIMIT');
  requireCondition(typeof seed === 'string' && seed.length >= 1 && seed.length <= 80 && !/[\u0000-\u001f]/.test(seed), 'SEED_INVALID');
  requireCondition(['clean', 'faults', 'unknown'].includes(scenario), 'SCENARIO_INVALID');
  requireCondition(safeId(workspace_id) && safeId(session_id) && int(workspace_revision,1,1_000_000), 'IDENTITY_INVALID');
  const safeCases = cases.map(cleanCase);
  requireCondition(new Set(safeCases.map(c=>c.case_id)).size === cases.length, 'CASE_DUPLICATE');
  requireCondition(safeCases.reduce((sum,c)=>sum+c.bytes,0) <= LIMITS.totalBytes, 'TOTAL_SIZE_LIMIT');
  const profile = PROFILES[profile_id];
  return deepFreeze({ schema_version: SCHEMA_VERSION, execution_mode: 'MOCK_SIMULATION', data_origin: 'SYNTHETIC_DEMO', timing_origin: 'SIMULATED', workspace_id, workspace_revision, session_id, profile_id, ...copy(profile), seed, scenario, cases: safeCases,
    targets: TARGETS.map(target_id => ({ target_id, child_run_id: uid('run'), configuration: { evidence: 'AUTHORED_MOCK_CONFIG', simulator: 'paired-synthetic-v1', model_id: profile.model_id, precision: target_id === 'qml' ? 'SIMULATED_FP16' : 'SIMULATED_FP32', preprocessing: `${profile.modality.toLowerCase()}-demo-v1`, weights: null, observed_hardware: null } })),
    policy: { order: 'ONE_IMAGE_TWO_TARGETS_THEN_BARRIER', maximum_active_per_target: 1, maximum_active_global: 2, retry: 'NONE', score_tolerance: 0.02, box_matcher: 'class-aware-iou-greedy-v1', box_iou_threshold: 0.5, box_score_threshold: 0.25 },
    created_at: new Date().toISOString(), quality_status: 'NOT_EVALUATED', labels_status: 'ABSENT'
  });
}

function queuedResult(target) { return { target_id: target.target_id, child_run_id: target.child_run_id, invocation_id: uid('inv'), status: 'QUEUED', started: false, termination_confirmed: false, data_origin: null, timing_origin: 'NOT_OBSERVED', simulated_latency_ms: null, simulated_duration_ms: null, simulated_provider_ms: null, client_rtt_ms: null, schedule_wait_ms: null, admission_wait_ms: null, provider_phases_ms: null, dispatch_skew_ms: null, prediction: null, reason_code: 'NOT_DISPATCHED' }; }
function safePrediction(prediction, task) {
  requireCondition(prediction && prediction.task_kind === task, 'PREDICTION_TASK_INVALID');
  if (task === 'VISION_CLASSIFICATION') {
    requireCondition(JSON.stringify(prediction.class_order) === '[0,1,2,3,4]', 'CLASS_ORDER_INVALID');
    requireCondition(Array.isArray(prediction.scores) && prediction.scores.length === 5 && prediction.scores.every(x=>finite(x,0,1)), 'SCORES_INVALID');
    requireCondition(Math.abs(prediction.scores.reduce((a,b)=>a+b,0) - 1) < 0.00001, 'SCORES_SUM_INVALID');
    const max = Math.max(...prediction.scores);
    requireCondition(int(prediction.grade,0,4) && prediction.grade === prediction.scores.indexOf(max), 'GRADE_INVALID');
    return { task_kind: task, class_order: [0,1,2,3,4], grade: prediction.grade, scores: [...prediction.scores] };
  }
  requireCondition(prediction.coordinate_space === 'NORMALIZED_XYXY' && prediction.class_schema === 'MOCK_LESION_CLASSES_V1', 'COORDINATES_INVALID');
  requireCondition(Array.isArray(prediction.boxes) && prediction.boxes.length <= 100, 'BOX_COUNT_INVALID');
  const boxes = prediction.boxes.map(b => {
    requireCondition(['MOCK_A','MOCK_B','MOCK_C'].includes(b.class_id) && finite(b.score,0,1) && Array.isArray(b.xyxy) && b.xyxy.length === 4 && b.xyxy.every(v=>finite(v,0,1)) && b.xyxy[0] < b.xyxy[2] && b.xyxy[1] < b.xyxy[3], 'BOX_INVALID');
    return { class_id: b.class_id, score: b.score, xyxy: [...b.xyxy] };
  });
  return { task_kind: task, coordinate_space: 'NORMALIZED_XYXY', class_schema: 'MOCK_LESION_CLASSES_V1', boxes };
}
function normalizeOutcome(raw, base, task) {
  requireCondition(raw && ['SUCCEEDED', 'FAILED', 'TIMED_OUT', 'BLOCKED'].includes(raw.status), 'ADAPTER_OUTCOME_INVALID');
  requireCondition(raw.termination_confirmed === true && raw.data_origin === 'SYNTHETIC_DEMO' && raw.timing_origin === 'SIMULATED', 'ADAPTER_PROVENANCE_INVALID');
  requireCondition(finite(raw.simulated_duration_ms,0,600_000), 'SIMULATED_DURATION_INVALID');
  if (raw.status === 'SUCCEEDED') requireCondition(finite(raw.simulated_latency_ms,0,600_000) && raw.simulated_latency_ms === raw.simulated_duration_ms, 'SIMULATED_LATENCY_INVALID');
  return { ...base, status: raw.status, started: true, termination_confirmed: true, data_origin: 'SYNTHETIC_DEMO', timing_origin: 'SIMULATED', simulated_latency_ms: raw.status === 'SUCCEEDED' ? raw.simulated_latency_ms : null, simulated_duration_ms: raw.simulated_duration_ms,
    simulated_provider_ms: raw.status === 'SUCCEEDED' && finite(raw.simulated_provider_ms,0,raw.simulated_duration_ms) ? raw.simulated_provider_ms : null,
    prediction: raw.status === 'SUCCEEDED' ? safePrediction(raw.prediction,task) : null,
    reason_code: raw.status === 'SUCCEEDED' ? null : (raw.status === 'TIMED_OUT' ? 'CONFIRMED_MOCK_TIMEOUT' : raw.status === 'BLOCKED' ? 'CONFIRMED_MOCK_BLOCK' : 'CONFIRMED_MOCK_FAILURE') };
}
function uncertainOutcome(base) { return { ...base, status: 'UNCERTAIN_EXECUTION', started: true, termination_confirmed: false, data_origin: null, timing_origin: 'NOT_OBSERVED', simulated_latency_ms: null, simulated_duration_ms: null, simulated_provider_ms: null, prediction: null, reason_code: 'UNEXPECTED_ADAPTER_OUTCOME' }; }

/** Pseudorandom generator is ONLY for synthetic output; it is not the image fingerprint. */
function seeded(text) { let s = 2166136261; for (const c of text) { s ^= c.charCodeAt(0); s = Math.imul(s,16777619); } return () => { s += 0x6D2B79F5; let t = s; t = Math.imul(t ^ t>>>15,t|1); t ^= t + Math.imul(t ^ t>>>7,t|61); return ((t ^ t>>>14)>>>0)/4294967296; }; }
const round = (n, digits = 4) => Number(n.toFixed(digits));
export function syntheticOutcome({ manifest, case: item, target_id }) {
  const r = seeded(`${manifest.seed}:${manifest.profile_id}:${item.case_index}`);
  const targetRng = seeded(`${manifest.seed}:${manifest.profile_id}:${item.case_index}:${target_id}`);
  const isQml = target_id === 'qml';
  const ms = Math.round((manifest.task_kind === 'VISION_DETECTION' ? 1300 : 760) + r()*520 + (isQml ? -110 : 0) + targetRng()*170);
  let status = 'SUCCEEDED';
  if (manifest.scenario === 'faults' && item.case_index === 3 && target_id === 'dr-train') status = 'FAILED';
  if (manifest.scenario === 'faults' && item.case_index === 7 && isQml) status = 'TIMED_OUT';
  if (manifest.scenario === 'unknown' && item.case_index === 2 && isQml) return { status: 'UNRECOGNIZED_ADAPTER_RESULT' };
  const outcome = { status, data_origin: 'SYNTHETIC_DEMO', timing_origin: 'SIMULATED', termination_confirmed: true, simulated_duration_ms: status === 'TIMED_OUT' ? 2000 : ms, simulated_latency_ms: status === 'SUCCEEDED' ? ms : null, simulated_provider_ms: status === 'SUCCEEDED' ? Math.round(ms*0.72) : null, prediction: null };
  if (status !== 'SUCCEEDED') return outcome;
  if (manifest.task_kind === 'VISION_CLASSIFICATION') {
    let grade = Math.floor(r()*5); if (isQml && item.case_index%5 === 0) grade = (grade+1)%5;
    const weights = Array.from({length:5}, (_, i)=>0.05+r()*0.18+(i === grade ? 1.5 : 0)+(isQml ? targetRng()*0.02 : 0));
    const total = weights.reduce((a,b)=>a+b,0), scores = weights.map(x=>x/total);
    outcome.prediction = { task_kind: 'VISION_CLASSIFICATION', class_order:[0,1,2,3,4], grade: scores.indexOf(Math.max(...scores)), scores };
  } else {
    const count = item.case_index % 5;
    const boxes = Array.from({length:count}, (_, i) => { const x = 0.06+r()*0.63, y = 0.06+r()*0.63, w = 0.07+r()*0.12, h = 0.07+r()*0.12, shift = isQml ? (targetRng()-0.5)*0.018 : 0; return { class_id: ['MOCK_A','MOCK_B','MOCK_C'][i%3], score: round(0.5+r()*0.45), xyxy: [x+shift,y+shift,x+w+shift,y+h+shift].map(n=>round(Math.max(0,Math.min(1,n)))) }; });
    if (isQml && item.case_index%4 === 0) boxes.push({class_id:'MOCK_C',score:0.7,xyxy:[0.74,0.75,0.88,0.9]});
    outcome.prediction = {task_kind:'VISION_DETECTION',coordinate_space:'NORMALIZED_XYXY',class_schema:'MOCK_LESION_CLASSES_V1',boxes};
  }
  return outcome;
}
export function createMockAdapter({ playback_scale = 0.15, sleep = ms=>new Promise(resolve=>setTimeout(resolve,ms)) } = {}) {
  requireCondition(finite(playback_scale,0,10), 'PLAYBACK_INVALID');
  return async context => { const result = syntheticOutcome(context); await sleep(Math.max(0,Math.round((result.simulated_duration_ms ?? 900)*playback_scale))); return result; };
}
export function iou(a, b) { const intersection = Math.max(0,Math.min(a[2],b[2])-Math.max(a[0],b[0])) * Math.max(0,Math.min(a[3],b[3])-Math.max(a[1],b[1])); const union = (a[2]-a[0])*(a[3]-a[1])+(b[2]-b[0])*(b[3]-b[1])-intersection; return union > 0 ? intersection/union : 0; }
export function matchBoxes(left, right, threshold = 0.5, scoreThreshold = 0.25) {
  const a = left.filter(b=>b.score>=scoreThreshold), b = right.filter(b=>b.score>=scoreThreshold), candidates=[];
  a.forEach((x,ai)=>b.forEach((y,bi)=>{ if(x.class_id===y.class_id){const value=iou(x.xyxy,y.xyxy); if(value>=threshold)candidates.push({ai,bi,iou:value,score_delta:y.score-x.score});} }));
  candidates.sort((x,y)=>y.iou-x.iou||x.ai-y.ai||x.bi-y.bi);
  const usedA=new Set(),usedB=new Set(), matches=[];
  for (const candidate of candidates) if(!usedA.has(candidate.ai)&&!usedB.has(candidate.bi)){usedA.add(candidate.ai);usedB.add(candidate.bi);matches.push(candidate);}
  return { matcher:'class-aware-iou-greedy-v1',coordinate_space:'NORMALIZED_XYXY',iou_threshold:threshold,score_threshold:scoreThreshold,matched_count:matches.length,dr_train_only:a.length-matches.length,qml_only:b.length-matches.length,mean_iou:matches.length?round(matches.reduce((s,x)=>s+x.iou,0)/matches.length):null,mean_abs_score_delta:matches.length?round(matches.reduce((s,x)=>s+Math.abs(x.score_delta),0)/matches.length):null,matches };
}
export function comparePair(row, manifest) {
  const a=row.results['dr-train'],b=row.results.qml;
  if(a.status!=='SUCCEEDED'||b.status!=='SUCCEEDED')return {status:'UNAVAILABLE',reason_code:'PAIRED_SUCCESS_REQUIRED',simulated_latency_delta_ms:null,prediction_diff:null};
  const prediction_diff = manifest.task_kind==='VISION_CLASSIFICATION' ? { kind:'CLASSIFICATION',class_order:[0,1,2,3,4],dr_train_grade:a.prediction.grade,qml_grade:b.prediction.grade,grade_changed:a.prediction.grade!==b.prediction.grade,max_abs_score_delta:round(Math.max(...a.prediction.scores.map((s,i)=>Math.abs(s-b.prediction.scores[i])))),score_tolerance:manifest.policy.score_tolerance,within_score_tolerance:a.prediction.scores.every((s,i)=>Math.abs(s-b.prediction.scores[i])<=manifest.policy.score_tolerance) } : {kind:'DETECTION',...matchBoxes(a.prediction.boxes,b.prediction.boxes,manifest.policy.box_iou_threshold,manifest.policy.box_score_threshold)};
  return {status:'AVAILABLE',reason_code:null,simulated_latency_delta_ms:b.simulated_latency_ms-a.simulated_latency_ms,prediction_diff};
}

export class PairEngine {
  #manifest; #rows; #state='WAITING'; #cursor=0; #trace=[]; #listeners=new Set(); #promise=null; #pause=false; #stop=false; #adapter;
  constructor(manifest, { adapter=createMockAdapter() }={}) {
    requireCondition(manifest?.execution_mode==='MOCK_SIMULATION'&&manifest?.data_origin==='SYNTHETIC_DEMO','MOCK_ONLY');
    this.#manifest=deepFreeze(copy(manifest)); this.#adapter=adapter;
    this.#rows=manifest.cases.map(c=>({case_id:c.case_id,case_index:c.case_index,results:Object.fromEntries(manifest.targets.map(t=>[t.target_id,queuedResult(t)])),diff:{status:'UNAVAILABLE',reason_code:'PAIRED_SUCCESS_REQUIRED',simulated_latency_delta_ms:null,prediction_diff:null}}));
    this.#event('SESSION_FROZEN');
  }
  get manifest(){return this.#manifest;}
  get state(){return this.#state;}
  subscribe(listener){this.#listeners.add(listener);return()=>this.#listeners.delete(listener);}
  #emit(){const snapshot=this.snapshot();for(const listener of this.#listeners){try{listener(snapshot);}catch{/* Rendering/storage cannot change scheduling truth. */}}}
  #event(kind,fields={}){this.#trace.push({seq:this.#trace.length+1,kind,...fields});}
  snapshot(){return deepFreeze(copy({schema_version:SCHEMA_VERSION,kind:'MODELVOYAGE_MOCK_CHECKPOINT',manifest:this.#manifest,state:this.#state,cursor:this.#cursor,pause_requested:this.#pause,stop_requested:this.#stop,rows:this.#rows,trace:this.#trace}));}
  start(){
    if(this.#promise)return this.#promise;
    if(!['WAITING','PAUSED'].includes(this.#state))return Promise.resolve(this.snapshot());
    this.#pause=false;this.#stop=false;this.#state='RUNNING';
    this.#promise=Promise.resolve().then(()=>this.#loop()).finally(()=>{this.#promise=null;});
    this.#event('SESSION_STARTED');this.#emit();return this.#promise;
  }
  pause(){if(this.#state!=='RUNNING'||this.#stop||this.#pause)return false;this.#pause=true;this.#event('PAUSE_REQUESTED');this.#emit();return true;}
  stop(){
    if(!['WAITING','PAUSED','RUNNING'].includes(this.#state)||this.#stop)return false;
    this.#stop=true;this.#event('STOP_REQUESTED');
    if(this.#state!=='RUNNING'){this.#cancelRemaining();this.#state='STOPPED';this.#event('SESSION_STOPPED');}
    this.#emit();return true;
  }
  #cancelRemaining(){for(const row of this.#rows)for(const target of TARGETS){const result=row.results[target];if(result.status==='QUEUED')row.results[target]={...result,status:'CANCELLED',termination_confirmed:true,reason_code:'STOP_BEFORE_DISPATCH'};}}
  async #loop(){
    while(this.#cursor<this.#rows.length){
      if(this.#stop){this.#cancelRemaining();this.#state='STOPPED';this.#event('SESSION_STOPPED');break;}
      if(this.#pause){this.#state='PAUSED';this.#event('SESSION_PAUSED');break;}
      const row=this.#rows[this.#cursor],item=this.#manifest.cases[this.#cursor];
      for(const target_id of TARGETS){row.results[target_id]={...row.results[target_id],status:'RUNNING',started:true,reason_code:null};this.#event('DISPATCH',{case_index:row.case_index,target_id,invocation_id:row.results[target_id].invocation_id});}
      this.#emit();
      const jobs=TARGETS.map(target_id=>Promise.resolve().then(()=>this.#adapter(deepFreeze({manifest:this.#manifest,case:item,target_id,invocation_id:row.results[target_id].invocation_id}))).then(raw=>{
        row.results[target_id]=normalizeOutcome(raw,row.results[target_id],this.#manifest.task_kind);
        this.#event('TERMINAL',{case_index:row.case_index,target_id,status:row.results[target_id].status});this.#emit();return row.results[target_id];
      }).catch(()=>{row.results[target_id]=uncertainOutcome(row.results[target_id]);this.#event('UNRESOLVED',{case_index:row.case_index,target_id,status:'UNCERTAIN_EXECUTION'});this.#emit();return row.results[target_id];}));
      await Promise.allSettled(jobs);
      row.diff=comparePair(row,this.#manifest);this.#cursor++;
      const reliable=TARGETS.every(t=>TERMINAL.includes(row.results[t].status));
      this.#event('PAIR_BARRIER',{case_index:row.case_index,reliable_terminal:reliable});
      if(!reliable){this.#state='RECONCILIATION_REQUIRED';this.#event('SESSION_RECONCILIATION_REQUIRED');break;}
      if(this.#stop){this.#cancelRemaining();this.#state='STOPPED';this.#event('SESSION_STOPPED');break;}
      if(this.#cursor===this.#rows.length){this.#state=this.#rows.every(r=>TARGETS.every(t=>r.results[t].status==='SUCCEEDED'))?'COMPLETED':'PARTIAL';this.#event('SESSION_FINISHED',{state:this.#state});break;}
      if(this.#pause){this.#state='PAUSED';this.#event('SESSION_PAUSED');break;}
      this.#emit();
    }
    if(this.#cursor>=this.#rows.length&&this.#state==='RUNNING'){this.#state='PARTIAL';this.#event('SESSION_FINISHED',{state:this.#state});}
    this.#emit();return this.snapshot();
  }
  static restore(checkpoint, options={}){
    requireCondition(checkpoint?.kind==='MODELVOYAGE_MOCK_CHECKPOINT'&&checkpoint.schema_version===SCHEMA_VERSION,'CHECKPOINT_SCHEMA_INVALID');
    const old=checkpoint.manifest;
    requireCondition(old?.execution_mode==='MOCK_SIMULATION'&&old.data_origin==='SYNTHETIC_DEMO'&&old.timing_origin==='SIMULATED','MOCK_ONLY');
    const checked=createManifest({profile_id:old.profile_id,cases:old.cases,seed:old.seed,scenario:old.scenario,workspace_id:old.workspace_id,workspace_revision:old.workspace_revision,session_id:old.session_id});
    requireCondition(Array.isArray(old.targets)&&old.targets.length===2&&TARGETS.every((t,i)=>old.targets[i].target_id===t&&safeId(old.targets[i].child_run_id)),'TARGETS_INVALID');
    const manifest=deepFreeze({...copy(checked),created_at:typeof old.created_at==='string'&&/^\d{4}-\d{2}-\d{2}T/.test(old.created_at)?old.created_at:checked.created_at,targets:checked.targets.map((t,i)=>({...copy(t),child_run_id:old.targets[i].child_run_id}))});
    requireCondition(STATES.includes(checkpoint.state)&&int(checkpoint.cursor,0,manifest.cases.length)&&Array.isArray(checkpoint.rows)&&checkpoint.rows.length===manifest.cases.length,'CHECKPOINT_ROWS_INVALID');
    const engine=new PairEngine(manifest,options);let interrupted=false;
    engine.#rows=checkpoint.rows.map((row,i)=>{
      const c=manifest.cases[i];requireCondition(row.case_id===c.case_id&&row.case_index===i+1,'CASE_ORDER_INVALID');
      const resultRow={case_id:c.case_id,case_index:c.case_index,results:{}};
      for(const target_id of TARGETS){
        const raw=row.results?.[target_id],target=manifest.targets.find(t=>t.target_id===target_id);
        requireCondition(raw&&RESULT_STATES.includes(raw.status)&&safeId(raw.invocation_id)&&raw.child_run_id===target.child_run_id&&raw.target_id===target_id,'RESULT_INVALID');
        const base={...queuedResult(target),invocation_id:raw.invocation_id};
        if(['SUCCEEDED','FAILED','TIMED_OUT','BLOCKED'].includes(raw.status))resultRow.results[target_id]=normalizeOutcome(raw,base,manifest.task_kind);
        else if(raw.status==='UNCERTAIN_EXECUTION')resultRow.results[target_id]=uncertainOutcome(base);
        else if(raw.status==='RUNNING'){interrupted=true;resultRow.results[target_id]={...base,status:'CANCELLED',started:true,termination_confirmed:true,reason_code:'MOCK_INTERRUPTED_ON_RELOAD'};}
        else if(raw.status==='CANCELLED')resultRow.results[target_id]={...base,status:'CANCELLED',started:raw.started===true,termination_confirmed:true,reason_code:raw.started?'MOCK_INTERRUPTED_ON_RELOAD':'STOP_BEFORE_DISPATCH'};
        else resultRow.results[target_id]=base;
      }
      resultRow.diff=comparePair(resultRow,manifest);return resultRow;
    });
    // A paired cohort must be a settled prefix, at most one active pair, then queued work.
    let pendingSeen=false;for(const row of engine.#rows){const statuses=TARGETS.map(t=>row.results[t].status);const queued=statuses.every(s=>s==='QUEUED');requireCondition(queued||statuses.every(s=>s!=='QUEUED'),'HALF_DISPATCHED_PAIR_INVALID');if(queued)pendingSeen=true;else requireCondition(!pendingSeen,'NONPREFIX_RESULTS_INVALID');}
    const invocations=engine.#rows.flatMap(r=>TARGETS.map(t=>r.results[t].invocation_id));requireCondition(new Set(invocations).size===invocations.length,'INVOCATION_DUPLICATE');
    engine.#trace=[];
    requireCondition(Array.isArray(checkpoint.trace)&&checkpoint.trace.length<=1000,'TRACE_INVALID');
    const eventKinds=['SESSION_FROZEN','SESSION_STARTED','PAUSE_REQUESTED','STOP_REQUESTED','DISPATCH','TERMINAL','UNRESOLVED','PAIR_BARRIER','SESSION_RECONCILIATION_REQUIRED','SESSION_STOPPED','SESSION_PAUSED','SESSION_FINISHED','MOCK_RESTORED'];
    for(const event of checkpoint.trace){requireCondition(event&&eventKinds.includes(event.kind),'TRACE_INVALID');const clean={};if(int(event.case_index,1,manifest.cases.length))clean.case_index=event.case_index;if(TARGETS.includes(event.target_id))clean.target_id=event.target_id;if(safeId(event.invocation_id))clean.invocation_id=event.invocation_id;if(RESULT_STATES.includes(event.status))clean.status=event.status;if(STATES.includes(event.state))clean.state=event.state;if(typeof event.reliable_terminal==='boolean')clean.reliable_terminal=event.reliable_terminal;engine.#event(event.kind,clean);}
    // Closing a tab ends local mock tasks. Record their confirmed cancellation and
    // close any checkpoint captured after terminal callbacks but before the barrier.
    for(const row of engine.#rows){
      for(const target_id of TARGETS)if(checkpoint.rows[row.case_index-1].results[target_id].status==='RUNNING')engine.#event('TERMINAL',{case_index:row.case_index,target_id,status:'CANCELLED'});
      if(TARGETS.every(t=>row.results[t].started&&TERMINAL.includes(row.results[t].status))&&!engine.#trace.some(e=>e.kind==='PAIR_BARRIER'&&e.case_index===row.case_index))engine.#event('PAIR_BARRIER',{case_index:row.case_index,reliable_terminal:true});
    }
    engine.#cursor=engine.#rows.findIndex(r=>TARGETS.every(t=>r.results[t].status==='QUEUED'));if(engine.#cursor<0)engine.#cursor=engine.#rows.length;
    const unresolved=engine.#rows.some(r=>TARGETS.some(t=>r.results[t].status==='UNCERTAIN_EXECUTION'));
    engine.#state=unresolved?'RECONCILIATION_REQUIRED':checkpoint.state==='RUNNING'||interrupted?'PAUSED':checkpoint.state;
    if(!unresolved&&checkpoint.stop_requested===true){engine.#stop=true;engine.#cancelRemaining();engine.#state='STOPPED';engine.#event('SESSION_STOPPED');}
    if(engine.#cursor===engine.#rows.length&&['PAUSED','WAITING'].includes(engine.#state))engine.#state=engine.#rows.every(r=>TARGETS.every(t=>r.results[t].status==='SUCCEEDED'))?'COMPLETED':'PARTIAL';
    requireCondition(!['COMPLETED','PARTIAL','STOPPED','FAILED'].includes(engine.#state)||!engine.#rows.some(r=>TARGETS.some(t=>r.results[t].status==='QUEUED')),'TERMINAL_WITH_QUEUE_INVALID');
    requireCondition(engine.#state!=='COMPLETED'||engine.#rows.every(r=>TARGETS.every(t=>r.results[t].status==='SUCCEEDED')),'COMPLETED_WITH_FAILURE_INVALID');
    engine.#event('MOCK_RESTORED');return engine;
  }
}

export function quantile(values,p){if(!values.length)return null;const a=[...values].sort((x,y)=>x-y),index=Math.max(0,Math.min(a.length-1,Math.ceil(a.length*p)-1));return a[index];}
export function summarize(snapshot){
  const pairs=snapshot.rows.filter(r=>TARGETS.every(t=>r.results[t].status==='SUCCEEDED')).map(row=>({...row,diff:comparePair(row,snapshot.manifest)}));
  return {case_count:snapshot.rows.length,paired_success_count:pairs.length,pair_barriers:snapshot.trace.filter(e=>e.kind==='PAIR_BARRIER'&&e.reliable_terminal===true).length,quality_status:'NOT_EVALUATED',labels_status:'ABSENT',targets:Object.fromEntries(TARGETS.map(target=>{
    const results=snapshot.rows.map(r=>r.results[target]),good=results.filter(r=>r.status==='SUCCEEDED'),paired=pairs.map(r=>r.results[target].simulated_latency_ms);
    return [target,{attempted:results.filter(r=>r.started).length,succeeded:good.length,failed:results.filter(r=>r.status==='FAILED').length,blocked:results.filter(r=>r.status==='BLOCKED').length,timed_out:results.filter(r=>r.status==='TIMED_OUT').length,uncertain:results.filter(r=>r.status==='UNCERTAIN_EXECUTION').length,cancelled:results.filter(r=>r.status==='CANCELLED').length,not_started:results.filter(r=>!r.started).length,success_latency_n:good.length,simulated_success_p50_ms:quantile(good.map(r=>r.simulated_latency_ms),0.5),simulated_success_p95_ms:quantile(good.map(r=>r.simulated_latency_ms),0.95),paired_latency_n:paired.length,simulated_paired_p50_ms:quantile(paired,0.5),simulated_paired_p95_ms:quantile(paired,0.95)}];
  })),prediction:snapshot.manifest.task_kind==='VISION_CLASSIFICATION'?{kind:'CLASSIFICATION',eligible_pairs:pairs.length,grade_agree_count:pairs.filter(r=>!r.diff.prediction_diff.grade_changed).length,grade_change_count:pairs.filter(r=>r.diff.prediction_diff.grade_changed).length,score_tolerance:snapshot.manifest.policy.score_tolerance,score_within_tolerance_count:pairs.filter(r=>r.diff.prediction_diff.within_score_tolerance).length}:{kind:'DETECTION',eligible_pairs:pairs.length,matched_boxes:pairs.reduce((s,r)=>s+r.diff.prediction_diff.matched_count,0),dr_train_only_boxes:pairs.reduce((s,r)=>s+r.diff.prediction_diff.dr_train_only,0),qml_only_boxes:pairs.reduce((s,r)=>s+r.diff.prediction_diff.qml_only,0),matcher:snapshot.manifest.policy.box_matcher}};
}
export function configurationDiff(manifest){return ['simulator','model_id','precision','preprocessing','weights','observed_hardware'].map(field=>{const a=manifest.targets[0].configuration[field],b=manifest.targets[1].configuration[field];return{field,dr_train:a,qml:b,status:a===null||b===null?'UNKNOWN':a===b?'SAME':'AUTHORED_DIFFERENCE'};});}
export function freezeReport(snapshot){
  requireCondition(snapshot.kind==='MODELVOYAGE_MOCK_CHECKPOINT'&&snapshot.manifest.execution_mode==='MOCK_SIMULATION','MOCK_ONLY');
  requireCondition(!['WAITING','RUNNING'].includes(snapshot.state)&&snapshot.rows.some(r=>TARGETS.some(t=>r.results[t].started)),'REPORT_NOT_READY');
  const m=snapshot.manifest;
  // Allowlist projection deliberately omits input names, bytes, dimensions, digests and linkage maps.
  const rows=snapshot.rows.map(row=>({case_id:`case-${String(row.case_index).padStart(3,'0')}`,case_index:row.case_index,results:Object.fromEntries(TARGETS.map(target=>{const r=row.results[target];return[target,{status:r.status,termination_confirmed:r.termination_confirmed,started:r.started,simulated_latency_ms:r.simulated_latency_ms,simulated_duration_ms:r.simulated_duration_ms,simulated_provider_ms:r.simulated_provider_ms,prediction:copy(r.prediction),reason_code:r.reason_code}];})),diff:copy(row.diff)}));
  const trace=snapshot.trace.map(event=>{const{invocation_id,...safe}=event;return copy(safe);});
  return deepFreeze({schema_version:SCHEMA_VERSION,kind:'MODELVOYAGE_FROZEN_MOCK_REPORT',report_id:uid('report'),revision:1,frozen_at:new Date().toISOString(),execution_mode:'MOCK_SIMULATION',data_origin:'SYNTHETIC_DEMO',timing_origin:'SIMULATED',profile_id:m.profile_id,model_id:m.model_id,modality:m.modality,task_kind:m.task_kind,session_state:snapshot.state,cohort:{case_count:rows.length,input_origins:[...new Set(m.cases.map(c=>c.input_origin))]},simulation:{algorithm:'paired-synthetic-v1',scenario:m.scenario},policy:copy(m.policy),summary:summarize(snapshot),configuration_diff:configurationDiff(m),rows,trace,redaction:{policy:'mock-opaque-report-v1',omitted:['original_names','image_bytes','content_fingerprints','source_case_ids','workspace_ids','session_ids','invocation_ids','seed','dimensions','private_endpoints']},limitations:['SIMULATED outputs and timings; no model inference or host contact.','The simulator does not inspect image content. Profiles only select synthetic output shape.','No labels: prediction agreement is not accuracy or clinical validation.','Real client RTT, network, GPU, memory and provider timing were not observed.','Detection uses illustrative MOCK_A/B/C classes, not native PRISM classes.','Reports and stored metadata are local files/browser state, not authenticated production records.']});
}
export function reportCSV(report){
  const headers=['case_id','dr_train_status','qml_status','dr_train_simulated_ms','qml_simulated_ms','simulated_delta_qml_minus_dr_train_ms','dr_train_grade','qml_grade','grade_changed','matched_boxes','dr_train_only_boxes','qml_only_boxes','diff_status','execution_mode','data_origin','timing_origin'];
  const cell=value=>{if(value===null||value===undefined)return '';const s=String(value);return '"'+s.replaceAll('"','""')+'"';};
  return [headers,...report.rows.map(row=>{const a=row.results['dr-train'],b=row.results.qml,d=row.diff.prediction_diff;return[row.case_id,a.status,b.status,a.simulated_latency_ms,b.simulated_latency_ms,row.diff.simulated_latency_delta_ms,d?.dr_train_grade,d?.qml_grade,d?.grade_changed,d?.matched_count,d?.dr_train_only,d?.qml_only,row.diff.status,report.execution_mode,report.data_origin,report.timing_origin];})].map(r=>r.map(cell).join(',')).join('\r\n')+'\r\n';
}
export function aggregateProjection(report){
  requireCondition(report.kind==='MODELVOYAGE_FROZEN_MOCK_REPORT'&&report.execution_mode==='MOCK_SIMULATION','MOCK_REPORT_REQUIRED');
  return deepFreeze({schema_version:SCHEMA_VERSION,kind:'MODELVOYAGE_SHARED_AGGREGATES',revision:report.revision,execution_mode:'MOCK_SIMULATION',data_origin:'SYNTHETIC_DEMO',timing_origin:'SIMULATED',profile_id:report.profile_id,model_id:report.model_id,modality:report.modality,task_kind:report.task_kind,session_state:report.session_state,cohort:{case_count:report.cohort.case_count},summary:copy(report.summary),configuration_diff:copy(report.configuration_diff),limitations:[...report.limitations],redaction:{policy:'mock-aggregate-only-v1',omitted:['per_image_rows','trace','report_id','original_names','image_bytes','content_fingerprints','source_case_ids','workspace_ids','session_ids','invocation_ids','seed','dimensions','private_endpoints']}});
}
export function embeddedJSON(value){return JSON.stringify(value).replaceAll('<','\\u003c').replaceAll('>','\\u003e').replaceAll('&','\\u0026').replaceAll('\u2028','\\u2028').replaceAll('\u2029','\\u2029');}
