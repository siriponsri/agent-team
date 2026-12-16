import { useEffect, useState } from "react";
import {
  Activity,
  ArrowUpRight,
  Monitor,
  Play,
  Pause,
  Workflow,
  CheckCircle2,
  Circle,
  TriangleAlert,
  PanelTop,
  Radio,
} from "lucide-react";
import { endpoint, path, useText, refresh } from "./api.tsx";
import "./topology.css";

type Task = {
  id: string;
  role: string;
  state: string;
  depends: string[];
  model: string | null;
};
type Job = {
  id: string;
  name: string;
  adapter: string;
  mode: string;
  target: string;
  online: boolean;
  state: string;
  seq: number;
  tasks: Task[];
  at: string;
  actor: string;
  tool: string;
  event: string;
  preset: string;
};
const running = ["planning", "executing", "integrating", "reviewing"];
export default function Topology({ en }: { en: boolean }) {
  const t = useText(),
    [jobs, set] = useState<Job[]>([]),
    [status, link] = useState("connecting"),
    [pick, select] = useState(""),
    [node, focus] = useState(""),
    [paused, pause] = useState(false);
  useEffect(() => {
    let known: string | undefined;
    let stopped = false,
      stream: EventSource,
      timer: number;
    function connect() {
      if (stopped) return;
      stream = new EventSource(endpoint + "/voyage/live");
      const retry = () => {
        stream.close();
        clearTimeout(timer);
        if (!stopped) {
          link("retry");
          timer = window.setTimeout(connect, 1800);
        }
      };
      stream.onerror = retry;
      stream.onmessage = (e) => {
        if (stopped) return;
        clearTimeout(timer);
        const next: Job[] = JSON.parse(e.data);
        const changes = next.map((v) => v.id + v.state).join("|");
        if (known !== undefined && changes !== known) refresh();
        known = changes;
        set(next);
        link("live");
        timer = window.setTimeout(retry, 8500);
      };
      timer = window.setTimeout(retry, 8500);
    }
    connect();
    return () => {
      stopped = true;
      clearTimeout(timer);
      stream.close();
    };
  }, []);
  const live = status === "live",
    j =
      jobs.find((v) => v.id === pick) ||
      jobs.find((v) => running.includes(v.state)) ||
      jobs[0];
  const roles: Record<string, string> = {
    main: t("หัวหน้าทีม", "Team lead"),
    planner: t("วางแผน", "Planner"),
    backend: t("ระบบหลังบ้าน", "Backend"),
    frontend: t("หน้าจอ", "Frontend"),
    reviewer: t("ตรวจงาน", "Review"),
    reporter: t("สรุปผล", "Report"),
  };
  const states: Record<string, string> = {
    pending: t("รอเริ่ม", "Pending"),
    running: t("กำลังทำงาน", "Running"),
    succeeded: t("เสร็จแล้ว", "Done"),
    queued: t("อยู่ในคิว", "Queued"),
    completed: t("เสร็จแล้ว", "Completed"),
    blocked: t("ติดปัญหา", "Blocked"),
    failed: t("ไม่สำเร็จ", "Failed"),
    cancelled: t("ยกเลิกแล้ว", "Cancelled"),
    planning: t("กำลังวางแผน", "Planning"),
    reviewing: t("กำลังตรวจงาน", "Reviewing"),
    executing: t("กำลังทำงาน", "Executing"),
    integrating: t("กำลังรวมงาน", "Integrating"),
    blocked_runner: t("รอเครื่องทำงาน", "Waiting for runner"),
    blocked_resource: t("รอทรัพยากร", "Waiting for capacity"),
    awaiting_decision: t("รอคุณตัดสินใจ", "Needs your input"),
    reconciling: t("ตรวจสอบผลเดิม", "Reconciling"),
    cancelling: t("กำลังยกเลิก", "Cancelling"),
  };
  const role = (v: Task) => roles[v.role] || v.role,
    state = (s: string) => states[s] || s;
  const tasks = j?.tasks || [],
    active = tasks.filter((v) => v.state === "running"),
    done = tasks.filter((v) => v.state === "succeeded").length;
  const show = live && running.includes(j?.state || "") && active.length > 0;
  const selected = tasks.find((v) => v.id === node);
  const children = (selected?.depends || [])
    .map((x) => tasks.find((v) => v.id === x))
    .filter(Boolean) as Task[];
  const note =
    j &&
    (selected
      ? role(selected) +
        " · " +
        state(selected.state) +
        (selected.model ? " · " + selected.model : "") +
        (children.length
          ? t(" · รับงานต่อจาก ", " · Follows ") + children.map(role).join(", ")
          : "")
      : node === "runner"
        ? j.name +
          " · " +
          (live
            ? j.online
              ? t("เชื่อมต่อแล้ว", "Connected")
              : t("ออฟไลน์", "Offline")
            : t("ข้อมูลล่าสุด", "Last known")) +
          " · " +
          j.target
        : node === "origin"
          ? t("ส่งงานผ่าน ", "Submitted via ") +
            (j.adapter || "API").toUpperCase() +
            " · " +
            j.id
          : show
            ? t("กำลังทำงาน · ", "Working · ") + active.map(role).join(", ")
            : state(j.state));
  return (
    <section
      className="flow"
      data-testid="topology"
      data-link={status}
      data-animating={!!show && !paused}
      data-state={j?.state}
      data-job={j?.id}
      data-seq={j?.seq}
    >
      <div className="spread">
        <div className="row">
          <Workflow size={21} />
          <h2>{t("การทำงานของทีม", "Agent activity")}</h2>
          <small className={live ? "connected" : ""} role="status">
            <Radio size={14} />
            {live
              ? t("รับข้อมูลสด", "Live")
              : status === "retry"
                ? t("ขาดการเชื่อมต่อ · กำลังลองใหม่", "Disconnected · retrying")
                : t("กำลังเชื่อมต่อ", "Connecting")}
          </small>
        </div>
        {j && (
          <div className="row">
            <select
              aria-label={t("เลือกงาน", "Select job")}
              value={pick && j.id === pick ? pick : ""}
              onChange={(e) => {
                select(e.target.value);
                focus("");
              }}
            >
              <option value="">{t("ติดตามอัตโนมัติ", "Auto follow")}</option>
              {jobs.map((v) => (
                <option key={v.id} value={v.id}>
                  {v.name} · {v.id.slice(0, 8)} · {state(v.state)}
                </option>
              ))}
            </select>
            <button aria-pressed={paused} onClick={() => pause(!paused)}>
              {paused ? <Play size={15} /> : <Pause size={15} />}
              {paused
                ? t("เปิดภาพเคลื่อนไหว", "Resume motion")
                : t("หยุดภาพเคลื่อนไหว", "Pause motion")}
            </button>
          </div>
        )}
      </div>
      {!j ? (
        <div className="spread ft-empty">
          <span>
            {live
              ? t(
                  "เริ่มงานแรกเพื่อดูทีมและเครื่องที่รับงานที่นี่",
                  "Start a job to see its team and runner here.",
                )
              : t("กำลังรอข้อมูลจากระบบ", "Waiting for the service")}
          </span>
          <a href="#new">{t("สร้างงาน", "Create job")} ↗</a>
        </div>
      ) : (
        <>
          <div className="ft-map">
            <div className="ft-left">
              <button
                onClick={() => focus("origin")}
                aria-pressed={node === "origin"}
              >
                <PanelTop />
                <span>
                  {(j.adapter || "API").toUpperCase()}
                  <small>
                    {t("ต้นทางงาน", "Submitted via")} · {j.id.slice(0, 8)}
                  </small>
                </span>
              </button>
              <button
                onClick={() => focus("runner")}
                aria-pressed={node === "runner"}
              >
                <Monitor />
                <span>
                  {j.name}
                  <small>
                    Runner ·{" "}
                    {!live
                      ? "—"
                      : j.online
                        ? t("ออนไลน์", "Online")
                        : t("ออฟไลน์", "Offline")}
                  </small>
                </span>
              </button>
            </div>
            <div className="ft-lines">
              <svg viewBox="0 0 100 100" preserveAspectRatio="none">
                <path d="M0 25H30Q45 25 45 38V62Q45 75 30 75H0M45 50H100" />
              </svg>
            </div>
            <button
              className="ft-core"
              onClick={() => focus("")}
              aria-pressed={!node}
            >
              <svg viewBox="0 0 160 138" width="132" aria-hidden="true">
                {[0, 1, 2].map((k) => (
                  <g key={k} transform={"translate(80 " + (82 - k * 23) + ")"}>
                    <path
                      d="M-68 0v18L0 50L68 18V0"
                      fill="#193140"
                      stroke="#7494a6"
                    />
                    <path
                      d="M0 32V50L68 18V0"
                      fill="#0d1d2a"
                      stroke="#527285"
                    />
                    <path
                      d="M-68 0L0 -32L68 0L0 32Z"
                      fill="#344f61"
                      stroke="#8da5af"
                    />
                    <path d="M-59 12l39 18" stroke="#76efcb" strokeWidth="3" />
                    <circle cx="-11" cy="34" r="2" fill="#86fddd" />
                  </g>
                ))}
              </svg>
              <b>{j.mode === "qml" ? "QML" : t("ศูนย์ควบคุม", "Coordinator")}</b>
              <small>
                {j.mode !== "qml" ? "SYNTHETIC_DEMO · " : ""}
                {done}/{tasks.length} {t("ขั้นตอน", "steps")}
              </small>
            </button>
            <div className="ft-lines">
              <svg viewBox="0 0 100 100" preserveAspectRatio="none">
                {tasks.map((v, k) => {
                  const y = ((k + 0.5) * 100) / tasks.length;
                  return (
                    <path
                      key={v.id}
                      className={show && v.state === "running" ? "moving" : ""}
                      d={"M0 50 C55 50 45 " + y + " 100 " + y}
                    />
                  );
                })}
              </svg>
            </div>
            <div className="ft-tasks">
              {tasks.map((v) => (
                <button
                  data-task={v.state}
                  key={v.id}
                  onClick={() => focus(v.id)}
                  aria-pressed={v.id === node}
                >
                  {v.state === "succeeded" ? (
                    <CheckCircle2 />
                  ) : v.state === "running" ? (
                    <Activity />
                  ) : v.state === "blocked" ? (
                    <TriangleAlert />
                  ) : (
                    <Circle />
                  )}
                  <span>
                    {role(v)}
                    <small>{state(v.state)}</small>
                  </span>
                </button>
              ))}
            </div>
          </div>
          <div className="spread ft-desc">
            <div>
              <strong>
                {!live ? t("ข้อมูลเดิม · ", "Last known · ") : ""}
                {note}
              </strong>
              <small>
                {j.at &&
                  new Date(j.at).toLocaleTimeString(
                    en ? "en-GB" : "th-TH",
                  )}{" "}
                · #{j.seq} {j.tool || ""} ·{" "}
                {t("เลือกจุดบนแผนผังเพื่อดูรายละเอียด", "Select a node for details")}
              </small>
            </div>
            <a href={"#jobs/" + path(j.id)}>
              {t("เปิดงาน", "Open job")} <ArrowUpRight size={16} />
            </a>
          </div>
        </>
      )}
    </section>
  );
}
