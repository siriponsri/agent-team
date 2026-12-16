import Receipts from "./Receipts.tsx";
import {codingOnly} from "./api.tsx";
import Voyage from "./Voyage.tsx";
import React, { useState, useEffect } from "react";
import { createRoot } from "react-dom/client";
import {
  Menu,
  X,
  BookOpen,
  FlaskConical,
  ClipboardCheck,
  GitBranch,
  Microscope,
  GraduationCap,
  LogOut,
  Layers,
  LayoutGrid,
  Box,
  ArrowRight,
  Plus,
  Monitor,
  SlidersHorizontal,
  Activity,
  FileCode2,
  ChevronRight,
  ChevronLeft,
  KeyRound,
  RefreshCw,
} from "lucide-react";
import {
  Language,
  useText,
  Load,
  call,
  session,
  Problem,
  useAction,
  useRemote,
  Empty,
  Badge,
  path,
  refresh,
} from "./api.tsx";
import { Targets, Models, Catalog, Presets } from "./settings.tsx";
import { Lab } from "./lab.tsx";
import { Job } from "./job.tsx";
import "./theme.css";
import "./shell.css";

function Brand() {
  return (
    <span className="brand">
      <svg
        width="34"
        height="23"
        viewBox="0 0 34 23"
        aria-hidden="true"
        fill="none"
      >
        <path
          stroke="currentColor"
          strokeWidth="3.6"
          d="M1 18H4.5 M6 16L14 6L20 13"
        />
        <path stroke="#175ee6" strokeWidth="2.6" d="M9 19L14 13L21 19L31 6" />
        <path fill="#175ee6" d="M26 4H34V12Z" />
      </svg>
      AI Operations
    </span>
  );
}
function Gate({
  on,
  lang,
  expired,
}: {
  on: () => void;
  lang: React.ReactNode;
  expired: boolean;
}) {
  const t = useText(),
    { act, busy, error } = useAction();
  return (
    <div className="gate">
      <header className="mv-bar">
        <div className="mv-top">
          <Brand />
          {lang}
        </div>
      </header>
      <section className="login">
        <form
          className="stack"
          onSubmit={(e) => {
            e.preventDefault();
            void act(
              "/auth/login",
              {
                token: String(
                  new FormData(e.currentTarget).get("token"),
                ).trim(),
              },
              "POST",
              (data) => {
                session(data.csrf,data.releaseScope);
                on();
              },
            );
          }}
        >
          <span className="icon">
            <KeyRound size={20} />
          </span>
          <h1>{t("เข้าสู่ระบบ", "Sign in")}</h1>
          <p className="minor">
            {t(
              "ใช้รหัสเจ้าของระบบจากผู้ดูแล QML ห้ามใช้รหัสจับคู่เครื่องหรือคีย์ของโมเดล",
              "Use the owner token from your QML administrator. Keep runner pairing codes and model keys separate.",
            )}
          </p>
          {expired && (
            <p className="notice warn">
              {t(
                "เซสชันหมดอายุ กรุณาเข้าสู่ระบบอีกครั้ง",
                "Session expired. Sign in again.",
              )}
            </p>
          )}
          <label>
            {t("รหัสเจ้าของระบบ", "Owner token")}
            <input
              autoComplete="current-password"
              type="password"
              name="token"
              required
            />
          </label>
          <Problem error={error} />
          <button className="primary" disabled={busy}>
            {busy ? t("กำลังตรวจสอบ…", "Signing in…") : t("เข้าสู่ระบบ", "Sign in")}{" "}
            <ArrowRight size={16} />
          </button>
        </form>
      </section>
    </div>
  );
}

