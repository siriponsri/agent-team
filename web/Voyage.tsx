import Fleet from "./Fleet.tsx";
import ResourceChart from "./ResourceChart.tsx";
import Topology from "./Topology.tsx";
import { useEffect, useRef, useState } from "react";
import {
  Activity,
  TriangleAlert,
  ArrowUpRight,
  ChevronDown,
  Download,
  Plus,
  RefreshCw,
  Settings2,
  Server,
  Boxes,
  Copy,
} from "lucide-react";
import {
  useAction,
  useRemote,
  Load,
  Problem,
  refresh,
  path,
  type Row,
} from "./api.tsx";
import "./voyage.css";

type Device = {
  name: string;
  uuid: string;
  util?: number;
  vram?: number;
  vramTotal?: number;
  temp?: number;
  watts?: number;
};
type Model = {
  name: string;
  runtime: string;
  status: string;
  allocations?: Record<string, number>;
  latency?: number;
  tokensPerSec?: number;
  queue?: number;
  requests?: number;
  errors?: number;
  context?: number;
};
type Sample = {
  at: string;
  cpu?: number;
  ram?: number;
  ramTotal?: number;
  disk?: number;
  diskTotal?: number;
  netIn?: number;
  netOut?: number;
  uptime?: number;
  gpus: Device[];
  models: Model[];
  issues: string[];
};
type Entry = { id: string; name: string; enabled: boolean };
export type Host = Entry & {
  environment?: string;
  lastSeen: string | null;
  online: boolean;
  sample: Sample | null;
  history: Sample[];
};
type Alias = Entry & { serverId: string; match: string };
type Editor = {
  kind: "server" | "model";
  item?: Entry;
  serverId?: string;
  match?: string;
};
const fmt = (v?: number, unit = "", scale = 1) =>
  v == null
    ? "—"
    : (v / scale).toLocaleString("en", { maximumFractionDigits: 1 }) + unit;
const ratio = (used?: number, total?: number) =>
  used != null && total ? (100 * used) / total : undefined;
const gib = (used?: number, total?: number) =>
  fmt(used, "", 1024) + " / " + fmt(total, " GiB", 1024);
function Meter({
  label,
  value,
  detail,
}: {
  label: string;
  value?: number;
  detail?: string;
}) {
  return (
    <div>
      <div className="spread">
        <small>{label}</small>
        <b>{fmt(value, "%")}</b>
      </div>
      {value != null && (
        <meter
          min={0}
          max={100}
          high={90}
          optimum={30}
          value={value}
          aria-label={label}
        />
      )}
      {detail && <small>{detail}</small>}
    </div>
  );
}

