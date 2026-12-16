import {codingOnly} from "./api.tsx";
import React, { useEffect, useState, useRef } from "react";
import {
  ArrowRight,
  RefreshCw,
  Link2,
  GitCompare,
  BookOpenCheck,
  Download,
} from "lucide-react";
import {
  useText,
  useAction,
  useRemote,
  Badge,
  Problem,
  Load,
  Raw,
  Empty,
  refresh,
  path,
  Issue,
  type Row,
} from "./api.tsx";

const sections = {
  memory: "Memory",
  lab: "Evolution Lab",
  evaluations: "Evaluations",
  releases: "Releases",
  research: "Research",
  training: "Training",
};
type Section = keyof typeof sections;
type RecordRef = {
  id: string;
  revision: number;
  kind: string;
  state: string;
  digest: string;
  data: Row;
  project_id: string;
  score?: number;
};
type State = {
  project: string;
  source?: string;
  items: RecordRef[];
  jobs: Row[];
  active: string | null;
  mode?: string;
};
function ActionStatus({ op }: { op: ReturnType<typeof useAction> }) {
  const t = useText();
  return (
    <div aria-live="polite" className="feedback">
      {op.busy && t("กำลังส่งคำขอ…", "Submitting request…")}
      <Problem error={op.error} />
      {op.error instanceof Issue && op.error.status === 409 && (
        <button
          type="button"
          onClick={() => {
            op.clear();
            refresh();
          }}
        >
          <RefreshCw size={15} />
          {t("ดึงข้อมูลล่าสุด", "Refresh records")}
        </button>
      )}
      {op.receipt && (
        <span className="minor">
          {t("ได้รับคำตอบจากระบบ", "Response received")}{" "}
          {op.receipt.state && <Badge value={op.receipt.state} />}
        </span>
      )}
    </div>
  );
}
function useWrite(ctx: State, kind: string, record?: RecordRef) {
  const op = useAction();
  const write = (action: string, data: Row = {}, after?: (v: Row) => void) =>
    op.act(
      "/lab",
      {
        project_id: ctx.project,
        kind,
        action,
        id: record?.id,
        revision: record?.revision,
        data,
      },
      "POST",
      after,
    );
  return { op, write };
}
function href(ctx: Pick<State, "project" | "source">, tab: Section) {
  return (
    "#" +
    tab +
    "/" +
    path(ctx.project) +
    (ctx.source ? "/" + path(ctx.source) : "")
  );
}
function name(job: Row) {
  return (
    String(job.goal || job.job_id).slice(0, 90) + " · " + job.job_id.slice(0, 8)
  );
}
function Source({
  ctx,
  jobId,
  choose,
}: {
  ctx: State;
  jobId: string;
  choose: (id: string) => void;
}) {
  const t = useText();
  return (
    <label>
      {t("งานต้นทาง", "Source job")}
      <select
        required
        name="job_id"
        value={jobId}
        onChange={(e) => choose(e.target.value)}
      >
        <option value="">
          {t("เลือกงานในโครงการนี้", "Select a job in this project")}
        </option>
        {ctx.jobs
          .filter((j) => j.state === "completed")
          .map((j) => (
            <option key={j.job_id} value={j.job_id}>
              {name(j)}
            </option>
          ))}
      </select>
    </label>
  );
}
function TraceSelect({ job }: { job?: Row }) {
  const t = useText();
  const artifacts = (job?.artifacts || []).filter(
    (a: Row) => a.origin === "runner",
  );
  return (
    <label>
      {t("หลักฐานจากเครื่องทำงาน", "Runner evidence")}
      <select name="artifact_id" required key={job?.job_id}>
        <option value="">{t("เลือกไฟล์ต้นทาง", "Choose an artifact")}</option>
        {artifacts.map((a: Row) => (
          <option key={a.artifact_id} value={a.artifact_id}>
            {a.name} · {a.artifact_id.slice(0, 8)}
          </option>
        ))}
      </select>
      {job && !artifacts.length && (
        <small>
          {t("ยังไม่มีหลักฐานจากเครื่องทำงาน", "No runner artifacts for this job.")}
        </small>
      )}
    </label>
  );
}
function Create({ ctx, kind }: { ctx: State; kind: string }) {
  const t = useText(),
    { op, write } = useWrite(ctx, kind);
  const [jobId, pick] = useState(ctx.source || "");
  const job = ctx.jobs.find((j) => j.job_id === jobId);
  const skills = ctx.items.filter(
    (r) => r.kind === "skill" && ["qualified", "enabled"].includes(r.state),
  );
  const labels: Record<string, string> = {
    memory: t("บันทึกจากงาน", "Add a source-linked note"),
    skill: t("สร้างทักษะจากหลักฐาน", "Derive a skill from evidence"),
    experiment: t("สร้างการทดลอง", "Create experiment"),
    research: t("เชื่อมข้อค้นพบกับหลักฐาน", "Link a claim to evidence"),
    export: t("สร้างชุดข้อมูลสำหรับฝึก", "Create a training export"),
    training: t("เตรียมการฝึก", "Prepare training run"),
  };
  const submit = (ev: React.FormEvent<HTMLFormElement>) => {
    ev.preventDefault();
    const form = ev.currentTarget;
    const body: Row = Object.fromEntries(new FormData(form));
    for (const key of ["seed", "budget"])
      if (key in body) body[key] = Number(body[key]);
    if (kind === "export") body.consent = body.consent === "on";
    if (kind === "experiment") {
      if (!body.skill_id) delete body.skill_id;
      const skill = skills.find((s) => s.id === body.skill_id);
      if (skill?.data.job_id || jobId)
        body.job_id = skill?.data.job_id || jobId;
    }
    void write("create", body, () => {
      form.reset();
    });
  };
  return (
    <form
      data-testid={"create-" + kind}
      className="card stack"
      onSubmit={submit}
    >
      <h2>{labels[kind]}</h2>
      {["memory", "skill", "research", "export"].includes(kind) && (
        <Source ctx={ctx} jobId={jobId} choose={pick} />
      )}
      {["skill", "research"].includes(kind) && <TraceSelect job={job} />}
      {kind === "memory" && (
        <label>
          {t("หัวข้อ", "Topic")}
          <input name="key" required maxLength={96} />
        </label>
      )}
      {kind === "skill" && (
        <>
          <label>
            {t("ขอบเขตบทบาท", "Role scope")}
            <select name="role">
              {["main", "planner", "frontend", "backend", "reviewer"]
                .filter(
                  (role) =>
                    !job ||
                    job.tasks.some(
                      (v: Row) => v.role === role && v.state === "succeeded",
                    ),
                )
                .map((r) => (
                  <option key={r}>{r}</option>
                ))}
            </select>
          </label>
          <small>
            {t(
              "บันทึกเฉพาะขั้นตอนที่นำกลับมาใช้ได้ ห้ามใส่รหัสลับหรือข้อมูลส่วนบุคคล การทดสอบต้นทางไม่รับรองทักษะนี้",
              "Capture reusable steps only. Exclude secrets and personal data. Passing the source job does not qualify this skill.",
            )}
          </small>
        </>
      )}
      {["memory", "skill"].includes(kind) && (
        <label>
          {kind === "memory"
            ? t("ข้อความบันทึก", "Note")
            : t("ขั้นตอนที่นำกลับมาใช้", "Reusable instructions")}
          <textarea name="text" rows={3} required />
        </label>
      )}
      {kind === "experiment" && (
        <>
          <label>
            {t("วัตถุประสงค์", "Objective")}
            <textarea name="objective" rows={2} required />
          </label>
          <label>
            {t("ทักษะต้นทาง", "Source skill")}
            <select name="skill_id" defaultValue="">
              <option value="">{t("ไม่เปลี่ยนทักษะ", "No skill changes")}</option>
              {skills.map((s) => (
                <option key={s.id} value={s.id}>
                  {s.data.role} · {s.data.text?.slice(0, 70)} ·{" "}
                  {s.id.slice(0, 8)}
                </option>
              ))}
            </select>
          </label>
          <div className="split">
            <label>
              {t("จำนวนข้อเสนอสูงสุด", "Candidate budget")}
              <input
                type="number"
                min="1"
                max="32"
                required
                name="budget"
                defaultValue="3"
              />
            </label>
            <label>
              {t("ค่าเริ่มต้นการสุ่ม", "Random seed")}
              <input
                type="number"
                min="0"
                required
                name="seed"
                defaultValue="1"
              />
            </label>
          </div>
          <small>
            {t("รุ่นที่ใช้อ้างอิง", "Current baseline")} ·{" "}
            {ctx.active || t("รุ่นเริ่มต้น", "Base release")}
          </small>
        </>
      )}
      {kind === "research" && (
        <>
          <label>
            {t("สมมติฐานหรือข้อค้นพบ", "Hypothesis or claim")}
            <textarea name="claim" rows={3} required />
          </label>
          {job && (
            <Raw
              data={{
                baseline: job.baseline,
                mode: job.mode,
                verification: job.verification,
                model: job.model_profile_id,
              }}
              title={t(
                "โค้ด สภาพแวดล้อม และผลการตรวจ",
                "Code, environment and checks",
              )}
            />
          )}
        </>
      )}
      {kind === "export" && (
        <label className="check">
          <input name="consent" type="checkbox" required />
          {t(
            "อนุญาตให้ส่งออกข้อมูลที่ลบส่วนอ่อนไหวแล้วจากงานนี้เพื่อฝึกเท่านั้น",
            "Authorize redacted training data from this job only.",
          )}
        </label>
      )}
      {kind === "training" && (
        <label>
          {t("ชุดข้อมูลที่อนุญาต", "Approved export")}
          <select required name="export_id">
            <option value="">{t("เลือกชุดข้อมูล", "Choose export")}</option>
            {ctx.items
              .filter((x) => x.kind === "export" && x.state === "ready")
              .map((x) => (
                <option value={x.id} key={x.id}>
                  {x.id} · {x.state}
                </option>
              ))}
          </select>
        </label>
      )}
      <ActionStatus op={op} />
      <div>
        <button disabled={op.busy} className="primary">
          {labels[kind]}
          <ArrowRight size={15} />
        </button>
      </div>
    </form>
  );
}
function Provenance({ record: r }: { record: RecordRef }) {
  const t = useText();
  const [opened, open] = useState(false);
  const revisions = useRemote(
    opened ? "/lab?project_id=" + path(r.project_id) + "&id=" + path(r.id) : "",
  );
  return (
    <div>
      {r.data.job_id && (
        <a className="button" href={"#jobs/" + path(r.data.job_id)}>
          <Link2 size={14} />
          {t("งานต้นทาง", "Source job")} · {r.data.job_id.slice(0, 8)}
        </a>
      )}
      <details onToggle={(e) => open(e.currentTarget.open)}>
        <summary>{t("ประวัติการเปลี่ยนแปลง", "Revision history")}</summary>
        {opened && (
          <>
            <Load source={revisions} />
            {revisions.items.map((event) => (
              <div key={event.seq} className="divider">
                <strong>
                  r{event.revision} · {event.action}
                </strong>{" "}
                <Badge value={event.state} />{" "}
                <small>
                  {new Date(event.at).toLocaleString(t("th-TH", "en-US"))}
                </small>
                {event.snapshot?.text && (
                  <p className="prose">{event.snapshot.text}</p>
                )}
                <Raw data={event} />
              </div>
            ))}
          </>
        )}
      </details>
      <Raw
        data={r}
        title={t("ที่มา ประวัติ และหลักฐาน", "Provenance, history and evidence")}
      />
    </div>
  );
}
function Search({ctx}:{ctx:State}){
  // Invalidate prior search results on revision changes without discarding typed text.
  const [query,set]=useState("")
  const revision=JSON.stringify(ctx.items.filter(r=>r.kind==="memory").map(r=>[r.id,r.revision,r.state]).sort())
  return <MemoryQuery key={revision} ctx={ctx} query={query} set={set}/>
}
function MemoryQuery({ctx,query,set}:{ctx:State;query:string;set:(v:string)=>void}) {
  const t = useText(),
    { op, write } = useWrite(ctx, "memory");

  return (
    <form
      className="card stack"
      data-testid="retrieve"
      onSubmit={(e) => {
        e.preventDefault();
        void write("retrieve", { query });
      }}
    >
      <h2>{t("ค้นบันทึกในโครงการ", "Search project memory")}</h2>
      <label>
        {t("คำค้น", "Query")}
        <input
          type="search"
          required
          value={query}
          onChange={(e) => {
            op.clear();
            set(e.target.value);
          }}
        />
      </label>
      <div className="row">
        <button disabled={op.busy}>{t("ค้นคืน", "Retrieve")}</button>
        <ActionStatus op={op} />
      </div>
      {op.receipt && (
        <div data-testid="matches" className="stack" aria-live="polite">
          {!op.receipt.items.length && (
            <Empty>{t("ไม่พบบันทึกที่ใช้ได้", "No applicable notes.")}</Empty>
          )}
          {op.receipt.items.map((r: RecordRef) => (
            <div key={r.id} className="divider">
              <strong>
                {r.data.key} · r{r.revision}
              </strong>
              <p>{r.data.text}</p>
              <small>
                {r.data.trust} ·{" "}
                {r.score + " " + t("คำค้นที่ตรงกัน", "matched terms")}
              </small>
              <Provenance record={r} />
            </div>
          ))}
        </div>
      )}
    </form>
  );
}
function Note({ ctx, record: r }: { ctx: State; record: RecordRef }) {
  const t = useText(),
    { op, write } = useWrite(ctx, r.kind, r);
  const [mode, set] = useState("");
  const ref = useRef<HTMLHeadingElement>(null);
  const done = () => {
    set("");
    ref.current?.focus();
  };
  const deleted = ["deleted", "tombstoned"].includes(r.state);
  return (
    <article className="card stack tight" data-testid="note" data-id={r.id}>
      <div className="spread">
        <h3 tabIndex={-1} ref={ref}>
          {r.data.key || t("บันทึก", "Note")} · r{r.revision}
        </h3>
        <Badge value={r.state} />
      </div>
      {!deleted && (
        <>
          {r.data.expires && (
            <small>
              {t("หมดอายุ", "Expires")} ·{" "}
              {new Date(r.data.expires).toLocaleString(t("th-TH", "en-US"))}
              {r.data.expires <= Date.now() && <Badge value="expired" />}
            </small>
          )}
          <p className="prose">{r.data.text}</p>
          <small>
            {t(
              "ขอบเขตโครงการ · ใช้เป็นข้อมูลประกอบเท่านั้น",
              "Project scope · Context only",
            )}{" "}
            ·{" "}
            {r.data.trust ||
              r.data.trust_label ||
              t("ไม่ระบุระดับความเชื่อถือ", "Trust not specified")}
          </small>
          {!mode && (
            <div className="row">
              {r.state !== "archived" && (
                <>
                  <button onClick={() => set("correct")}>
                    {t("แก้ไข", "Correct")}
                  </button>
                  <button onClick={() => set("archive")}>
                    {t("เก็บเข้าคลัง", "Archive")}
                  </button>
                </>
              )}
              <button className="danger" onClick={() => set("delete")}>
                {t("ลบบันทึก", "Delete note")}
              </button>
            </div>
          )}
          {mode && (
            <form
              className="stack tight"
              onSubmit={(e) => {
                e.preventDefault();
                void write(
                  mode,
                  Object.fromEntries(new FormData(e.currentTarget)),
                  done,
                );
              }}
            >
              {mode === "correct" ? (
                <label>
                  {t("ข้อความฉบับแก้ไข", "Corrected note")}
                  <textarea
                    required
                    name="text"
                    autoFocus
                    rows={3}
                    defaultValue={r.data.text}
                  />
                </label>
              ) : (
                <p className="notice warn">
                  {t(
                    "การลบบันทึกจะเพิกถอนชุดข้อมูลและทักษะที่เกี่ยวข้อง โปรดตรวจสอบสำเนาภายนอกแยกต่างหาก",
                    "Removing this note revokes linked exports and dependent skills. Review external copies separately.",
                  )}
                </p>
              )}
              <div className="row">
                <button className="primary" disabled={op.busy}>
                  {t("ยืนยัน", "Confirm")}
                </button>
                <button type="button" onClick={done}>
                  {t("กลับ", "Back")}
                </button>
              </div>
            </form>
          )}
        </>
      )}
      <ActionStatus op={op} />
      <Provenance record={r} />
    </article>
  );
}
function Stage({ ctx, experiment }: { ctx: State; experiment: RecordRef }) {
  const t = useText(),
    { op, write } = useWrite(ctx, "candidate");
  return (
    <form
      className="stack divider"
      data-testid="stage"
      onSubmit={(e) => {
        e.preventDefault();
        const form = e.currentTarget,
          fields = new FormData(form);
        const data: Row = {
          experiment_id: experiment.id,
          prompt: fields.get("prompt"),
          repairs: Number(fields.get("repairs")),
        };
        if (experiment.data.skill_id) data.skill_id = experiment.data.skill_id;
        void write("create", data, () => form.reset());
      }}
    >
      <h3>{t("เสนอการเปลี่ยนแปลง", "Stage a change")}</h3>
      <label>
        {t("คำสั่งสำหรับรุ่นทดลอง", "Candidate prompt")}
        <textarea name="prompt" rows={3} required />
      </label>
      <label>
        {t("จำนวนครั้งที่ให้แก้ไข", "Repair limit")}
        <input
          type="number"
          name="repairs"
          required
          min="0"
          max="4"
          defaultValue="2"
        />
      </label>
      <small>
        {t(
          "ข้อเสนอเปลี่ยนสิทธิ์ นโยบาย หรือโค้ดควบคุมจะถูกปฏิเสธ",
          "Changes to permissions, policy or control code are outside the experiment scope.",
        )}
      </small>
      <ActionStatus op={op} />
      <a className="button" href={href(ctx, "evaluations")}>
        {t("ตรวจผลการส่งข้อเสนอ", "Inspect candidates")}
      </a>
      <div>
        <button className="primary" disabled={op.busy}>
          {t("ส่งข้อเสนอ", "Stage candidate")}
        </button>
      </div>
    </form>
  );
}
function Checks({ campaign: c }: { campaign: Row }) {
  const t = useText();
  const cases: Row[] = c.results || [];
  return (
    <div className="campaign stack tight">
      <div className="spread">
        <h3>
          <GitCompare size={17} /> {c.split} · {c.scope}
        </h3>
        <Badge value={c.result || c.quality || "NOT_RUN"} />
      </div>
      <dl className="readings">
        {[
          [t("กรณีที่วัด", "Trials"), c.results?.length],
          [t("ผ่านเพิ่ม", "Gains"), c.wins],
          [t("ถดถอย", "Regressions"), c.regressions],
          [t("เวลา (µs)", "Time (µs)"), c.elapsed_us],
          [t("หมดเวลา", "Timeouts"), c.timeouts],
          [t("คุณภาพโมเดล", "Model quality"), c.quality],
          [t("VRAM สูงสุด", "Peak VRAM"), c.peak_vram],
        ].map(([label, value]) => (
          <div key={label}>
            <dt>{label}</dt>
            <dd data-missing={value == null}>{value ?? "—"}</dd>
          </div>
        ))}
      </dl>
      <small>
        {t(
          "ชุดตรวจเชิงซอฟต์แวร์ที่สร้างขึ้น ไม่ใช้วัดประสิทธิภาพของโมเดล เครื่องหมาย — หมายถึงไม่มีข้อมูล",
          "Synthetic software checks cannot establish model quality. A dash means no measurement.",
        )}
      </small>
      {!!cases.length && (
        <details>
          <summary>{t("ผลเปรียบเทียบรายกรณี", "Paired results by case")}</summary>
          <div className="table-scroll">
            <table>
              <thead>
                <tr>
                  <th>{t("กลุ่ม / รอบ", "Group / run")}</th>
                  <th>{t("เดิม", "Baseline")}</th>
                  <th>{t("ทดลอง", "Candidate")}</th>
                  <th>Δ {t("ขั้นตอน", "steps")}</th>
                </tr>
              </thead>
              <tbody>
                {cases.map((v, i) => (
                  <tr key={v.case_id || i}>
                    <td>
                      {v.group} / {v.repeat}
                    </td>
                    {[v.baseline, v.candidate].map((x, k) => (
                      <td key={k}>
                        {typeof x?.pass === "boolean"
                          ? x.pass
                            ? "PASS"
                            : "FAIL"
                          : "—"}
                      </td>
                    ))}
                    <td>
                      {v.baseline?.steps != null && v.candidate?.steps != null
                        ? v.candidate.steps - v.baseline.steps
                        : "—"}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </details>
      )}
    </div>
  );
}
function Campaign({ ctx, release }: { ctx: State; release: RecordRef }) {
  const t = useText(),
    { op, write } = useWrite(ctx, "release", release);
  const reg = release.data.registry;
  const n = reg?.ids.length ?? 0;
  const task = reg?.plan.tasks[Math.floor(n / (2 * reg.plan.repeats))];
  const labels = [
    t("งานสำหรับคัดเลือก", "Selection task"),
    t("งานทดสอบแยก", "Held-out task"),
  ];
  return (
    <details>
      <summary>
        {t("ลงทะเบียนและทดสอบกับเครื่องทำงาน", "Register and test on the runner")}
      </summary>
      <div className="stack">
        {!reg ? (
          <form
            className="stack"
            onSubmit={(e) => {
              e.preventDefault();
              const f = new FormData(e.currentTarget);
              void write("register", {
                repeats: Number(f.get("repeats")),
                tasks: ["selection", "holdout"].map((split, i) => ({
                  split,
                  family: f.get("family" + i),
                  goal: f.get("goal" + i),
                  head: f.get("head" + i),
                })),
              });
            }}
          >
            <p>
              {t(
                "เลือกงานคนละกลุ่ม ใช้ต้นฉบับคนละรุ่น และระบุเป้าหมายต่างกัน แผนนี้จะล็อกเมื่อบันทึก ยังไม่เริ่มงานจนกว่าจะกดส่ง",
                "Choose separate task families, distinct commits and goals. Registration locks this plan. Jobs start only when dispatched.",
              )}
            </p>
            {labels.map((label, i) => (
              <fieldset key={i} className="stack">
                <legend>{label}</legend>
                <label>
                  {t("ชื่อกลุ่มงาน (อังกฤษ)", "Task family")}
                  <input
                    name={"family" + i}
                    required
                    pattern="[a-zA-Z0-9_.\-]{1,96}"
                  />
                </label>
                <label>
                  {t("รหัส Git commit เต็ม", "Full Git commit hash")}
                  <input
                    name={"head" + i}
                    required
                    pattern="[a-f0-9]{40}([a-f0-9]{24})?"
                    list={"commits" + release.id}
                  />
                </label>
                <label>
                  {t("เป้าหมาย", "Goal")}
                  <textarea name={"goal" + i} required maxLength={16000} />
                </label>
              </fieldset>
            ))}
            <datalist id={"commits" + release.id}>
              {ctx.jobs
                .filter((j) => j.baseline?.head)
                .map((j) => (
                  <option key={j.job_id} value={j.baseline.head}>
                    {name(j)}
                  </option>
                ))}
            </datalist>
            <label>
              {t("จำนวนรอบต่อกลุ่ม", "Repetitions per family")}
              <select name="repeats">
                {[2, 3, 4].map((v) => (
                  <option key={v} value={v}>
                    {v} · {v * 4} {t("งานทั้งหมด", "jobs total")}
                  </option>
                ))}
              </select>
            </label>
            <button disabled={op.busy}>
              {t("ล็อกแผนทดสอบ", "Lock test plan")}
            </button>
          </form>
        ) : (
          <>
            <strong>
              {n} / {reg.budget} {t("ส่งแล้ว", "dispatched")}
            </strong>
            {reg.ids.map((id: string, i: number) => (
              <a key={id} href={"#jobs/" + path(id)}>
                {i + 1} ·{" "}
                {(i + (Math.floor(i / 2) % reg.plan.repeats)) % 2
                  ? t("รุ่นทดลอง", "Canary")
                  : t("รุ่นเดิม", "Baseline")}{" "}
                · {id.slice(0, 8)}
              </a>
            ))}
            {task && (
              <>
                <p>{task.goal}</p>
                <p className="notice warn">
                  {t(
                    "รอให้งานก่อนหน้าจบ เก็บงานเดิมให้ปลอดภัย แล้วเตรียมพื้นที่ทดสอบที่ไม่มีการแก้ไข ณ commit นี้",
                    "Wait for the previous job to finish, preserve any changes, then prepare a clean test workspace at this commit",
                  )}
                </p>
                <pre>{task.head}</pre>
              </>
            )}
            {!release.data.utility && (
              <button disabled={op.busy} onClick={() => void write("advance")}>
                {task
                  ? t("ส่งงานถัดไป", "Dispatch next job")
                  : t("สรุปทุกงาน", "Score all jobs")}
              </button>
            )}
          </>
        )}
        <ActionStatus op={op} />
      </div>
    </details>
  );
}
function Compare({ ctx, release }: { ctx: State; release: RecordRef }) {
  const t = useText(),
    op = useAction();
  return (
    <details>
      <summary>
        {t("เปรียบเทียบใบรับงานแบบจับคู่", "Compare paired job receipts")}
      </summary>
      <form
        className="stack"
        onSubmit={(e) => {
          e.preventDefault();
          const raw = String(new FormData(e.currentTarget).get("pairs"));
          void op.act("/lab", () => {
            const pairs = JSON.parse(raw);
            if (
              !Array.isArray(pairs) ||
              !pairs.length ||
              !pairs.every(
                (p) =>
                  p &&
                  typeof p.baseline_id === "string" &&
                  typeof p.candidate_id === "string" &&
                  p.baseline_id !== p.candidate_id,
              )
            )
              throw new SyntaxError();
            return {
              project_id: ctx.project,
              kind: "release",
              id: release.id,
              revision: release.revision,
              action: "utility",
              data: { expected_active: ctx.active, pairs },
            };
          });
        }}
      >
        <p className="minor">
          {t(
            "สร้างงานรุ่นพื้นฐานและงานเฉพาะกลุ่มภายใต้เงื่อนไขเดียวกัน จับคู่รหัสงานที่มีผลตรวจรับเพื่อให้ระบบตรวจสอบ",
            "Use equivalent baseline and canary jobs. Supply the paired job IDs for independent evidence checks.",
          )}
        </p>
        <a href={"#new/" + path(ctx.project) + "/" + path(release.id)}>
          {t("สร้างงานทดสอบเฉพาะกลุ่ม", "New canary job")}
        </a>
        <label>
          {t("คู่รหัสงาน (JSON)", "Job pairs (JSON)")}
          <textarea
            required
            rows={4}
            name="pairs"
            placeholder={'[{"baseline_id":"…","candidate_id":"…"}]'}
          />
        </label>
        <button disabled={op.busy} data-action="utility">
          {t("ตรวจผลเปรียบเทียบ", "Evaluate paired utility")}
        </button>
        <ActionStatus op={op} />
      </form>
    </details>
  );
}
function Study({ ctx, record: r }: { ctx: State; record: RecordRef }) {
  const t = useText(),
    { op, write } = useWrite(ctx, r.kind, r);
  const [reason, setReason] = useState("");
  const d = r.data;
  const candidate = ctx.items.find(
    (x) => x.id === (d.candidate_id || d.candidate),
  );
  const experiment = ctx.items.find((x) => x.id === d.experiment_id);
  const buttons: Record<string, string> = {
    qualify: t("ตรวจสอบทักษะ", "Qualify skill"),
    enable: t("เปิดใช้ทักษะ", "Enable skill"),
    disable: t("ปิดทักษะ", "Disable skill"),
    start: t("เริ่ม", "Start"),
    pause: t("พัก", "Pause"),
    resume: t("ทำต่อ", "Resume"),
    cancel: t("ขอยกเลิก", "Request cancellation"),
    optimize: t("ค้นหาทางเลือก", "Optimize"),
    evaluate: t("ประเมินชุดคัดเลือก", "Run selection"),
    holdout: t("ประเมินชุดทดสอบที่ล็อก", "Run locked holdout"),
    publish: t("จัดเตรียมรุ่น", "Stage release"),
    canary: t("เริ่มทดสอบเฉพาะกลุ่ม", "Start canary"),
    activate: t("เปิดใช้รุ่นนี้", "Activate release"),
    rollback: t("ย้อนกลับ", "Roll back"),
    checkpoint: t("บันทึกจุดพัก", "Checkpoint"),
    revoke:
      r.kind === "release"
        ? t("ถอนรุ่น", "Revoke release")
        : t("เพิกถอนชุดข้อมูล", "Revoke export"),
    verify: t("ตรวจสอบหลักฐาน", "Verify evidence"),
  };
  const ready = (...states: string[]) => states.includes(r.state);
  const options: Record<string, string[]> = {
    skill: ready("enabled")
      ? ["disable"]
      : ready("qualified", "disabled")
        ? ["enable"]
        : ["qualify"],
    experiment: ready("ready")
      ? ["start", "cancel"]
      : ready("running")
        ? ["pause", "optimize", "cancel"]
        : ready("paused")
          ? ["resume", "cancel"]
          : [],
    candidate: ready("proposed", "structurally_valid", "validated", "staged")
      ? ["evaluate"]
      : ready("evaluated")
        ? ["holdout"]
        : ready("qualified")
          ? ["publish"]
          : [],
    release: ready("staged")
      ? ["canary"]
      : ready("canary")
        ? ["activate"]
        : ready("active")
          ? ["rollback", "revoke"]
          : [],
    research: ready("unverified") ? ["verify"] : [],
    export: ready("ready") ? ["revoke"] : [],
    training: ready("running")
      ? ["checkpoint", "cancel"]
      : ready("paused")
        ? ["resume", "cancel"]
        : ready("resuming", "checkpointing", "queued", "pending", "unknown")
          ? ["cancel"]
          : ready("draft")
            ? ["start", "cancel"]
            : [],
  };
  const title: Record<string, string> = {
    skill: t("ทักษะ", "Skill"),
    experiment: t("การทดลอง", "Experiment"),
    candidate: t("ข้อเสนอ", "Candidate"),
    release: t("รุ่น", "Release"),
    evaluation: t("การประเมิน", "Evaluation"),
    research: t("ข้อค้นพบ", "Claim"),
    training: t("การฝึก", "Training run"),
    export: t("ชุดข้อมูล", "Export"),
  };
  const campaigns = [d.selection, d.evaluation, d.holdout, d.final, d].filter(
    (x) => x?.results || (x?.receipt && x?.split),
  );
  return (
    <article data-kind={r.kind} data-id={r.id} className="card stack">
      <div className="spread">
        <h2>
          {title[r.kind] || r.kind} · {r.id.slice(0, 8)}
        </h2>
        <div className="row tight" aria-live="polite">
          <span className="tag">r{r.revision}</span>
          <Badge value={r.state} />
        </div>
      </div>
      {d.objective && <strong>{d.objective}</strong>}
      {d.claim && <p className="prose">{d.claim}</p>}
      {d.text && (
        <div>
          <small>
            {t("บทบาท", "Role")} · {d.role}
          </small>
          <p className="prose">{d.text}</p>
        </div>
      )}
      {r.kind === "skill" && (
        <small>
          {t(
            "ตรวจเฉพาะสัญญาของข้อความแนะนำ · ไม่เพิ่มสิทธิ์เครื่องมือ",
            "Advisory text checks only · No additional tool permissions",
          )}
        </small>
      )}
      {r.kind === "experiment" && (
        <>
          <div className="row">
            <span className="tag">
              {t("งบข้อเสนอ", "Candidate budget")} ·{" "}
              {d.used ??
                ctx.items.filter(
                  (x) =>
                    x.kind === "candidate" && x.data.experiment_id === r.id,
                ).length}{" "}
              / {d.budget}
            </span>
            <span className="tag">Seed · {d.seed}</span>
          </div>
          <small>
            {t("รุ่นอ้างอิง", "Baseline")} ·{" "}
            {d.base_release || d.base || t("รุ่นเริ่มต้น", "Base release")}
          </small>
        </>
      )}
      {r.kind === "candidate" && (
        <>
          <small>
            {t("ตัวประเมิน", "Evaluator")} · {experiment?.data.evaluator || "—"} ·{" "}
            {experiment?.data.scope || "—"}
          </small>
          {d.patch?.skill_id && (
            <Raw
              data={ctx.items.find((x) => x.id === d.patch.skill_id)}
              title={t("ที่มาของทักษะและสิทธิ์", "Skill provenance and permissions")}
            />
          )}
          <small>
            {t("วัตถุประสงค์", "Objective")} ·{" "}
            {experiment?.data.objective || d.experiment_id}
          </small>
          <pre>
            {"+ " + (d.prompt ?? d.patch?.prompt ?? "—")}
            {"\n"}
            {t("จำนวนครั้งที่แก้ไข", "Repair limit")} ·{" "}
            {d.repairs ?? d.patch?.repairs ?? "—"}
          </pre>
          {ready("evaluated") && (
            <p className="notice warn">
              {t(
                "การทดสอบขั้นสุดท้ายใช้ชุดที่ล็อกไว้ ตรวจสอบข้อเสนอก่อนใช้สิทธิ์ประเมิน",
                "Final evaluation uses a locked split. Review the frozen proposal before consuming the holdout.",
              )}
            </p>
          )}
        </>
      )}
      {r.kind === "release" && (
        <>
          <strong>
            {candidate?.data.prompt ||
              d.prompt ||
              d.patch?.prompt ||
              d.candidate_id}
          </strong>
          <p className="minor">
            {t(
              "เปลี่ยนเฉพาะงานที่สร้างหลังเปิดใช้ งานเดิมยังคงใช้รุ่นที่บันทึกไว้",
              "Only future jobs change. Existing jobs keep their pinned release.",
            )}
          </p>
          {ready("canary") && <Campaign ctx={ctx} release={r} />}
          {ready("canary") && !d.registry && <Compare ctx={ctx} release={r} />}
          {d.advisory && (
            <Raw
              data={d.advisory}
              title={t("ข้อมูลประกอบเท่านั้น", "Advisory only")}
            />
          )}
          <div className="row">
            <small>{t("ผลจากงานจริงแบบจับคู่", "Paired job evidence")}</small>
            <Badge value={d.utility?.result || "NOT_RUN"} />
          </div>
          {d.utility && (
            <Raw
              data={d.utility}
              title={t("รายละเอียดผลเปรียบเทียบ", "Comparison results")}
            />
          )}
          {candidate && (
            <Raw
              data={candidate}
              title={t("ข้อเสนอและผลทดสอบ", "Candidate and evaluation evidence")}
            />
          )}
          {ready("active") && (
            <label>
              {t(
                "เหตุผลในการย้อนกลับหรือถอนรุ่น",
                "Reason for rollback or revocation",
              )}
              <input
                name="reason"
                value={reason}
                onChange={(e) => setReason(e.target.value)}
              />
            </label>
          )}
        </>
      )}
      {r.kind === "research" && (
        <>
          <p>
            {t("รหัสรุ่นโค้ด", "Source revision")} ·{" "}
            <code>{d.baseline || "—"}</code>
          </p>
          <dl className="readings">
            <div>
              <dt>{t("สภาพแวดล้อม", "Environment")}</dt>
              <dd>
                {ctx.jobs.find((j) => j.job_id === d.job_id)?.mode || "—"}
              </dd>
            </div>
            <div>
              <dt>{t("ชุดข้อมูล", "Dataset split")}</dt>
              <dd>{d.split || "—"}</dd>
            </div>
            <div>
              <dt>{t("ผลทดสอบงาน", "Job verification")}</dt>
              <dd>
                {ctx.jobs.find((j) => j.job_id === d.job_id)?.verification
                  ?.result || "NOT_RUN"}
              </dd>
            </div>
          </dl>
          <button
            onClick={() => {
              const a = document.createElement("a");
              a.href = URL.createObjectURL(
                new Blob([JSON.stringify(r, null, 2)], {
                  type: "application/json",
                }),
              );
              a.download = "evidence-" + r.id + ".json";
              a.click();
              setTimeout(() => URL.revokeObjectURL(a.href), 10000);
            }}
          >
            {t("ส่งออกรายงานที่มา", "Export provenance report")}
          </button>

          <small>
            {t("รหัสหลักฐาน", "Artifact ID")} · {d.artifact_id}
          </small>
          {d.artifact_id && (
            <a
              href={"/api/v1/artifacts/" + path(d.artifact_id) + "/content"}
              download
            >
              <Download size={14} /> {t("ดาวน์โหลดหลักฐาน", "Download evidence")}
            </a>
          )}
          <p>
            {t(
              "การตรวจที่มาของไฟล์ไม่ยืนยันข้อสรุปทางวิทยาศาสตร์",
              "Verifying the source artifact alone cannot confirm a scientific conclusion.",
            )}
          </p>
        </>
      )}
      {r.kind === "training" && (
        <>
          {ready("unknown", "checkpointing", "resuming", "cancelling") && (
            <p className="notice warn">
              {t(
                "ยังไม่ยืนยันสถานะจากระบบฝึก ห้ามเปิดงานซ้ำ",
                "Trainer status is unconfirmed. Do not submit another run.",
              )}
            </p>
          )}
          {d.receipt && (
            <div className="row">
              <small>
                {t("ขั้นตอนที่บันทึก", "Recorded steps")} · {d.receipt.steps ?? "—"} /{" "}
                {d.grant?.max_steps ?? "—"}
              </small>
              <Badge value={d.receipt.state} />
            </div>
          )}
          {d.checkpoint_sha256 && <code>SHA-256 · {d.checkpoint_sha256}</code>}
        </>
      )}
      {r.kind === "training" && (
        <small>
          {t("ชุดข้อมูลฝึก", "Training export")} · {d.export_id}
        </small>
      )}
      {r.kind === "export" && d.trace && (
        <>
          <strong>{t("ข้อมูลการทำงานที่ตัดเนื้อหาออก", "Redacted job trace")}</strong>
          <div className="row">
            <span>
              {t("คำขอโมเดล", "Requests")} · {d.trace.requests.length}
            </span>
            <span>
              {t("การใช้เครื่องมือ", "Tool operations")} ·{" "}
              {d.trace.operations.length}
            </span>
            <span>
              {t("โทเคนที่รายงาน", "Reported tokens")} ·{" "}
              {d.trace.tokens.total.sum ?? "—"} ({d.trace.tokens.total.reported}
              /{d.trace.requests.length})
            </span>
            <span>
              {t("เวลารวม", "Elapsed")} · {d.trace.wall_ms ?? "—"} ms
            </span>
          </div>
          <p className="minor">
            {t(
              "ใช้ตรวจสอบหลักฐานงานเท่านั้น ไม่มีข้อความส่วนตัวหรือลำดับโทเคนสำหรับฝึกโมเดลภาษา",
              "Receipt analysis only. Private messages and exact language-model token sequences are excluded.",
            )}
          </p>
          <Raw
            data={d.trace}
            title={t(
              "ดูเวลาต่อคำขอและรอบแก้ไข",
              "Request timings and retry history",
            )}
          />
        </>
      )}
      {(d.reason || d.error) && (
        <div className="notice warn">
          {typeof (d.reason || d.error) === "string"
            ? d.reason || d.error
            : JSON.stringify(d.reason || d.error)}
        </div>
      )}
      {campaigns.map((c, i) => (
        <Checks campaign={c} key={i} />
      ))}
      {r.kind === "candidate" && !campaigns.length && (
        <span className="minor">
          {t("ยังไม่มีผลการประเมิน", "Evaluation not run")} · NOT_RUN
        </span>
      )}
      <Provenance record={r} />
      <ActionStatus op={op} />
      <div className="row tight">
        {(options[r.kind] || []).map((action) => {
          const critical =
            ["revoke", "rollback"].includes(action) && r.kind === "release";
          return (
            <button
              data-action={action}
              key={action}
              className={
                critical ? "danger" : action === "activate" ? "primary" : ""
              }
              disabled={op.busy || (critical && !reason.trim())}
              onClick={() =>
                void write(
                  action,
                  r.kind === "release"
                    ? {
                        expected_active: ctx.active,
                        ...(critical ? { reason } : {}),
                      }
                    : {},
                )
              }
            >
              {buttons[action]}
            </button>
          );
        })}
        {r.kind === "experiment" && (
          <a href={href(ctx, "evaluations")}>
            {t("ดูการประเมิน", "Open evaluations")}
          </a>
        )}
        {r.kind === "candidate" &&
          (ready("packaged") || op.receipt?.kind === "release") && (
            <a href={href(ctx, "releases")}>{t("ดูรุ่น", "Open releases")}</a>
          )}
      </div>
      {r.kind === "experiment" &&
        ready("running") &&
        (d.used < d.budget ? (
          <Stage ctx={ctx} experiment={r} />
        ) : (
          <p className="notice warn">
            {t("ใช้งบข้อเสนอครบแล้ว", "Candidate budget exhausted.")}
          </p>
        ))}
    </article>
  );
}
function Records({ ctx, kinds }: { ctx: State; kinds: string[] }) {
  const records = ctx.items.filter((r) => kinds.includes(r.kind));
  const [limit, more] = useState(12),
    t = useText();
  if (!records.length) return <Empty />;
  return (
    <>
      {records
        .slice(0, limit)
        .map((r) =>
          r.kind === "memory" ? (
            <Note key={r.id} record={r} ctx={ctx} />
          ) : (
            <Study key={r.id} record={r} ctx={ctx} />
          ),
        )}
      {records.length > limit && (
        <button onClick={() => more(limit + 12)}>
          {t("แสดงเพิ่มเติม", "Show more")}
        </button>
      )}
    </>
  );
}
function Workspace({
  tab,
  project,
  source,
}: {
  tab: Section;
  project: string;
  source?: string;
}) {
  const t = useText();
  const store = useRemote(
    "/lab?project_id=" + path(project),
    tab === "training" ? 4000 : 0,
  );
  const jobs = useRemote("/jobs?limit=500");
  const linked = useRemote(source ? "/jobs/" + path(source) : "");
  const modes = useRemote("/capabilities");
  const displayJobs = jobs.items.filter((j) => j.workspace_id === project);
  if (
    source &&
    linked.data?.workspace_id === project &&
    !displayJobs.some((x) => x.job_id === source)
  )
    displayJobs.unshift(linked.data!);
  if (!store.data) return <Load source={store} />;
  const ctx: State = {
    project,
    source: displayJobs.some((x) => x.job_id === source) ? source : undefined,
    items: store.items as RecordRef[],
    jobs: displayJobs,
    active: store.data.active,
    mode: modes.data?.mode,
  };
  return (
    <>
      <Load source={jobs} />
      {source && <Load source={linked} />}
      {(ctx.mode === "fixture" || ctx.mode === "pi-loopback") && (
        <p className="notice warn">
          SYNTHETIC_DEMO ·{" "}
          {t(
            "หลักฐานซอฟต์แวร์เท่านั้น ไม่ได้วัดคุณภาพโมเดลหรือ GPU",
            "Software evidence only. Model quality and GPU performance remain unmeasured.",
          )}
        </p>
      )}
      {tab === "memory" && (
        <>
          <Search key={ctx.project} ctx={ctx}/>
          {jobs.data && (
            <details className="lab-details">
              <summary>{t("เพิ่มบันทึกจากงาน", "Add note from a job")}</summary>
              <Create kind="memory" ctx={ctx} />
            </details>
          )}
          <Records ctx={ctx} kinds={["memory"]} />
        </>
      )}
      {tab==="lab" && codingOnly && <>
        {jobs.data && <Create kind="skill" ctx={ctx} />}
        <Records ctx={ctx} kinds={["skill"]} />
      </>}
      {tab === "lab" && !codingOnly && (
        <>
          <p className="minor">
            {t(
              "เลือกหลักฐานจากงานที่ระบุ ตรวจทักษะ แล้วใช้การทดลองที่มีงบจำกัดเพื่อประเมินผล",
              "Start from a specific job, qualify its skill and compare proposals under a finite budget.",
            )}
          </p>
          {jobs.data && <Create kind="skill" ctx={ctx} />}
          <Records ctx={ctx} kinds={["skill"]} />
          <Create kind="experiment" ctx={ctx} />
          <Records ctx={ctx} kinds={["experiment"]} />
          <a href={href(ctx, "evaluations")} className="button">
            {t("ตรวจข้อเสนอและประเมินผล", "Review and evaluate proposals")}{" "}
            <ArrowRight size={15} />
          </a>
        </>
      )}
      {tab === "evaluations" && (
        <>
          <p>
            {t(
              "ตรวจเกณฑ์ด้วยชุดคัดเลือกก่อนใช้ชุดทดสอบที่ล็อกไว้ ผลการประเมินแสดงขอบเขตที่ตรวจได้เท่านั้น",
              "Evaluate on the selection split before using the locked holdout. Results apply only within the recorded scope.",
            )}
          </p>
          <a href={href(ctx, "lab")}>{t("เปิดการทดลอง", "Open experiments")}</a>
          <Records ctx={ctx} kinds={["candidate", "evaluation"]} />
        </>
      )}
      {tab === "releases" && (
        <>
          <div className="card stack tight">
            <h2>{t("รุ่นสำหรับงานใหม่", "Release for new jobs")}</h2>
            <strong data-testid="active-release">
              {ctx.active ?? t("รุ่นเริ่มต้น", "Base release")}
            </strong>
            <details>
              <summary>
                {t("รุ่นที่ผูกกับงานล่าสุด", "Recent jobs and pinned releases")}
              </summary>
              {ctx.jobs.slice(0, 15).map((j) => (
                <div className="divider" key={j.job_id}>
                  <a href={"#jobs/" + path(j.job_id)}>{name(j)}</a>
                  <p>
                    <code>
                      {j.snapshot?.release ??
                        j.release_id ??
                        j.release_digest ??
                        t("รุ่นเริ่มต้น", "Base release")}
                    </code>
                  </p>
                </div>
              ))}
            </details>
          </div>
          <Records ctx={ctx} kinds={["release"]} />
        </>
      )}
      {tab === "research" && (
        <>
          {jobs.data && <Create kind="research" ctx={ctx} />}
          <Records ctx={ctx} kinds={["research"]} />
          <a href="#new">
            {t(
              "ขอทำซ้ำเป็นงานใหม่ในพื้นที่แยก",
              "Request reproduction in a separate workspace",
            )}
          </a>
        </>
      )}
      {tab === "training" && (
        <>
          <p className="notice info">
            {t(
              "ต้องมีสิทธิ์ใช้ข้อมูลและระบบฝึกที่ผ่านการรับรอง การเตรียมชุดข้อมูลไม่เรียกใช้ GPU หรือดาวน์โหลดโมเดล",
              "Training requires data authorization and an approved backend. Preparing an export does not start a GPU job or download weights.",
            )}
          </p>
          {jobs.data && <Create ctx={ctx} kind="export" />}
          <Records ctx={ctx} kinds={["export"]} />
          <Create kind="training" ctx={ctx} />
          <Records ctx={ctx} kinds={["training"]} />
        </>
      )}
    </>
  );
}
export function Lab({
  tab,
  requested,
  source,
}: {
  tab: Section;
  requested?: string;
  source?: string;
}) {
  const t = useText(),
    work = useRemote("/workspaces");
  const project = requested || sessionStorage.getItem("lab-project") || "";
  const current = work.items.find((w) => w.workspace_id === project);
  useEffect(() => {
    if (current) sessionStorage.setItem("lab-project", current.workspace_id);
  }, [current?.workspace_id]);
  return (
    <>
      <div className="spread">
        <h1>{codingOnly&&tab==="lab"?t("ทักษะ","Skills"):sections[tab]}</h1>
        <button onClick={refresh}>
          <RefreshCw size={15} />
          {t("รีเฟรช", "Refresh")}
        </button>
      </div>
      <div className="lab-menu">
        {(Object.keys(sections) as Section[]).filter(k=>!codingOnly||["lab","memory"].includes(k)).map((key) => (
          <a
            key={key}
            aria-current={key === tab ? "page" : undefined}
            href={current ? href({ project, source }, key) : "#" + key}
          >
            {codingOnly&&key==="lab"?t("ทักษะ","Skills"):sections[key]}
          </a>
        ))}
      </div>
      <Load source={work} />
      {work.data && (
        <label>
          {t("โครงการและพื้นที่ทำงาน", "Project workspace")}
          <select
            data-testid="project"
            value={current?.workspace_id || ""}
            onChange={(e) => (location.hash = tab + "/" + path(e.target.value))}
          >
            <option value="" disabled>
              {t("เลือกโครงการ", "Choose project")}
            </option>
            {work.items.map((w) => (
              <option key={w.workspace_id} value={w.workspace_id}>
                {w.name} · {w.target_id.slice(0, 8)}
              </option>
            ))}
          </select>
        </label>
      )}
      {current ? (
        <Workspace project={project} tab={tab} source={source} />
      ) : (
        work.data && (
          <div className="empty">
            <BookOpenCheck />
            {t(
              "เลือกพื้นที่ทำงานเพื่อดูข้อมูลโครงการ",
              "Select a workspace to inspect project records.",
            )}
          </div>
        )
      )}
    </>
  );
}