function Home() {
  const t = useText();
  const [cursor, setCursor] = useState("");
  const jobs = useRemote(
      "/jobs" + (cursor ? "?cursor=" + path(cursor) : ""),
      4000,
    ),
    targets = useRemote("/targets", 4000),
    work = useRemote("/workspaces", 8000);
  const [filter, setFilter] = useState("");
  const active = jobs.items.filter(
    (j) => !/^(completed|failed|cancelled|canceled|succeeded)$/.test(j.state),
  );
  const issues = active.filter((j) =>
    /block|reconcil|wait|decision/.test(j.state),
  );
  const list =
    filter === "active" ? active : filter === "review" ? issues : jobs.items;
  return (
    <>
      <div className="spread">
        <h1>{t("ภาพรวมงาน", "Overview")}</h1>
        <button className="primary" onClick={() => (location.hash = "new")}>
          <Plus size={18} />
          {t("สร้างงาน", "New job")}
        </button>
      </div>
      <Load source={targets} />
      <Load source={work} />
      <div className="split">
        <section className="card stack tight">
          <span className="minor">
            {t("เครื่องที่เชื่อมต่อ", "Connected targets")}
          </span>
          <div className="spread">
            <span className="stat">
              {targets.data
                ? targets.items.filter((x) => x.online).length +
                  " / " +
                  targets.items.length
                : "—"}
            </span>
            <Monitor />
          </div>
          <a href="#targets">
            {t("จัดการเครื่องและพื้นที่ทำงาน", "Manage targets and workspaces")}
          </a>
        </section>
        <section className="card stack tight">
          <span className="minor">
            {t("งานที่ยังไม่จบในหน้านี้", "Open jobs on this page")}
          </span>
          <div className="spread">
            <span className="stat">{jobs.data ? active.length : "—"}</span>
            <Activity />
          </div>
          {jobs.data && (
            <span className="minor">
              {issues.length} {t("งานที่ต้องตรวจสอบ", "need attention")}
            </span>
          )}
        </section>
      </div>
      <section className="card stack">
        <div className="spread">
          <h2>{t("งานล่าสุด", "Recent jobs")}</h2>
          <button className="ghost" onClick={refresh}>
            <RefreshCw size={15} />
            {t("รีเฟรช", "Refresh")}
          </button>
        </div>
        <div className="tabs">
          {[
            ["", t("ทั้งหมด", "All")],
            ["active", t("ยังไม่จบ", "Open")],
            ["review", t("ต้องตรวจสอบ", "Needs attention")],
          ].map(([key, label]) => (
            <button
              key={key}
              aria-pressed={filter === key}
              onClick={() => setFilter(key)}
            >
              {label}
            </button>
          ))}
        </div>
        <Load source={jobs} />
        <div>
          {list.map((j) => (
            <a key={j.job_id} className="job" href={"#jobs/" + path(j.job_id)}>
              <span className="icon">
                <FileCode2 size={20} />
              </span>
              <div className="grow">
                <strong>{j.goal || j.job_id}</strong>
                <small>
                  {work.items.find((w) => w.workspace_id === j.workspace_id)
                    ?.name || j.workspace_id}{" "}
                  · {j.target_id} ·{" "}
                  {j.created_at &&
                    new Date(j.created_at).toLocaleString(t("th-TH", "en-US"))}
                </small>
                {(j.provider === "fixture" ||
                  j.mode === "pi-loopback" ||
                  j.model_profile_id?.startsWith("SYNTHETIC_")) && (
                  <div>
                    <span className="tag warn">SYNTHETIC_DEMO</span>
                  </div>
                )}
              </div>
              <Badge value={j.state} />
              <ChevronRight size={16} />
            </a>
          ))}
        </div>
        {jobs.data && !list.length && (
          <Empty>{t("ไม่มีงานในรายการนี้", "No matching jobs.")}</Empty>
        )}
        <div className="row">
          {cursor && (
            <button onClick={() => setCursor("")}>
              <ChevronLeft size={16} />
              {t("หน้าแรก", "First page")}
            </button>
          )}
          {jobs.data?.next_cursor && (
            <button onClick={() => setCursor(jobs.data?.next_cursor)}>
              {t("ถัดไป", "Next page")}
              <ChevronRight size={16} />
            </button>
          )}
        </div>
      </section>
    </>
  );
}
function Submit({ project, release }: { project?: string; release?: string }) {
  const t = useText(),
    work = useRemote("/workspaces", 6000),
    targets = useRemote("/targets", 4000),
    presets = useRemote("/presets"),
    aliases = useRemote("/admin/model-aliases");
  const [id, setId] = useState(project || ""),
    [preset, setPreset] = useState("focused-repair");
  const [goal,draft]=useState("")
  const examples=[
   [t("แก้ปัญหา","Fix a problem"),t("แก้ปัญหาปุ่มบันทึกบนมือถือที่กดแล้วไม่มีอะไรเกิดขึ้น ทดสอบทั้งตอนกรอกครบและกรอกไม่ครบ แล้วสรุปสิ่งที่แก้","Fix the unresponsive mobile Save button. Test complete and incomplete forms and explain the change.")],
   [t("เพิ่มความสามารถ","Add a feature"),t("เพิ่มช่องค้นหาตามชื่อในหน้ารายการ แสดงข้อความเมื่อไม่พบข้อมูล และทดสอบการค้นหาภาษาไทย","Add search by name to the list. Show an empty result message and test Thai text.")],
   [t("ปรับหน้าจอ","Improve a screen"),t("ปรับหน้ารายการให้อ่านง่ายบนมือถือโดยไม่ต้องเลื่อนแนวนอน ตรวจทั้งมือถือและจอใหญ่ แล้วสรุปผล","Make the list readable without horizontal scrolling. Check mobile and desktop and report the results.")]
  ]
  const presetName=(p:any)=>p.preset_id==="focused-repair"?t("แก้เฉพาะจุด","Focused change"):p.preset_id==="full-stack-feature"?t("ทำงานทั้งหน้าจอและระบบหลังบ้าน","Interface and server changes"):p.name||p.preset_id
  const versions = useRemote(!codingOnly && id ? "/lab?project_id=" + path(id) : "");
  const canaries = versions.items.filter(
    (x) => x.kind === "release" && x.state === "canary",
  );
  const initial = !codingOnly && project === id ? release : undefined;
  const ws = work.items.find((w) => w.workspace_id === id);
  const target = targets.items.find((x) => x.target_id === ws?.target_id);
  const { act, error, busy } = useAction();
  const available = presets.items.filter(
    (p) => !p.archived && p.published_version_id,
  );
  const team = available.find((p) => p.preset_id === preset);
  const model = aliases.items.find((a) => a.alias === "main")?.profile_id;
  return (
    <>
      <h1>{t("สร้างงาน", "New job")}</h1>
      <form
        className="card stack"
        onSubmit={(e) => {
          e.preventDefault();
          if (!ws || !team || !goal.trim()) return;
          const form = new FormData(e.currentTarget);
          void act(
            "/jobs",
            {
              goal: String(form.get("goal")).trim(),
              model_policy_id: "local-only",
              acceptance: String(form.get("acceptance") || "")
                .split("\n")
                .map((value) => value.trim())
                .filter(Boolean),
              ...(form.get("canary_id")
                ? { canary_id: form.get("canary_id") }
                : {}),
              target_id: ws.target_id,
              workspace_id: id,
              preset_id: preset,
            },
            "POST",
            (job) => (location.hash = "jobs/" + path(job.job_id)),
          );
        }}
      >
        <div className="guide-start">
          <strong>{t("อยากให้ทีมช่วยเรื่องอะไร","What would you like to change?")}</strong>
          <p>{t("เลือกตัวอย่างเพื่อเริ่มร่าง หรือพิมพ์ด้วยภาษาของคุณ ทีมจะเริ่มเมื่อคุณกดส่งงานเท่านั้น","Start with an example or describe it in your own words. Work starts only when you submit.")}</p>
          <div className="row">{examples.map(([label,body],i)=><button key={i} type="button" data-testid={"example-"+i} onClick={()=>draft(prev=>prev.trim()?prev+"\n"+body:body)}>{goal.trim()?"+ ":""}{label}</button>)}</div>
        </div>
        <label>
          {t("เป้าหมาย", "Goal")}
          <textarea
            name="goal" value={goal} onChange={e=>draft(e.target.value)}
            rows={5}
            placeholder={t(
              "ระบุสิ่งที่ต้องการแก้ ผลลัพธ์ และวิธีตรวจสอบ",
              "Describe the change, expected outcome and checks",
            )}
            required
          />
        </label>
        <details>
          <summary>{t("เกณฑ์ตรวจรับเพิ่มเติม", "Acceptance criteria")}</summary>
          <label>
            {t("หนึ่งเกณฑ์ต่อบรรทัด สูงสุด 20 ข้อ", "One criterion per line, up to 20")}
            <textarea name="acceptance" rows={3} />
            <small>
              {t(
                "ใช้ tests, diff, tool:ชื่อ หรือ artifact:ชื่อไฟล์ สำหรับการตรวจอัตโนมัติ เงื่อนไขข้อความต้องมีหลักฐานและผู้ตรวจรับ",
                "Use tests, diff, tool:name or artifact:filename for automatic checks. Free text requires evidence and owner review.",
              )}
            </small>
          </label>
        </details>
        {[work, targets, presets, aliases].map((s, i) => (
          <Load key={i} source={s} />
        ))}
        <div className="split">
          <label>
            {t("พื้นที่ทำงานและเครื่อง", "Workspace and target")}
            <select
              name="workspace"
              required
              value={id}
              onChange={(e) => setId(e.target.value)}
            >
              <option value="">
                {t("เลือกพื้นที่ทำงาน", "Choose a workspace")}
              </option>
              {work.items.map((w) => (
                <option key={w.workspace_id} value={w.workspace_id}>
                  {w.name || w.workspace_id} · {targets.items.find(x=>x.target_id===w.target_id)?.name || w.target_id}
                </option>
              ))}
            </select>
          </label>
          <label>
            {t("รูปแบบทีม", "Team preset")}
            <select
              name="preset"
              required
              value={preset}
              onChange={(e) => setPreset(e.target.value)}
            >
              <option value="">{t("เลือกรูปแบบทีม", "Choose a preset")}</option>
              {available.map((p) => (
                <option key={p.preset_id} value={p.preset_id}>
                  {presetName(p)}
                </option>
              ))}
            </select>
          </label>
        </div>
        {work.data && !work.items.length && (
          <a href="#targets">
            {t("จับคู่เครื่องเพื่อเพิ่มพื้นที่ทำงาน", "Pair a target to add a workspace")}
          </a>
        )}
        {ws && (
          <div className="row">
            <Badge
              value={
                target ? (target.online ? "online" : "offline") : "unknown"
              }
            />
            <span>{t("งานนี้อาจเปลี่ยนไฟล์ใน","This may change files in")} <strong>{ws.name||ws.workspace_id}</strong> · {target?.name||ws.target_id}</span>
            {target?.online===false&&<small>{t("จะรอเครื่องนี้กลับมาออนไลน์ ไม่ต้องส่งซ้ำ","The job will wait for this computer. No need to resubmit.")}</small>}
          </div>
        )}
        {!codingOnly && id && <Load source={versions} />}
        {id && versions.data && (
          <div className="stack tight">
            <small>
              {t("รุ่นที่เปิดใช้อยู่", "Active release")} ·{" "}
              {versions.data.active || t("รุ่นเริ่มต้น", "Base release")}
            </small>
            {(initial || canaries.length > 0) && (
              <label>
                {t("รุ่นสำหรับงานนี้", "Release for this job")}
                <select name="canary_id" key={id} defaultValue={initial || ""}>
                  <option value="">
                    {t("ใช้รุ่นที่เปิดใช้อยู่", "Use active release")}
                  </option>
                  {canaries.map((c) => (
                    <option key={c.id} value={c.id}>
                      Canary · {c.id}
                    </option>
                  ))}
                </select>
              </label>
            )}
            {initial && !canaries.some((c) => c.id === initial) && (
              <p role="alert" className="notice warn">
                {t(
                  "รุ่นที่เลือกไม่อยู่ในช่วงทดสอบแล้ว กรุณาเปิดหน้าสร้างงานใหม่",
                  "The requested canary is no longer available. Reopen New job.",
                )}
              </p>
            )}
          </div>
        )}
        {team && (
          <div className="row">
            {(team.roles || []).map((role: string) => (
              <span className="tag" key={role}>
                {role}
              </span>
            ))}
          </div>
        )}
        <div className="notice info">
          {t(
            "ใช้เฉพาะโมเดลภายใน ระบบเลือกทรัพยากรตามโปรไฟล์โดยให้ DR Screening QA มาก่อน",
            "Local models only. The profile determines placement with priority for DR Screening QA.",
          )}{" "}
          <strong>{model}</strong>
        </div>
        {model?.startsWith("SYNTHETIC_") && (
          <p className="notice warn">
            {t(
              "โหมดจำลองอาจเขียนไฟล์และรันทดสอบจริง โปรดเลือกคลังโค้ดชั่วคราว",
              "Fixture mode may write files and run real tests. Use a disposable repository.",
            )}
          </p>
        )}
        <Problem error={error} />
        <div className="spread">
          <a href="#home">{t("กลับ", "Back")}</a>
          <button
            className="primary"
            disabled={
              busy ||
              !ws ||
              !goal.trim() ||
              !team ||
              (!!initial && !canaries.some((c) => c.id === initial))
            }
          >
            {busy ? t("กำลังส่ง…", "Submitting…") : t("ส่งงาน", "Submit job")}
            <ArrowRight size={17} />
          </button>
        </div>
      </form>
    </>
  );
}
function Reports() {
  const t = useText();
  return (
    <>
      <h1>{t("สถานะบริการ", "Service status")}</h1>
      {[
        ["/health/ready", t("ความพร้อมของบริการ", "Readiness")],
        ["/metrics", t("คิวงานและการเชื่อมต่อ", "Job queue and connections")],
        ["/resources/status", t("ทรัพยากร", "Resources")],
        ["/capabilities", t("ความสามารถของระบบ", "System capabilities")],
      ].map(([route, title]) => (
        <Report key={route} title={title} route={route} />
      ))}
      <a href="#home">
        {t(
          "เลือกงานจากหน้าภาพรวมเพื่อส่งออกหลักฐาน",
          "Open a job from Overview to export evidence.",
        )}
      </a>
    </>
  );
}
function Report({ title, route }: { title: string; route: string }) {
  const source = useRemote(route, 10000);
  const t = useText(),
    d = source.data;
  return (
    <section className="card stack">
      <h2>{title}</h2>
      <Load source={source} />
      {d && (
        <>
          {route === "/health/ready" && (
            <Badge value={d.ready ? "ready" : "blocked"} />
          )}
          {route === "/metrics" && (
            <>
              <p>
                {t("เครื่องที่เชื่อมต่อ", "Connected targets")} ·{" "}
                <strong>{d.connected}</strong>
              </p>
              <div className="row">
                {d.jobs.map((group: any) => (
                  <span key={group.state}>
                    <Badge value={group.state} /> × {group.count}
                  </span>
                ))}
              </div>
            </>
          )}
          {route === "/resources/status" && (
            <>
              <p>
                {d.mode === "qml" ? d.provider : "SYNTHETIC_DEMO"} · {d.mode}
              </p>
              {d.profiles.map((p: any) => (
                <div className="spread" key={p.alias}>
                  <code>{p.alias}</code>
                  <Badge value={p.admitted ? "ready" : "blocked"} />
                </div>
              ))}
              <small>
                {t(
                  "แสดงผลการอนุญาตใช้เครื่องจริง ณ เวลาที่ตรวจ ไม่ยืนยันว่าโมเดลกำลังทำงาน",
                  "Admission at last check. Residency requires separate evidence.",
                )}
              </small>
            </>
          )}
          {route === "/capabilities" && (
            <p>
              <code>{d.protocol}</code> ·{" "}
              {t("โปรแกรมบนเครื่อง", "Native clients")}{" "}
              <Badge value={d.native_clients} />
            </p>
          )}
          <details>
            <summary>{t("รายละเอียดทางเทคนิค", "Technical details")}</summary>
            <pre>{JSON.stringify(d, null, 2)}</pre>
          </details>
        </>
      )}
    </section>
  );
}