export default function Voyage({ en, admin, projection = false, overview }: { overview?: (v:{online:number;total:number;models:number;at:number}|null)=>React.ReactNode; en: boolean; admin: boolean; projection?: boolean }) {
  const t = (th: string, english: string) => (en ? english : th);
  const recent = useRemote(projection ? "" : "/jobs?limit=5", 10000);
  const source = useRemote("/voyage", 10000),
    action = useAction();
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    if (!projection) return;
    const tick = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(tick);
  }, [projection]);
  const [environment, setEnvironment] = useState("");
  const allServers: Host[] = (source.data?.servers ?? []).map((h: Host) => {
    if (!projection) return h;
    const age = now - Date.parse(h.lastSeen ?? "");
    return age >= -5000 && age <= 25000 ? h : {...h, online:false, sample:null, history:[]};
  }),
    aliases: Alias[] = source.data?.models ?? [];
  const unavailable: {id:string; name:string; environment:string; reason:string}[] = source.data?.unavailable ?? [];
  const environments = Array.from(new Set([...allServers.map(h => h.environment), ...unavailable.map(h => h.environment)].filter(Boolean))) as string[];
  const servers = allServers.filter(h => !environment || h.environment === environment);
  const unavailableVisible = unavailable.filter(h => !environment || h.environment === environment);
  const [filter, setFilter] = useState(""),
    [find, setFind] = useState(""),
    [editor, setEditor] = useState<Editor>(),
    [hostId, setHostId] = useState(""),
    [note, setNote] = useState("");
  const defaults: Record<string, string> = {
    ollama: "11434",
    "llama.cpp": "8080",
    openai: "8000",
    vllm: "8001",
  };
  const [ports, setPorts] = useState<Record<string, string>>({});
  const probes = Object.entries(ports);
  const valid =
    probes.every(
      ([, v]) => /^[1-9][0-9]{0,4}$/.test(v) && Number(v) <= 65535,
    ) && new Set(Object.values(ports)).size === probes.length;
  const dialog = useRef<HTMLDialogElement>(null);
  const date = (v: string) =>
    new Date(v).toLocaleString(en ? "en-GB" : "th-TH");
  function open(e: Editor) {
    action.clear();
    setPorts({ ollama: "11434" });
    setNote("");
    setHostId(e.serverId || filter || servers[0]?.id || "");
    setEditor(e);
  }
  useEffect(() => {
    if (editor) dialog.current?.showModal();
  }, [editor]);
  function close() {
    dialog.current?.close();
    setEditor(undefined);
    action.clear();
  }
  function save(body: Row) {
    if (!editor) return;
    void action.act(
      "/voyage/" +
        editor.kind +
        (editor.item ? "/" + path(editor.item.id) : ""),
      body,
      "POST",
      (result) => {
        if (!result.token) close();
      },
    );
  }
  const online = (h: Host) => h.enabled && h.online;
  const rows = servers.flatMap((h) => {
    const registrations = aliases.filter((a) => a.serverId === h.id);
    const detected = h.sample?.models ?? [];
    return [
      ...registrations.map((a) => ({
        h,
        a,
        m: detected.find((m) => m.name === a.match),
      })),
      ...detected
        .filter((m) => !registrations.some((a) => a.match === m.name))
        .map((m) => ({ h, a: undefined, m })),
    ];
  });
  const visible = rows.filter(
    ({ h, a, m }) =>
      (!filter || filter === h.id) &&
      [h.name, a?.name, a?.match, m?.name, m?.runtime].some((s) =>
        s?.toLowerCase().includes(find.trim().toLowerCase()),
      ),
  );
  const labels: Record<string, string> = {
    resident: t("อยู่ในหน่วยความจำ", "Resident"),
    loaded: t("โหลดแล้ว", "Loaded"),
    available: t("มีในเครื่อง", "Available"),
    offline: t("ออฟไลน์", "Offline"),
    error: t("ผิดพลาด", "Error"),
    unknown: t("ยังไม่พบ", "Not detected"),
    paused: t("พักติดตาม", "Paused"),
    stale: t("ข้อมูลเก่า", "Stale"),
    pending: t("รอเชื่อมต่อ", "Awaiting connection"),
    online: t("ออนไลน์", "Online"),
  };
  const messages: Record<string, string> = {
    "disk-high": t("ใช้ดิสก์แล้วอย่างน้อย 90%", "Disk usage at least 90%"),
    "ram-high": t("ใช้ RAM แล้วอย่างน้อย 90%", "RAM usage at least 90%"),
    "vram-high": t(
      "มี GPU ที่ใช้หน่วยความจำอย่างน้อย 90%",
      "GPU memory usage at least 90%",
    ),
    "gpu-hot": t("อุณหภูมิ GPU อย่างน้อย 85°C", "GPU at or above 85°C"),
    "GPU telemetry unavailable": t(
      "ไม่มีข้อมูล GPU จากเครื่องนี้",
      "GPU telemetry unavailable",
    ),
  };
  function download() {
    const url = URL.createObjectURL(
      new Blob(
        [
          JSON.stringify(
            { exportedAt: new Date(), servers, models: aliases },
            null,
            2,
          ),
        ],
        { type: "application/json" },
      ),
    );
    const a = document.createElement("a");
    a.href = url;
    a.download = "ModelVoyage-" + Date.now() + ".json";
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }
  const badge = (status: string) => (
    <span
      className={
        "badge " +
        (["online", "loaded"].includes(status)
          ? "ok"
          : ["offline", "error"].includes(status)
            ? "bad"
            : "")
      }
    >
      <i className="dot" />
      {labels[status] || status}
    </span>
  );
  const selected = servers.find((h) => h.id === hostId);
  const item = editor?.item,
    isServer = editor?.kind === "server";
  const addServer = t("เพิ่มเซิร์ฟเวอร์", "Add server"),
    addModel = t("เพิ่มโมเดล", "Add model");
  const attention = servers.filter(
    (h) =>
      h.enabled &&
      (!h.online ||
        h.sample?.issues?.length ||
        h.sample?.models.some(
          (m) => m.status === "error" || m.status === "offline",
        )),
  );
  const details = useRef<HTMLDetailsElement>(null);
  function inspect() {
    if (details.current) {
      details.current.open = true;
      details.current.scrollIntoView({ block: "start" });
    }
  }
  return (
    <section className="stack voyage" aria-label="AI Operations">
      {overview?.(source.data && servers.some(h=>h.sample && online(h)) ? {
      online: servers.filter(online).length, total: servers.length + unavailableVisible.length, models: rows.length,
      at: Math.max(...servers.filter(h=>h.sample && online(h)).map(h=>Date.parse(h.lastSeen || "")))
    } : null)}
      {projection ? <p>AI Operations ดูสถานะเท่านั้น ข้อมูลการใช้หน่วยความจำไม่ได้ยืนยันว่ามีคำขออยู่</p> : <>
      <a href="#receipts">{t("ค้นหาผลทดสอบ", "Find test results")}</a>
      <Fleet en={en}/></>}
      <div className="spread">
        <div>
          {!overview && <h1>AI Operations</h1>}
          {source.data && !overview && (
            <small>
              {t("ออนไลน์", "Online")} {servers.filter(online).length} /{" "}
              {servers.length}{" "}
              {t("เครื่อง", servers.length === 1 ? "server" : "servers")}　·　
              {rows.length} {t("โมเดล", rows.length === 1 ? "model" : "models")}
              　·　
              {t("ตรวจทุก 10 วินาที", "Checks every 10 seconds")}
            </small>
          )}
        </div>
        <div className="row mv-top-actions">
          {admin && (
            <button
              disabled={!servers.length}
              onClick={() => open({ kind: "model" })}
            >
              <Plus size={16} />
              {addModel}
            </button>
          )}
          <button onClick={refresh} aria-label={t("โหลดใหม่", "Refresh")}>
            <RefreshCw size={16} />
          </button>
          {admin && (
            <button
              className="primary"
              onClick={() => open({ kind: "server" })}
            >
              <Plus size={16} />
              {addServer}
            </button>
          )}
        </div>
      </div>
      {source.data && environments.length > 0 && <label className="mv-environment">Environment<select value={environment} onChange={e => {setEnvironment(e.target.value); setFilter("")}}><option value="">{t("ทุกสภาพแวดล้อม", "All environments")}</option>{environments.map(e => <option key={e} value={e}>{e}</option>)}</select></label>}
      <Load source={source} />
      {source.data && (
        <>
          {!!unavailableVisible.length && <section className="mv-unavailable"><h2>Unavailable servers</h2><p>{t("ไม่มีข้อมูลล่าสุดที่ใช้แสดงค่าของเครื่องเหล่านี้", "No current reading is available for these servers.")}</p>{unavailableVisible.map(h => <div className="mv-unavailable-row" key={h.id}><strong>{h.name}</strong><span>{h.environment}</span><span>{({NO_DATA:t("ยังไม่มีข้อมูล", "No data"), STALE:t("ข้อมูลเก่า", "Stale"), INVALID:t("ข้อมูลไม่ถูกต้อง", "Invalid data"), DISABLED:t("พักติดตาม", "Monitoring disabled")} as Record<string,string>)[h.reason] || h.reason}</span></div>)}</section>}
          {!!attention.length && (
            <div className="mv-notice">
              <TriangleAlert size={19} />
              <div>
                <b>{attention[0]!.name}</b>{" "}
                {attention[0]!.online
                  ? t("มีข้อมูลที่ควรตรวจสอบ", "needs review")
                  : attention[0]!.lastSeen
                    ? t(
                        "ไม่ได้รับข้อมูลใหม่เกิน 1 นาที",
                        "has not reported for over a minute",
                      )
                    : t("รอการจับคู่", "is waiting for its first reading")}
                {attention.length > 1 ? " + " + (attention.length - 1) : ""}
              </div>
              <button onClick={inspect}>
                {t("ตรวจสอบ", "Review")} <ArrowUpRight size={16} />
              </button>
            </div>
          )}
          {!!servers.length && <section className="ops-host-table" aria-labelledby="host-overview-title">
            <div className="ops-section-head"><div><h2 id="host-overview-title">Host overview</h2><p>{t("ค่าล่าสุดแยกตามเครื่อง เวลาแสดงตามข้อมูลที่ได้รับ", "Latest readings by host, with their reported time.")}</p></div></div>
            <table><thead><tr><th scope="col">Host</th><th scope="col">Status</th><th scope="col">CPU</th><th scope="col">RAM</th><th scope="col">GPU</th><th scope="col">Last reported</th></tr></thead>
              <tbody>{servers.map(h => { const sample = h.enabled && h.online ? h.sample : null; const gpuValues=(sample?.gpus ?? []).flatMap(g => g.util == null ? [] : [g.util]); const avg=gpuValues.length ? gpuValues.reduce((a,b)=>a+b,0)/gpuValues.length : undefined; return <tr key={h.id}><th scope="row" data-label="Host">{h.name}<small>{h.environment || t("ไม่ระบุ environment", "Environment unspecified")}</small></th><td data-label="Status">{badge(!h.enabled ? "paused" : h.online ? "online" : h.lastSeen ? "stale" : "pending")}</td><td data-label="CPU">{fmt(sample?.cpu,"%")}</td><td data-label="RAM">{fmt(ratio(sample?.ram,sample?.ramTotal),"%")}</td><td data-label="GPU">{fmt(avg,"%")}</td><td data-label="Last reported">{h.lastSeen ? date(h.lastSeen) : t("ยังไม่มีข้อมูล", "No reading")}</td></tr>})}</tbody></table>
            <p className="ops-table-note">{t("GPU คือค่าเฉลี่ยเฉพาะอุปกรณ์ที่รายงานค่า เครื่องหมายขีดหมายถึงไม่มีค่าที่วัดได้", "GPU is the average of devices reporting utilization. A dash means no measurement.")}</p>
          </section>}
          {!!servers.length && <ResourceChart servers={servers} en={en} zeroBased={projection} />}
          {!projection && servers.length > 0 && <Topology en={en} />}
          <details className="mv-detail" ref={details} open={!servers.length}>
            <summary>
              <Server size={18} />
              Server details ({servers.length})
              <ChevronDown size={17} />
            </summary>
            <div className="spread">
              <h2>
                <Server size={19} /> Servers
              </h2>
              <small>
                {t(
                  "รีเฟรชทุก 10 วินาที · — ไม่มีค่าที่วัดได้",
                  "Refreshes every 10 seconds · — no measurement",
                )}
              </small>
            </div>
            {!servers.length && !unavailableVisible.length && (
              <div className="card stack tight">
                <h3>No servers connected</h3>
                <p>
                  {admin
                    ? t(
                        "เพิ่มเซิร์ฟเวอร์แล้วส่งรหัสให้ผู้ดูแลเครื่อง เมื่อตัวตรวจวัดเชื่อมต่อ โมเดลที่ตรวจพบจะแสดงที่นี่โดยอัตโนมัติ",
                        "Add a server and share the key securely with its operator. Discovered models appear automatically once the observer connects.",
                      )
                    : t(
                        "ขอให้ผู้ดูแลเพิ่มเซิร์ฟเวอร์เพื่อเริ่มติดตาม",
                        "Ask an administrator to connect a server.",
                      )}
                </p>
              </div>
            )}
            <div className="mv-hosts">
              {servers.map((h) => {
                const s = h.sample;
                const history = [...(h.history ?? [])]
                  .sort((a, b) => a.at.localeCompare(b.at))
                  .slice(-60);
                return (
                  <article key={h.id} className="card stack">
                    <div className="spread">
                      <h3>{h.name}</h3>
                      <div className="row">
                        {badge(
                          !h.enabled
                            ? "paused"
                            : h.online
                              ? "online"
                              : h.lastSeen
                                ? "stale"
                                : "pending",
                        )}
                        {admin && (
                          <button
                            aria-label={t("จัดการ ", "Manage ") + h.name}
                            onClick={() => open({ kind: "server", item: h })}
                          >
                            <Settings2 size={17} />
                          </button>
                        )}
                      </div>
                    </div>
                    {h.environment && <small>Environment: {h.environment}</small>}
                    {h.lastSeen && (
                      <small>
                        {online(h)
                          ? t("อัปเดตเมื่อ ", "Updated ")
                          : t("ข้อมูลเดิม ณ ", "Historical sample from ")}
                        {date(h.lastSeen)}
                      </small>
                    )}
                    {s && (
                      <>
                        {s.issues?.map((issue, i) => (
                          <p className="notice bad" key={i}>
                            {messages[issue] || issue}
                          </p>
                        ))}
                        <div className="mv-readings">
                          <Meter label="CPU" value={s.cpu} />
                          <Meter
                            label="RAM"
                            value={ratio(s.ram, s.ramTotal)}
                            detail={gib(s.ram, s.ramTotal)}
                          />
                          <Meter
                            label={t("ดิสก์", "Disk")}
                            value={ratio(s.disk, s.diskTotal)}
                            detail={gib(s.disk, s.diskTotal)}
                          />
                        </div>
                        {history.length > 1 &&
                          history.some((v) => v.cpu != null) && (
                            <div>
                              <small>
                                <Activity size={15} /> CPU ·{" "}
                                {date(history[0].at)} –{" "}
                                {date(history.at(-1)!.at)}
                              </small>
                              <svg
                                viewBox="0 0 300 50"
                                className="mv-history"
                                role="img"
                                aria-label={t("ประวัติการใช้ CPU", "CPU history")}
                                preserveAspectRatio="none"
                              >
                                {history.map(
                                  (v, i) =>
                                    v.cpu != null && (
                                      <rect
                                        key={i}
                                        x={(i * 300) / history.length}
                                        y={49 - v.cpu * 0.48}
                                        width={290 / history.length}
                                        height={1 + v.cpu * 0.48}
                                      >
                                        <title>
                                          {date(v.at)} · {fmt(v.cpu, "%")}
                                        </title>
                                      </rect>
                                    ),
                                )}
                              </svg>
                            </div>
                          )}
                        {(s.gpus ?? []).map((g, i) => (
                          <div key={g.uuid || i} className="mv-device">
                            <div className="spread">
                              <b title={g.uuid}>
                                GPU {projection ? i : i + 1} · {g.name}
                              </b>
                              <small>
                                {fmt(g.temp, " °C")} · {fmt(g.watts, " W")}
                              </small>
                            </div>
                            <div className="mv-readings">
                              <Meter
                                label={t("การใช้งาน", "Utilization")}
                                value={g.util}
                              />
                              <Meter
                                label="VRAM"
                                value={ratio(g.vram, g.vramTotal)}
                                detail={gib(g.vram, g.vramTotal)}
                              />
                            </div>
                          </div>
                        ))}
                        <small>
                          {t("เวลาเปิดเครื่อง", "Uptime")}{" "}
                          {fmt(s.uptime, t(" ชม.", " h"), 3600)} · ↓{" "}
                          {fmt(s.netIn, " KiB/s", 1024)} · ↑{" "}
                          {fmt(s.netOut, " KiB/s", 1024)}
                        </small>
                      </>
                    )}
                  </article>
                );
              })}
            </div>
          </details>
          {!projection && !servers.length && <Topology en={en} />}
          <section className="card stack mv-table">
            <div className="spread">
              <h2>
                <Boxes size={19} /> {projection ? "GPU processes" : "Models"} (
                {visible.length})
              </h2>
              <div className="row">
                {!projection && <a href="/compare/" target="_blank" rel="noopener">
                  {t("เปรียบเทียบภาพจำลอง", "Simulated image comparison")}{" "}
                  <ArrowUpRight size={14} />
                </a>}
                {servers.length > 0 && (
                  <button onClick={download}>
                    <Download size={15} />
                    {t("ส่งออกข้อมูล", "Export readings")}
                  </button>
                )}
              </div>
            </div>
            <div className="mv-filter">
              <select
                aria-label={t("กรองเซิร์ฟเวอร์", "Filter servers")}
                value={filter}
                onChange={(e) => setFilter(e.target.value)}
              >
                <option value="">{t("ทุกเซิร์ฟเวอร์", "All servers")}</option>
                {servers.map((h) => (
                  <option key={h.id} value={h.id}>
                    {h.name}
                  </option>
                ))}
              </select>
              <input
                type="search"
                aria-label={t("ค้นหาโมเดล", "Search models")}
                placeholder={t(
                  "ค้นหาโมเดลหรือระบบที่ใช้รัน",
                  "Search by model or runtime",
                )}
                value={find}
                onChange={(e) => setFind(e.target.value)}
              />
            </div>
            <p className="minor">
              {t(
                "เวลาตรวจรายการวัดจากการขอรายชื่อโมเดล เครื่องหมาย — หมายถึงไม่มีค่าที่วัดได้",
                "Inventory latency measures listing models. A dash means no reading.",
              )}
            </p>
            {!visible.length && (
              <p className="minor">
                {t("ไม่มีโมเดลที่ตรงกับรายการนี้", "No matching models.")}
              </p>
            )}
            {!!visible.length && (
              <div className="mv-cols minor">
                <span>{t("ชื่อโมเดล", "Model")}</span>
                <span>{t("สถานะ", "Status")}</span>
                <span>{t("เซิร์ฟเวอร์", "Server")}</span>
                <span>{t("คิวงาน", "Queue")}</span>
                <span>{t("รายละเอียด", "Details")}</span>
              </div>
            )}
            {visible.map(({ a, h, m }, i) => {
              const state =
                !h.enabled || a?.enabled === false
                  ? "paused"
                  : !h.online
                    ? h.lastSeen
                      ? "stale"
                      : "pending"
                    : m?.status || "unknown";
              const live = online(h) && a?.enabled !== false ? m : undefined;
              return (
                <details key={a?.id || h.id + m?.name} className="mv-model">
                  <summary className="mv-cols">
                    <div className="row">
                      <Boxes size={18} />
                      <strong>{a?.name || m?.name}</strong>
                    </div>
                    {badge(state)}
                    <span>{h.name}</span>
                    <span>{fmt(live?.queue)}</span>
                    <ChevronDown size={18} />
                  </summary>
                  <div className="spread">
                    <small>
                      {Object.entries(live?.allocations ?? {}).map(([id, mb]) => <span key={id} style={{display:"block",overflowWrap:"anywhere"}}>{id} / {mb} MiB</span>)}
                      {m?.runtime || "—"} ·{" "}
                      {a?.match || t("พบอัตโนมัติ", "Auto-discovered")}
                    </small>
                    <div className="row">
                      {admin && (
                        <button
                          onClick={() =>
                            open({
                              kind: "model",
                              item: a,
                              serverId: h.id,
                              match: a?.match || m?.name,
                            })
                          }
                        >
                          {a ? t("จัดการ", "Manage") : t("ตั้งชื่อ", "Add alias")}
                        </button>
                      )}
                    </div>
                  </div>
                  <div className="mv-readings">
                    {[
                      [
                        t("เวลาตรวจรายการ", "Inventory latency"),
                        fmt(live?.latency, " ms"),
                      ],
                      [
                        t("ความเร็ว", "Throughput"),
                        fmt(live?.tokensPerSec, " tok/s"),
                      ],
                      [t("รอคิว", "Queued"), fmt(live?.queue)],
                      [t("คำขอ", "Requests"), fmt(live?.requests)],
                      [t("ข้อผิดพลาด", "Errors"), fmt(live?.errors)],
                      [t("บริบท", "Context"), fmt(live?.context)],
                    ].map(([k, v]) => (
                      <div key={k}>
                        <small>{k}</small>
                        <div>{v}</div>
                      </div>
                    ))}
                  </div>
                </details>
              );
            })}
          </section>
        </>
      )}
      {!projection && <section className="card stack">
        <div className="spread">
          <h2>Recent team jobs</h2>
          <a href="#home">{t("ดูงานทั้งหมด", "All jobs")}</a>
        </div>
        <Load source={recent} />
        {recent.data && !recent.items.length && (
          <a href="#new">{t("สร้างงาน", "Create job")}</a>
        )}
        {recent.items.map((j) => (
          <a className="spread" href={"#jobs/" + path(j.job_id)} key={j.job_id}>
            <strong>{String(j.goal || j.job_id).slice(0, 96)}</strong>
            <span className="badge">{j.state}</span>
          </a>
        ))}
      </section>}
      {admin && editor && (
        <dialog
          className="mv-dialog"
          ref={dialog}
          aria-labelledby="mv-title"
          onCancel={(e) => {
            e.preventDefault();
            if (!action.busy && !action.receipt?.token) close();
          }}
        >
          {action.receipt?.token ? (
            <div className="stack">
              <h2 id="mv-title">Connect server</h2>
              <p>
                {t(
                  "ส่งรหัสนี้ให้ผู้ดูแลเครื่องผ่านช่องทางปลอดภัย รหัสจะแสดงครั้งนี้เท่านั้น หากหายให้สร้างใหม่",
                  "Share this key securely with the operator. It is shown once. Rotate the key if lost.",
                )}
              </p>
              <pre data-testid="pair-token">{action.receipt.token}</pre>
              <button
                onClick={async () => {
                  try {
                    await navigator.clipboard.writeText(action.receipt!.token);
                    setNote(t("คัดลอกแล้ว", "Copied"));
                  } catch {
                    setNote(t("กรุณาคัดลอกด้วยตนเอง", "Select and copy manually"));
                  }
                }}
              >
                <Copy size={16} />
                {note || t("คัดลอกรหัส", "Copy key")}
              </button>
              <p>
                {t(
                  "ให้ผู้ดูแลรันคำสั่งนี้บนเซิร์ฟเวอร์แล้วใส่รหัสเมื่อระบบถาม",
                  "Ask the operator to run this on the server and enter the key when prompted.",
                )}
              </p>
              <a href="/voyage.py" download>
                {t("ดาวน์โหลดตัวตรวจวัดสำหรับเซิร์ฟเวอร์", "Download server observer")}{" "}
                · voyage.py
              </a>
              <details>
                <summary>
                  {t(
                    "เลือกบริการและพอร์ตในเครื่อง",
                    "Choose local services and ports",
                  )}
                </summary>
                {Object.entries(defaults).map(([kind, port]) => (
                  <div className="mv-probe" key={kind}>
                    <label className="check">
                      <input
                        type="checkbox"
                        checked={kind in ports}
                        onChange={(e) => {
                          const next = { ...ports };
                          if (e.target.checked) next[kind] = port;
                          else delete next[kind];
                          setPorts(next);
                        }}
                      />
                      {kind}
                    </label>
                    {kind in ports && (
                      <input
                        type="number"
                        min="1"
                        max="65535"
                        aria-label={kind + " port"}
                        value={ports[kind]}
                        onChange={(e) =>
                          setPorts({ ...ports, [kind]: e.target.value })
                        }
                      />
                    )}
                  </div>
                ))}
              </details>
              {!probes.length && (
                <small>
                  {t(
                    "ค่าเริ่มต้นจะตรวจ Ollama ที่พอร์ต 11434",
                    "The default checks Ollama on port 11434.",
                  )}
                </small>
              )}
              {valid ? (
                <pre>
                  python3 voyage.py --url {location.origin} --pair
                  {probes.map(([k, v]) => " --probe " + k + "=" + v).join("")}
                </pre>
              ) : (
                <p role="alert">
                  {t(
                    "เลือกพอร์ตไม่ซ้ำกันระหว่าง 1–65535",
                    "Choose unique ports from 1 to 65535.",
                  )}
                </p>
              )}
              <button className="primary" onClick={close}>
                {t("เสร็จสิ้น", "Done")}
              </button>
            </div>
          ) : (
            <form
              className="stack"
              onSubmit={(e) => {
                e.preventDefault();
                const body = Object.fromEntries(new FormData(e.currentTarget));
                const values: Row = Object.fromEntries(
                  Object.entries(body).map(([k, v]) => [k, String(v).trim()]),
                );
                if (isServer) {
                  const next = values.environment;
                  const previous = (item as Host | undefined)?.environment || "";
                  if (next === previous) delete values.environment;
                  else if (!next) values.environment = item ? null : undefined;
                }
                save(values);
              }}
            >
              <h2 id="mv-title">
                {item
                  ? "Manage " + item.name
                  : isServer
                    ? addServer
                    : addModel}
              </h2>
              {!isServer && (
                <>
                  <p>
                    {t(
                      "ตั้งชื่อเพื่อเฝ้าดูโมเดลที่เครื่องรายงาน การเพิ่มชื่อนี้จะไม่ดาวน์โหลดหรือเริ่มรันโมเดล",
                      "Track a reported model under a friendly name. Adding it does not download or start it.",
                    )}
                  </p>
                  {!item && (
                    <>
                      <label>
                        {t("เซิร์ฟเวอร์", "Server")}
                        <select
                          name="serverId"
                          required
                          value={hostId}
                          onChange={(e) => setHostId(e.target.value)}
                        >
                          {servers.map((h) => (
                            <option key={h.id} value={h.id}>
                              {h.name}
                            </option>
                          ))}
                        </select>
                      </label>
                      <label>
                        {t(
                          "เลือกหรือกรอกชื่อโมเดลตรงตามเครื่อง",
                          "Choose or type exact model ID",
                        )}
                        <input
                          key={hostId}
                          name="match"
                          required
                          list="voyage-models"
                          defaultValue={
                            hostId === editor.serverId ? editor.match : ""
                          }
                        />
                        <datalist id="voyage-models">
                          {selected?.sample?.models?.map((m) => (
                            <option key={m.name} value={m.name} />
                          ))}
                        </datalist>
                      </label>
                    </>
                  )}
                </>
              )}
              {isServer && <label>Environment<input name="environment" maxLength={64} defaultValue={(item as Host | undefined)?.environment || ""} placeholder={t("ไม่ระบุได้", "Optional")} /></label>}
              <label>
                {t("ชื่อที่แสดง", "Display name")}
                <input
                  name="name"
                  required
                  pattern=".*\S.*"
                  maxLength={64}
                  defaultValue={item?.name || editor.match?.slice(0, 64)}
                />
              </label>
              <Problem error={action.error} />
              <div className="row">
                <button className="primary" disabled={action.busy}>
                  {t("บันทึก", "Save")}
                </button>
                <button type="button" disabled={action.busy} onClick={close}>
                  {t("ยกเลิก", "Cancel")}
                </button>
              </div>
              {item && (
                <div className="row mv-device">
                  <button
                    type="button"
                    disabled={action.busy}
                    onClick={() => save({ enabled: !item.enabled })}
                  >
                    {item.enabled
                      ? t("พักติดตาม", "Pause monitoring")
                      : t("ติดตามต่อ", "Resume monitoring")}
                  </button>
                  {isServer && (
                    <button
                      type="button"
                      disabled={action.busy}
                      onClick={() => {
                        if (
                          confirm(
                            t(
                              "รหัสเดิมจะใช้ไม่ได้ทันที สร้างใหม่หรือไม่",
                              "Invalidate the old key and issue a new one?",
                            ),
                          )
                        )
                          save({ rotate: true });
                      }}
                    >
                      {t("สร้างรหัสใหม่", "Rotate key")}
                    </button>
                  )}
                  <button
                    type="button"
                    disabled={action.busy}
                    className="danger"
                    onClick={() => {
                      if (
                        confirm(
                          (isServer
                            ? t(
                                "ลบเครื่องและข้อมูลการติดตาม ",
                                "Remove server and monitoring data for ",
                              )
                            : t(
                                "ลบชื่อที่ตั้งไว้ โมเดลอาจยังแสดงจากการตรวจพบอัตโนมัติ ",
                                "Remove alias only. The model may still be discovered automatically. ",
                              )) +
                            item.name +
                            "?",
                        )
                      ) {
                        if (isServer && filter === item.id) setFilter("");
                        save({ remove: true });
                      }
                    }}
                  >
                    {t("ลบ", "Remove")}
                  </button>
                </div>
              )}
            </form>
          )}
        </dialog>
      )}
    </section>
  );
}
