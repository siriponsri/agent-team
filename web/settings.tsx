import {codingOnly} from "./api.tsx";
import React, { useState } from "react";
import { Monitor, Plus, Search } from "lucide-react";
import {
  useText,
  useRemote,
  useAction,
  path,
  Problem,
  Raw,
  Empty,
  Load,
  Badge,
  type Row,
} from "./api.tsx";

function Status({ action }: { action: ReturnType<typeof useAction> }) {
  const t = useText();
  return (
    <div role="status">
      {action.busy && t("กำลังส่ง…", "Sending…")}
      <Problem error={action.error} />
      {action.receipt && (
        <>
          <Badge
            value={
              action.receipt.result ||
              action.receipt.state ||
              t("ได้รับคำตอบ", "Response received")
            }
          />
          <Raw
            data={action.receipt}
            title={t("ผลคำขอล่าสุด", "Latest response")}
          />
        </>
      )}
    </div>
  );
}
function Device({ device: d }: { device: Row }) {
  const t = useText(),
    action = useAction(),
    [confirm, setConfirm] = useState(false);
  const url = "/admin/targets/" + path(d.target_id) + "/";
  const mutate = (op: string, extra: Row = {}) =>
    void action.act(url + op, { expected_revision: d.revision, ...extra });
  const rotation = action.receipt?.rotation_id;
  const rotationStatus = useRemote(
    rotation ? url + "credential-rotations/" + path(rotation) : "",
    4000,
  );
  return (
    <section className="card stack">
      <div className="spread">
        <h2>
          <Monitor size={19} /> {d.os?.family || d.target_id}{" "}
          {d.os?.architecture}
        </h2>
        <div className="row">
          <Badge value={d.online ? "online" : "offline"} />
          <Badge value={d.state} />
        </div>
      </div>
      <code>{d.target_id}</code>
      <div className="row tight">
        {(d.capabilities || []).map((tool: string) => (
          <span key={tool} className="tag">
            {tool}
          </span>
        ))}
      </div>
      <small>
        {t(
          "เครื่องมือตามประกาศของเครื่อง · โปรไฟล์",
          "Runner-advertised tools · Profiles",
        )}{" "}
        · {d.isolation_profiles?.join(", ") || "—"}
      </small>
      <Raw
        data={d}
        title={t("สิทธิ์ เครื่องมือ และการเชื่อมต่อ", "Grants, tools and connectivity")}
      />
      {d.state !== "revoked" && (
        <div className="row">
          <button
            disabled={action.busy}
            onClick={() => mutate("drain", { mode: "finish_active" })}
          >
            {t("รอจบงานเดิม", "Drain")}
          </button>
          <button
            disabled={action.busy}
            onClick={() => mutate("drain", { mode: "cancel_active" })}
          >
            {t("หยุดรับและขอยกเลิกงาน", "Drain and cancel")}
          </button>
          <button disabled={action.busy} onClick={() => mutate("resume")}>
            {t("เปิดรับงาน", "Resume")}
          </button>
          <button
            disabled={action.busy}
            onClick={() => mutate("credential-rotations")}
          >
            {t("หมุนเวียนรหัส", "Rotate credential")}
          </button>
          <button
            disabled={action.busy}
            className="danger"
            onClick={() => setConfirm(true)}
          >
            {t("ถอนสิทธิ์", "Revoke")}
          </button>
        </div>
      )}
      {confirm && (
        <div className="notice warn stack">
          {t(
            "การถอนสิทธิ์ไม่ยืนยันว่ากระบวนการเดิมหยุดแล้ว ตรวจสอบงานที่ค้างก่อนดำเนินการ",
            "Revocation cannot confirm that a process has stopped. Check outstanding operations first.",
          )}
          <div className="row">
            <button
              className="danger"
              onClick={() => {
                mutate("revoke");
                setConfirm(false);
              }}
            >
              {t("ยืนยันถอนสิทธิ์", "Confirm revocation")}
            </button>
            <button onClick={() => setConfirm(false)}>
              {t("กลับ", "Back")}
            </button>
          </div>
        </div>
      )}
      <Status action={action} />
      {rotation && (
        <>
          <Load source={rotationStatus} />
          {rotationStatus.data && <Badge value={rotationStatus.data.state} />}
        </>
      )}
    </section>
  );
}
function Workspace({ item: w }: { item: Row }) {
  const t = useText(),
    rename = useAction();
  return (
    <div className="divider">
      <strong>{w.name || w.workspace_id}</strong>
      <p>
        <code>
          {w.workspace_id} → {w.target_id}
        </code>
      </p>
      <Raw data={w} />
      <details>
        <summary>{t("เปลี่ยนชื่อพื้นที่ทำงาน", "Rename workspace")}</summary>
        <form
          className="row"
          onSubmit={(e) => {
            e.preventDefault();
            void rename.act(
              "/workspaces/" + path(w.workspace_id),
              {
                name: new FormData(e.currentTarget).get("name"),
                expected_revision: w.revision,
              },
              "PATCH",
            );
          }}
        >
          <input
            aria-label={t("ชื่อใหม่", "New name")}
            className="grow"
            required
            maxLength={128}
            name="name"
            defaultValue={w.name}
          />
          <button disabled={rename.busy}>{t("บันทึก", "Save")}</button>
        </form>
        <Status action={rename} />
      </details>
    </div>
  );
}
export function Targets() {
  const t = useText(),
    devices = useRemote("/targets", 4000),
    work = useRemote("/workspaces", 4000),
    pair = useAction();
  return (
    <>
      <div className="spread">
        <h1>{t("เครื่องทำงาน", "Targets")}</h1>
        <button
          className="primary"
          disabled={pair.busy || !!pair.receipt}
          onClick={() => void pair.act("/runner-enrollments", {})}
        >
          <Plus size={16} />
          {t("จับคู่เครื่อง", "Pair target")}
        </button>
      </div>
      <Problem error={pair.error} />
      {pair.receipt && (
        <section className="card stack">
          <h2>{t("รหัสใช้ครั้งเดียว", "One-time enrollment")}</h2>
          <p>
            {t(
              "ใช้รหัสนี้กับตัวรันบนเครื่องที่เลือกเท่านั้น ห้ามส่งต่อหรือแนบในบันทึกงาน",
              "Use only with the runner on the selected device. Keep it out of logs and messages.",
            )}
          </p>
          <pre>{JSON.stringify(pair.receipt, null, 2)}</pre>
          <button onClick={pair.clear}>{t("ซ่อนรหัส", "Dismiss code")}</button>
        </section>
      )}
      <Load source={devices} />
      {devices.data && !devices.items.length && (
        <Empty>
          {t(
            "ยังไม่มีเครื่อง จับคู่ตัวรันเพื่อเริ่มต้น",
            "Pair the first runner to get started.",
          )}
        </Empty>
      )}
      {devices.items.map((d) => (
        <Device key={d.target_id} device={d} />
      ))}
      <section className="card stack">
        <h2>{t("พื้นที่ทำงานที่ผูกไว้", "Workspace bindings")}</h2>
        <Load source={work} />
        {work.data && !work.items.length && <Empty />}
        {work.items.map((w) => (
          <Workspace key={w.workspace_id} item={w} />
        ))}
      </section>
    </>
  );
}
const roles = [
  "main",
  "planner",
  "frontend",
  "backend",
  "reviewer",
  "reporter",
];
function Preset({ item: p }: { item?: Row }) {
  const t = useText(),
    action = useAction();
  const url = "/admin/presets" + (p ? "/" + path(p.preset_id) : "");
  const current = p?.versions.at(-1);
  return (
    <section className="card stack">
      <div className="spread">
        <h2>{p?.name || t("สร้างรูปแบบทีม", "Create a team preset")}</h2>
        {p && !p.archived && (
          <button
            disabled={action.busy}
            onClick={() =>
              void action.act(url, { expected_revision: p.revision }, "DELETE")
            }
          >
            {t("เก็บเข้าคลัง", "Archive")}
          </button>
        )}
      </div>
      {p?.archived && <p>{t("เก็บเข้าคลังแล้ว", "Archived")}</p>}
      {!p?.archived && (
        <details>
          <summary>{t("สร้างฉบับร่าง", "New draft")}</summary>
          <form
            className="stack"
            onSubmit={(e) => {
              e.preventDefault();
              const f = new FormData(e.currentTarget);
              void action.act(
                url,
                {
                  name: f.get("name"),
                  roles: f.getAll("roles"),
                  expected_revision: p?.revision,
                },
                p ? "PATCH" : "POST",
              );
            }}
          >
            <label>
              {t("ชื่อรูปแบบทีม", "Preset name")}
              <input name="name" required defaultValue={current?.name} />
            </label>
            <p className="minor">
              {t(
                "เริ่มด้วย main และจบด้วย reporter เสมอ งาน frontend หรือ backend ต้องมี reviewer",
                "Start with main and finish with reporter. Frontend and backend work require a reviewer.",
              )}
            </p>
            <div className="row">
              {roles.map((role) => (
                <label className="check" key={role}>
                  <input
                    type="checkbox"
                    value={role}
                    name="roles"
                    defaultChecked={current?.roles.includes(role) ?? true}
                  />
                  {role}
                </label>
              ))}
            </div>
            <button disabled={action.busy}>
              {t("บันทึกฉบับร่าง", "Save draft")}
            </button>
          </form>
        </details>
      )}
      {p?.versions.map((v: Row, i: number) => (
        <div key={v.version_id} className="divider stack tight">
          <div className="spread">
            <strong>
              v{i + 1} · {v.name}
            </strong>
            {v.version_id === p.published_version_id ? (
              <span className="badge ok">{t("เผยแพร่แล้ว", "Published")}</span>
            ) : (
              !p.archived && (
                <button
                  disabled={action.busy}
                  onClick={() =>
                    void action.act(url + "/publish", {
                      version_id: v.version_id,
                      expected_revision: p.revision,
                    })
                  }
                >
                  {t("เผยแพร่", "Publish")}
                </button>
              )
            )}
          </div>
          <code>{v.roles.join(" → ")}</code>
          <Raw data={v} />
        </div>
      ))}
      <Status action={action} />
    </section>
  );
}
export function Presets() {
  const t = useText(),
    data = useRemote("/admin/presets");
  return (
    <>
      <h1>{t("รูปแบบทีม", "Team presets")}</h1>
      <Preset />
      <Load source={data} />
      {data.items.map((p) => (
        <Preset key={p.preset_id} item={p} />
      ))}
    </>
  );
}
function Profile({ item: p }: { item: Row }) {
  const t = useText(),
    action = useAction();
  const url = "/admin/model-profiles/" + path(p.profile_id);
  return (
    <section className="card stack tight">
      <div className="spread">
        <h2>{p.profile_id}</h2>
        <Badge value={p.qualification} />
      </div>
      <code>{p.model}</code>
      <dl className="readings">
        {[
          [t("ไฟล์โมเดล", "Artifact"), p.artifact_digest?.slice(0, 12)],
          [t("สภาพแวดล้อม", "Runtime"), p.runtime_qualified],
          [t("ความเหมาะสมกับงาน", "Task qualification"), p.task_qualified],
          ["QA", p.qa_qualified],
          [t("ใช้งานอยู่", "Enabled"), p.enabled],
        ].map(([label, value]) => (
          <div key={label}>
            <dt>{label}</dt>
            <dd>{value == null ? "—" : String(value)}</dd>
          </div>
        ))}
      </dl>
      <Raw data={p} />
      {p.archived ? (
        <p>{t("เก็บเข้าคลังแล้ว", "Archived")}</p>
      ) : (
        p.qualification !== "SYNTHETIC_DEMO" && (
          <div className="row">
            <button
              disabled={action.busy}
              onClick={() => void action.act(url + "/validate", {})}
            >
              {t("ตรวจข้อมูล", "Validate metadata")}
            </button>
            <button
              disabled={action.busy}
              onClick={() =>
                void action.act("/qualification-runs", {
                  profile_id: p.profile_id,
                })
              }
            >
              {t("ตรวจหลักฐานรับรอง", "Check qualification")}
            </button>
            {!p.candidate && (
              <button
                disabled={action.busy}
                onClick={() =>
                  void action.act(url + "/archive", {
                    expected_revision: p.revision,
                  })
                }
              >
                {t("เก็บเข้าคลัง", "Archive")}
              </button>
            )}
          </div>
        )
      )}
      <Status action={action} />
    </section>
  );
}
export function Models() {
  const t = useText(),
    models = useRemote("/admin/model-profiles"),
    aliases = useRemote("/admin/model-aliases"),
    register = useAction(),
    binding = useAction();
  return (
    <>
      <h1>{t("โมเดลและโปรไฟล์", "Models and profiles")}</h1>
      <div className="row">
        <a href="#reports">
          {t("ดูทรัพยากรและการจัดสรร", "Resources and admission")}
        </a>
        {!codingOnly && <a href="#training">{t("ข้อมูลฝึกและสถานะ", "Training and exports")}</a>}
      </div>
      <small>
        {t(
          "— หมายถึงยังไม่มีหลักฐาน ห้ามจัดสรรเมื่อข้อมูลเก่าหรือไม่มีงบ QA",
          "A dash indicates missing evidence. Stale telemetry or missing QA budgets block admission.",
        )}
      </small>
      <p>
        {t(
          "การลงทะเบียนไม่เปิดใช้โมเดล การรับรองต้องใช้หลักฐานจากเครื่องจริง ตรวจสถานะทรัพยากรได้ที่หน้าสถานะบริการ",
          "Registration leaves a model inactive. Qualification requires evidence from the host. Check Diagnostics for current resources.",
        )}
      </p>
      <section className="card stack">
        <details>
          <summary>{t("ลงทะเบียนโปรไฟล์ใหม่", "Register a profile")}</summary>
          <form
            className="stack"
            onSubmit={(e) => {
              e.preventDefault();
              void register.act(
                "/admin/model-profiles",
                Object.fromEntries(new FormData(e.currentTarget)),
              );
            }}
          >
            <div className="split">
              {[
                "profile_id",
                "model",
                "parser",
                "artifact_digest",
                "runtime_digest",
                "template_digest",
              ].map((name) => (
                <label key={name}>
                  {name}
                  <input
                    required
                    name={name}
                    {...(name.endsWith("digest")
                      ? { pattern: "[a-f0-9]{64}", placeholder: "SHA-256" }
                      : {})}
                  />
                </label>
              ))}
            </div>
            <button disabled={register.busy}>
              {t("ลงทะเบียน", "Register")}
            </button>
          </form>
        </details>
        <Status action={register} />
      </section>
      <section className="card stack">
        <h2>{t("ชื่อแทนสำหรับงานใหม่", "Aliases for new jobs")}</h2>
        <Load source={aliases} />
        <Load source={models} />
        {models.data &&
          aliases.items.map((a) => (
            <form
              className="row"
              key={a.alias + a.revision}
              onSubmit={(e) => {
                e.preventDefault();
                const id = new FormData(e.currentTarget).get("profile");
                const p = models.items.find((p) => p.profile_id === id);
                void binding.act(
                  "/admin/model-aliases/" + path(a.alias),
                  {
                    profile_id: id,
                    expected_revision: a.revision,
                    qualification_run_id: p?.qualification_run_id,
                  },
                  "PUT",
                );
              }}
            >
              <strong>{a.alias}</strong>
              <select
                className="grow"
                aria-label={a.alias}
                name="profile"
                required
                defaultValue={a.profile_id || ""}
              >
                <option value="">{t("ยังไม่กำหนด", "Unassigned")}</option>
                {models.items
                  .filter((m) => !m.archived)
                  .map((m) => (
                    <option key={m.profile_id} value={m.profile_id}>
                      {m.profile_id}
                      {m.profile_id === m.qualification
                        ? ""
                        : " · " + m.qualification}
                    </option>
                  ))}
              </select>
              <button disabled={binding.busy}>{t("ผูกชื่อ", "Bind alias")}</button>
            </form>
          ))}
        <Status action={binding} />
      </section>
      {models.items.map((p) => (
        <Profile key={p.profile_id} item={p} />
      ))}
    </>
  );
}
function Snapshot({ item: s, term }: { item: Row; term: string }) {
  const t = useText(),
    action = useAction();
  const [selected, choose] = useState<string[]>(
    s.packages.filter((p: Row) => p.enabled).map((p: Row) => p.id),
  );
  const hits = s.packages.filter((p: Row) =>
    JSON.stringify(p).toLowerCase().includes(term.toLowerCase()),
  );
  return (
    <section className="card stack">
      <div className="spread">
        <h2>
          {s.active
            ? t("ชุดปัจจุบัน", "Active snapshot")
            : t("ชุดที่บันทึกไว้", "Stored snapshot")}
        </h2>
        <span className="tag">r{s.revision}</span>
      </div>
      <code>{s.digest}</code>
      {!hits.length && <Empty />}
      {hits.map((p: Row) => (
        <div key={p.id} className="divider">
          <div className="spread">
            <label className="check">
              <input
                type="checkbox"
                checked={selected.includes(p.id)}
                disabled={
                  !["QUALIFIED_FOR_SCOPE", "BUILTIN"].includes(
                    p.compatibility_status,
                  ) && !selected.includes(p.id)
                }
                onChange={(e) =>
                  choose(
                    e.target.checked
                      ? [...selected, p.id]
                      : selected.filter((id) => id !== p.id),
                  )
                }
              />
              {p.id}
            </label>
            <div className="row tight">
              <Badge value={p.compatibility_status} />
              <Badge value={p.enabled ? "enabled" : "disabled"} />
            </div>
          </div>
          <small>
            {p.kind} · {p.placement} · {p.license}
          </small>
          {(p.lifecycle || p.qualification?.scope) && (
            <Raw
              data={{ lifecycle: p.lifecycle, scope: p.qualification?.scope }}
              title={t(
                "ขั้นการรับรองและขอบเขต",
                "Lifecycle and qualification scope",
              )}
            />
          )}
          <Raw
            data={p}
            title={t(
              "แหล่งที่มา เวอร์ชัน และสิทธิ์",
              "Source, version and permissions",
            )}
          />
        </div>
      ))}
      <button
        disabled={action.busy}
        onClick={() =>
          void action.act(
            "/admin/catalog/snapshots/" + path(s.digest) + "/activate",
            { selected_package_ids: selected, expected_revision: s.revision },
          )
        }
      >
        {t("ใช้ชุดนี้กับงานใหม่", "Activate for new jobs")} ({selected.length})
      </button>
      <Status action={action} />
    </section>
  );
}
export function Catalog() {
  const t = useText(),
    action = useAction(),
    snapshots = useRemote("/catalog/snapshots");
  const [term, search] = useState("");
  return (
    <>
      <h1>{t("คลังความสามารถ", "Capabilities")}</h1>
      <section className="card stack">
        <form
          className="stack"
          onSubmit={(e) => {
            e.preventDefault();
            void action.act(
              "/admin/catalog/imports",
              Object.fromEntries(new FormData(e.currentTarget)),
            );
          }}
        >
          <label>
            {t(
              "ค่าแฮชของชุดที่เตรียมไว้บนเซิร์ฟเวอร์",
              "Digest of a server-staged package",
            )}
            <input
              name="artifact_id"
              placeholder="SHA-256"
              pattern="[0-9a-f]{64}"
              required
            />
          </label>
          <button disabled={action.busy}>
            {t("นำเข้าและตรวจสอบ", "Import and validate")}
          </button>
        </form>
        <Status action={action} />
      </section>
      <label>
        <span>
          <Search size={16} /> {t("ค้นหาในคลัง", "Search catalog")}
        </span>
        <input
          type="search"
          value={term}
          onChange={(e) => search(e.target.value)}
        />
      </label>
      <Load source={snapshots} />
      {snapshots.data && !snapshots.items.length && <Empty />}
      {snapshots.items.map((s) => (
        <Snapshot key={s.digest + s.revision} item={s} term={term} />
      ))}
    </>
  );
}