function App() {
  const [expanded, setExpanded] = useState(false);
  const t = useText();
  const [state, set] = useState("loading"),
    [route, navigate] = useState(location.hash.slice(1));
  const [issue, problem] = useState<unknown>();
  useEffect(() => {
    const change = () => {
      navigate(location.hash.slice(1));
      setExpanded(false);
      window.scrollTo(0, 0);
    };
    const expired = () => {
      session("");
      set("expired");
    };
    window.addEventListener("hashchange", change);
    window.addEventListener("expired", expired);
    void call("/auth/session")
      .then((data) => {
        session(data.csrf,data.releaseScope);
        set("ready");
      })
      .catch((e) => {
        if (e.status !== 401) problem(e);
        set("out");
      });
    return () => {
      window.removeEventListener("hashchange", change);
      window.removeEventListener("expired", expired);
    };
  }, []);
  const [page, id, linked] = route.split("/");
  useEffect(() => {
    if (state === "ready") {
      document
        .querySelector<HTMLElement>("main")
        ?.focus({ preventScroll: true });
      document
        .querySelector<HTMLElement>("nav [aria-current]")
        ?.scrollIntoView({ block: "nearest", inline: "nearest" });
    }
  }, [route, state]);
  const project = id && /^[a-zA-Z0-9_-]+$/.test(id) ? id : undefined;
  const source = linked && /^[a-zA-Z0-9_-]+$/.test(linked) ? linked : undefined;
  const lang = (
    <button
      className="lang"
      aria-label={t("Switch to English", "เปลี่ยนเป็นภาษาไทย")}
      onClick={() => {
        localStorage.setItem("lang", t("en", "th"));
        window.dispatchEvent(new Event("language"));
      }}
    >
      <span aria-current={t("true", "false") === "true"}>TH</span> /{" "}
      <span aria-current={t("true", "false") === "false"}>EN</span>
    </button>
  );
  if (state === "loading")
    return <main role="status">{t("กำลังเชื่อมต่อ…", "Connecting…")}</main>;
  if (state !== "ready")
    return (
      <>
        <Problem error={issue} />
        <Gate
          lang={lang}
          expired={state === "expired"}
          on={() => {
            problem(undefined);
            set("ready");
          }}
        />
      </>
    );
  const screens = [
    {
      key: "voyage",
      title: t("แดชบอร์ด", "Dashboard"),
      Icon: Activity,
      view: <Voyage admin en={t("th", "en") === "en"} />,
    },
    {
      key: "home",
      title: t("ภาพรวม", "Overview"),
      Icon: LayoutGrid,
      view: <Home />,
    },
    {
      key: "new",
      title: t("สร้างงาน", "New job"),
      Icon: Plus,
      view: <Submit project={project} release={source} />,
    },
    {
      key: "targets",
      title: t("เครื่องทำงาน", "Targets"),
      Icon: Monitor,
      view: <Targets />,
    },
    {
      key: "presets",
      title: t("รูปแบบทีม", "Presets"),
      Icon: SlidersHorizontal,
      view: <Presets />,
    },
    { key: "models", title: t("โมเดล", "Models"), Icon: Box, view: <Models /> },
    {
      key: "catalog",
      title: t("ความสามารถ", "Capabilities"),
      Icon: Layers,
      view: <Catalog />,
    },
    {
      key: "memory",
      title: t("ความจำ", "Memory"),
      Icon: BookOpen,
      view: <Lab tab="memory" requested={project} source={source} />,
    },
    {
      key: "lab",
      title: codingOnly?t("ทักษะ","Skills"):t("ห้องทดลอง", "Evolution Lab"),
      Icon: FlaskConical,
      view: <Lab tab="lab" requested={project} source={source} />,
    },
    {
      key: "evaluations",
      title: t("การประเมิน", "Evaluations"),
      Icon: ClipboardCheck,
      view: <Lab tab="evaluations" requested={project} source={source} />,
    },
    {
      key: "releases",
      title: t("รุ่นเผยแพร่", "Releases"),
      Icon: GitBranch,
      view: <Lab tab="releases" requested={project} source={source} />,
    },
    {
      key: "research",
      title: t("งานวิจัย", "Research"),
      Icon: Microscope,
      view: <Lab tab="research" requested={project} source={source} />,
    },
    {
      key: "training",
      title: t("การฝึก", "Training"),
      Icon: GraduationCap,
      view: <Lab tab="training" requested={project} source={source} />,
    },
    {
      key: "reports",
      title: t("สถานะบริการ", "Diagnostics"),
      Icon: Activity,
      view: <Reports />,
    },
  ].filter(s=>!codingOnly||!["evaluations","releases","research","training"].includes(s.key));
  const screen = screens.find((s) => s.key === page) || screens[0]!;
  return (
    <div className="shell">
      <div>
        <header
          className="mv-bar"
          onKeyDown={(e) => {
            if (e.key === "Escape") {
              setExpanded(false);
              document.getElementById("mv-menu")?.focus();
            }
          }}
        >
          <div className="mv-top" data-expanded={expanded}>
            <a
              href="#voyage"
              className="mv-link"
              onClick={() => setExpanded(false)}
            >
              <Brand />
            </a>
            <nav id="mv-links" aria-label={t("เมนูหลัก", "Main navigation")}>
              {screens.map(({ key, title, Icon }) => (
                <a
                  key={key}
                  href={"#" + key}
                  onClick={() => setExpanded(false)}
                  aria-current={
                    (page === "jobs" ? "home" : screen.key) === key
                      ? "page"
                      : undefined
                  }
                >
                  <Icon size={18} aria-hidden="true" />
                  {key === "home" ? t("งานของทีม", "Team jobs") : title}
                </a>
              ))}
            </nav>
            <div className="mv-tools">
              <button
                type="button"
                className="ghost"
                id="mv-menu"
                aria-controls="mv-links"
                aria-expanded={expanded}
                title={t("ทุกหน้า", "All pages")}
                aria-label={t("ทุกหน้า", "All pages")}
                onClick={() => setExpanded(!expanded)}
              >
                {expanded ? <X size={20} /> : <Menu size={20} />}
              </button>
              {lang}
              <button
                className="ghost"
                title={t("ออกจากระบบ", "Sign out")}
                aria-label={t("ออกจากระบบ", "Sign out")}
                onClick={() =>
                  void call("/auth/logout", {})
                    .then(() => {
                      session("");
                      set("out");
                      location.hash = "voyage";
                    })
                    .catch(problem)
                }
              >
                <LogOut size={17} />
              </button>
            </div>
          </div>
        </header>
        <main
          tabIndex={-1}
          className="stack"
          key={route}
          data-page={page || "voyage"}
        >
          <Problem error={issue} />
          {page === "receipts" ? <Receipts /> : page === "jobs" && id && /^[a-zA-Z0-9_-]+$/.test(id) ? (
            <Job id={id} />
          ) : (
            screen.view
          )}
        </main>
      </div>
    </div>
  );
}
function Root() {
  const [en, setEn] = useState(localStorage.getItem("lang") === "en");
  useEffect(() => {
    const change = () => setEn(localStorage.getItem("lang") === "en");
    window.addEventListener("language", change);
    return () => window.removeEventListener("language", change);
  }, []);
  useEffect(() => {
    document.documentElement.lang = en ? "en" : "th";
  }, [en]);
  return (
    <Language.Provider value={en}>
      <App />
    </Language.Provider>
  );
}
createRoot(document.getElementById("root")!).render(<Root />);
