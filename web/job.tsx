import {codingOnly} from "./api.tsx";
import React, { useState } from "react";
import {
  Download,
  FileText,
  ChevronLeft,
  Send,
  Square,
  Clock,
} from "lucide-react";
import {
  Load,
  Raw,
  Empty,
  Badge,
  Problem,
  useText,
  useAction,
  useRemote,
  useStream,
  endpoint,
  path,
  call,
  type Row,
} from "./api.tsx";

function JobStatusNotice({state}: {state: 'offline' | 'noEvidence' | 'cancelPending'}) {
  const t = useText();
  const copy = {
    offline: t("เครื่องทำงานขาดการเชื่อมต่อ ยังดูประวัติได้ รอให้เครื่องเชื่อมต่ออีกครั้งโดยไม่ต้องส่งงานซ้ำ", "The workspace is offline. You can still read its history. Wait for reconnection without resubmitting."),
    noEvidence: t("ยังไม่มีผลทดสอบที่ยืนยันได้ ตรวจสถานะอีกครั้งได้โดยไม่ต้องส่งงานใหม่", "No verified test results yet. Refresh to check again without resubmitting."),
    cancelPending: t("รับคำขอยกเลิกแล้ว ระบบจะไม่เริ่มงานใหม่และกำลังรอยืนยันการหยุด", "Cancellation requested. New work is blocked until the stop is confirmed.")
  };
  return <section className="notice warn">
    <p role="status">{copy[state]}</p>
    <button type="button" onClick={() => window.dispatchEvent(new Event("sync-data"))}>{t("ตรวจสถานะอีกครั้ง", "Refresh status")}</button>
  </section>;
}

function Artifact({ item }: { item: Row }) {
  const t = useText();
  const url = endpoint + "/artifacts/" + path(item.artifact_id) + "/content";
  const [text, setText] = useState<string>(),
    [error, setError] = useState<unknown>();
  const [busy, setBusy] = useState(false);
  const preview = async () => {
    setBusy(true);
    setError(undefined);
    try {
      const res = await fetch(url, { cache: "no-store" });
      if (!res.ok || !res.body) throw new Error();
      const reader = res.body.getReader(),
        decoder = new TextDecoder();
      let content = "";
      try {
        while (content.length <= 48000) {
          const { done, value } = await reader.read();
          if (done) {
            content += decoder.decode();
            break;
          }
          content += decoder.decode(value, { stream: true });
        }
        setText(content);
      } finally {
        void reader.cancel().catch(() => {});
      }
    } catch (e) {
      setError(e);
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className="divider stack tight">
      <div className="spread">
        <div className="row tight">
          <FileText size={16} />
          <strong>{item.name}</strong>
          <small>{item.size ?? item.size_bytes} B</small>
        </div>
        <div className="row">
          {(!item.mime_type || /text|json|diff|patch/.test(item.mime_type)) && (
            <button
              data-testid="preview"
              disabled={busy}
              onClick={() =>
                text === undefined ? void preview() : setText(undefined)
              }
            >
              {text === undefined ? t("เปิดดู", "Preview") : t("ซ่อน", "Hide")}
            </button>
          )}
          <a className="button" href={url} download={item.name}>
            <Download size={16} />
            {t("ดาวน์โหลด", "Download")}
          </a>
        </div>
      </div>
      <Problem error={error} />
      {text !== undefined && (
        <>
          <pre data-testid="content">{text.slice(0, 48000)}</pre>
          {text.length > 48000 && (
            <small>
              {t(
                "แสดงเฉพาะส่วนต้น ดาวน์โหลดเพื่อดูทั้งหมด",
                "Preview truncated. Download for the full file.",
              )}
            </small>
          )}
        </>
      )}
      <Raw data={item} title={t("ที่มาและค่าแฮช", "Source and hash")} />
    </div>
  );
}
function exportFile(name: string, data: Row) {
  const url = URL.createObjectURL(
    new Blob([JSON.stringify(data, null, 2)], { type: "application/json" }),
  );
  const a = document.createElement("a");
  a.href = url;
  a.download = name + ".json";
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 10000);
}
function Operations({ operations }: { operations: Row[] }) {
  const t = useText();
  const [count, show] = useState(40);
  if (!operations.length)
    return (
      <Empty>{t("ยังไม่มีผลจากเครื่องทำงาน", "No runner receipts yet.")}</Empty>
    );
  return (
    <div className="stack tight">
      <p className="minor">
        {t(
          "ตรวจผลทดสอบจากหลักฐานที่บันทึกไว้เท่านั้น การส่งคำสั่งสำเร็จไม่ได้ยืนยันผลทดสอบ",
          "Check recorded test evidence. A dispatched command does not confirm a test result.",
        )}
      </p>
      {operations
        .slice(-count)
        .reverse()
        .map((r, i) => {
          const value = r.result?.value ?? r.result;
          const code = value?.exit_code ?? r.exit_code;
          return (
            <div className="divider" key={r.operation_id || r.id || i}>
              <div className="spread">
                <code>
                  {r.tool || r.op?.tool || r.slot || r.operation_id || r.id}
                </code>
                <Badge value={r.outcome || r.state || r.status} />
              </div>
              {typeof code === "number" && (
                <span className="tag">exit {code}</span>
              )}
              <Raw data={r} title={t("คำสั่งและผลลัพธ์", "Command and receipt")} />
            </div>
          );
        })}
      {count < operations.length && (
        <button onClick={() => show(count + 40)}>
          {t("ดูเพิ่มเติม", "Show more")}
        </button>
      )}
    </div>
  );
}
export function Job({ id }: { id: string }) {
  const t = useText(),
    route = "/jobs/" + id;
  const source = useRemote(route, 3000),
    ops = useRemote(route + "/operations", 4000),
    targets = useRemote("/targets", 4000);
  const stream = useStream(route);
  const [tab, switchTab] = useState(0),
    [message, set] = useState("");
  const { act, busy, error, receipt } = useAction();
  const [exportError, fail] = useState<unknown>();
  const attest = useAction();
  const j = source.data;
  if (!j) return <Load source={source} />;
  const target = targets.items.find((x) => x.target_id === j.target_id);
  const tasks: Row[] = j.tasks || [],
    artifacts: Row[] = j.artifacts || [],
    decisions: Row[] = j.decisions || [];
  const closed = /^(completed|succeeded|failed|cancelled|canceled)$/.test(
    j.state,
  );
  const terminal = stream.events.findLast((e) =>
    ["job.completed", "job.cancelled", "job.failed"].includes(e.type),
  );
  const start = Date.parse(j.created_at),
    end = closed
      ? Date.parse(
          j.completed_at ||
            j.finished_at ||
            terminal?.occurred_at ||
            j.updated_at,
        )
      : Date.now();
  const elapsed = Math.floor((end - start) / 1000);
  const download = async () => {
    fail(undefined);
    try {
      const events: Row[] = [];
      let seq = 0;
      while (seq < Number(j.latest_event_seq)) {
        const page = await call(route + "/events?format=json&after_seq=" + seq);
        const next = page.items?.at(-1)?.seq;
        if (!next || next <= seq) throw new Error();
        events.push(
          ...page.items.filter((event: Row) => event.seq <= j.latest_event_seq),
        );
        seq = next;
      }
      const operations: Row[] = [];
      let cursor = "";
      do {
        const page = await call(
          route + "/operations?limit=500&cursor=" + path(cursor),
        );
        operations.push(...page.items);
        cursor = page.next_cursor;
      } while (cursor);
      exportFile("agent-team-" + id, {
        snapshot: j,
        events,
        operations,
        exported_at: new Date().toISOString(),
      });
    } catch (e) {
      fail(e);
    }
  };
  return (
    <>
      <div className="spread">
        <a href="#home" className="button">
          <ChevronLeft size={17} />
          {t("ภาพรวมงาน", "Overview")}
        </a>
        <button onClick={() => void download()}>
          <Download size={16} />
          {t("ส่งออกหลักฐาน", "Export evidence")}
        </button>
      </div>
      <Problem error={exportError} />
      <section className="card stack">
        <div className="spread">
          <div className="row">
            <span role="status">
              <Badge value={j.state} />
            </span>
            <span className="tag">{j.preset_id}</span>
            {Number.isFinite(elapsed) && elapsed >= 0 && (
              <small>
                <Clock size={14} /> {Math.floor(elapsed / 60)}m {elapsed % 60}s
              </small>
            )}
          </div>
          {!closed && (
            <button
              data-testid="cancel"
              className="danger"
              disabled={busy || j.state === "cancelling"}
              onClick={() => void act(route + "/cancel", {})}
            >
              <Square size={14} />
              {t("ขอยกเลิก", "Request cancellation")}
            </button>
          )}
        </div>
        <h1 data-testid="goal">{j.goal}</h1>
        <div className="guide-start" data-testid="job-guide">
          <strong>{closed ? t("ตรวจผลงานก่อนนำไปใช้","Review before using the result"):t("ติดตามงานนี้","Follow this job")}</strong>
          <p>{closed ? t("ดูผลตรวจและไฟล์ที่เปลี่ยน หากไม่มีผลทดสอบให้ถือว่ายังไม่ได้ยืนยัน","Review checks and changed files. Missing test results are unverified.") : t("เปิดดูความคืบหน้าได้โดยไม่ต้องส่งงานใหม่ หากเครื่องหลุด ให้กลับมาที่หน้าเดิม","Track progress without resubmitting. Return to this page after reconnecting.")}</p>
          <div className="row">{[t("ดูแผน","View plan"),t("ดูผลทดสอบ","See checks"),t("ดูไฟล์ที่เปลี่ยน","See changes")].map((label,k)=><button key={k} type="button" data-testid={"guide-"+k} onClick={()=>{const i=[0,2,3][k];switchTab(i);document.querySelector<HTMLElement>('[data-testid="tab-'+i+'"]')?.focus()}}>{label}</button>)}</div>
        </div>
        <div className="row">
          <code>
            {target?.name || j.workspace_id} ·{" "}
            {target?.os?.family || j.target_id} {target?.os?.architecture}
          </code>
          <Badge
            value={target ? (target.online ? "online" : "offline") : "unknown"}
          />
          <span className={"tag " + (j.provider === "fixture" ? "warn" : "")}>
            {j.mode === "pi-loopback"
              ? "SYNTHETIC_DEMO · Pi"
              : j.provider === "fixture"
                ? "fixture"
                : j.provider}{" "}
            · {j.model_profile_id}
          </span>
        </div>
        <div className="row tight">
          <small>
            {t("รุ่นที่ผูกไว้", "Pinned release")} ·{" "}
            <code data-testid="pinned">
              {j.snapshot?.release ??
                (j.snapshot ? t("รุ่นเริ่มต้น", "Base release") : "—")}
            </code>
          </small>
          <small>
            {t("นโยบายโมเดล", "Model policy")} · {j.model_policy_id || "—"}
          </small>
        </div>
        {j.graph && (
          <small>
            {t("รอบที่แก้ไข", "Repairs")} · {j.round} / {j.graph.repairs} ·{" "}
            {t("จำนวนขั้นตอนสูงสุด", "Step limit")} {j.graph.max_steps}
          </small>
        )}
        {j.state === "completed" && j.verdict?.result === "PASS" && (
          <p className="notice ok">
            {t(
              "งานเสร็จและมีหลักฐานตามเกณฑ์ที่กำหนด",
              "Completed with evidence for the declared checks.",
            )}
          </p>
        )}
        {j.state === "completed" && (
          <div className="row">
            <a
              data-testid="derive"
              className="button"
              href={"#lab/" + path(j.workspace_id) + "/" + id}
            >
              {t("สร้างทักษะจากงาน", "Derive a skill")}
            </a>
            <a
              className="button"
              href={"#memory/" + path(j.workspace_id) + "/" + id}
            >
              {t("บันทึกความจำ", "Add memory")}
            </a>
            {!codingOnly && <a
              className="button"
              href={"#research/" + path(j.workspace_id) + "/" + id}
            >
              {t("อ้างอิงหลักฐาน", "Cite evidence")}
            </a>}
          </div>
        )}
        {j.cancel_requested && (j.state === "cancelled" ?
          <p role="status" className="notice warn">{t("ยืนยันการยกเลิกหลังตรวจสอบผลของงานที่เริ่มแล้ว", "Cancellation confirmed after reconciliation.")}</p>
          : !closed && <JobStatusNotice state="cancelPending" />)}
        {!closed &&
          (j.state === "blocked_runner" ||
            target?.online === false ||
            j.state === "reconciling") && (
            <div className="stack tight">
              {!j.cancel_requested && (target?.online === false ? <JobStatusNotice state="offline" /> :
                <p>{t("กำลังตรวจสอบผลจากเครื่อง กรุณารอก่อนส่งงานซ้ำ", "Wait for runner reconciliation before retrying.")}</p>)}
              {ops.items
                .filter(
                  (o) =>
                    ![
                      "completed",
                      "failed",
                      "cancelled",
                      "not_accepted",
                    ].includes(o.outcome),
                )
                .map((o) => (
                  <div key={o.operation_id}>
                    <code>
                      {o.tool} · {o.operation_id}
                    </code>{" "}
                    <Badge value={o.outcome || "outcome_unknown"} />
                  </div>
                ))}
            </div>
          )}
        {j.state === "blocked_runner" && (
          <p className="notice warn">
            {t(
              "รอเครื่องเดิมกลับมาเชื่อมต่อ งานยังไม่ถูกย้ายไปเครื่องอื่น",
              "Waiting for the bound runner to reconnect. This job stays on the original machine.",
            )}
          </p>
        )}
        {(j.state === "blocked_model" || j.state === "blocked_resource") && (
          <p className="notice warn">
            {t(
              "รอโมเดลหรือทรัพยากร ตรวจสอบหน้าสถานะบริการ",
              "Waiting for a model or resources. Check Diagnostics.",
            )}
          </p>
        )}
        {/cancel(l)?ing|reconciling/.test(j.state) && (
          <p className="notice warn">
            {t(
              "ยังไม่ยืนยันว่ากระบวนการหยุดแล้ว โปรดรอผลจากเครื่อง",
              "Process termination is unconfirmed. Waiting for the runner receipt.",
            )}
          </p>
        )}
        {j.error && <Raw data={j.error} title={t("สาเหตุ", "Reason")} />}
        {j.state === "awaiting_decision" && j.verdict?.checks && (
          <div className="stack tight">
            {j.verdict.checks
              .filter(
                (v: Row) =>
                  v.result === "NOT_RUN" &&
                  j.acceptance.includes(v.name) &&
                  !/^((tool|artifact):|tests$|diff$)/.test(v.name),
              )
              .map((v: Row, i: number) => (
                <form
                  key={i}
                  className="stack tight"
                  onSubmit={(e) => {
                    e.preventDefault();
                    void attest.act("/lab", {
                      project_id: j.workspace_id,
                      kind: "job",
                      action: "attest",
                      id,
                      revision: j.revision,
                      data: { name: v.name },
                    });
                  }}
                >
                  <label className="check">
                    <input type="checkbox" required />
                    {t(
                      "ฉันตรวจหลักฐานฉบับนี้แล้วและยืนยันว่า",
                      "I reviewed this artifact revision and attest to",
                    )}{" "}
                    {v.name}
                  </label>
                  <button disabled={attest.busy}>
                    {t("บันทึกผลตรวจรับ", "Record owner check")}
                  </button>
                </form>
              ))}
            <Problem error={attest.error} />
            {attest.receipt && (
              <p role="status">
                {t(
                  "บันทึกแล้ว เลือกลองอีกครั้งเพื่อตรวจหลักฐานใหม่",
                  "Recorded. Choose Retry to re-evaluate the evidence.",
                )}
              </p>
            )}
          </div>
        )}
        {decisions
          .filter((d) => d.state === "pending" || d.state === "open")
          .map((d) => (
            <div className="notice warn stack tight" key={d.decision_id}>
              <h3>{t("รอการตัดสินใจ", "Decision required")}</h3>
              <pre>{JSON.stringify(d.proposal, null, 2)}</pre>
              <div className="row">
                {(d.actions || ["retry", "cancel"]).map((action: string) => (
                  <button
                    key={action}
                    disabled={busy}
                    onClick={() =>
                      void act(route + "/decisions/" + path(d.decision_id), {
                        action,
                        expected_revision: d.revision,
                      })
                    }
                  >
                    {action === "retry"
                      ? t("ลองอีกครั้ง", "Retry")
                      : action === "cancel"
                        ? t("ยกเลิก", "Cancel")
                        : action}
                  </button>
                ))}
              </div>
            </div>
          ))}
        {!closed && (
          <form
            className="row"
            onSubmit={(e) => {
              e.preventDefault();
              void act(route + "/messages", { content: message }, "POST", () =>
                set(""),
              );
            }}
          >
            <input
              name="message"
              aria-label={t("คำสั่งเพิ่มเติม", "Steering message")}
              className="grow"
              placeholder={t("เพิ่มคำสั่งในงานเดิม…", "Steer this job…")}
              value={message}
              onChange={(e) => set(e.target.value)}
              required
            />
            <button disabled={busy || !message.trim()}>
              <Send size={16} />
              {t("ส่ง", "Send")}
            </button>
          </form>
        )}
        <Problem error={error} />
        {receipt && (
          <Raw
            data={receipt}
            title={t(
              "ระบบรับคำขอแล้ว ดูรายละเอียด",
              "Request received. View receipt",
            )}
          />
        )}
      </section>
      <section className="card stack">
        <div className="spread">
          <div className="tabs">
            {[
              t("แผนงาน", "Plan"),
              t("เหตุการณ์", "Events"),
              t("ผลการทดสอบ", "Tests"),
              t("ไฟล์และการแก้ไข", "Changes & files"),
              t("ข้อมูลอ้างอิง", "Details"),
            ].map((label, i) => (
              <button
                key={i}
                data-testid={"tab-" + i}
                aria-pressed={tab === i}
                onClick={() => switchTab(i)}
              >
                {label}
              </button>
            ))}
          </div>
          <small role="status" data-stream={stream.state}>
            {stream.state === "live"
              ? t("รับเหตุการณ์สด", "Live events")
              : stream.state === "pruned"
                ? t(
                    "ประวัติถูกตัด ดูสถานะล่าสุด",
                    "History pruned. Showing current state.",
                  )
                : t("กำลังเชื่อมต่อ…", "Connecting…")}
          </small>
        </div>
        {tab === 0 && j.acceptance?.length > 0 && (
          <div>
            <h3>{t("เกณฑ์ตรวจรับ", "Acceptance criteria")}</h3>
            <ul>
              {j.acceptance.map((name: string, i: number) => (
                <li key={i}>{name}</li>
              ))}
            </ul>
          </div>
        )}
        {tab === 2 && j.verdict && (
          <div className="stack tight">
            <h3>{t("ผลตรวจรับตามหลักฐาน", "Acceptance checks")}</h3>
            {j.verdict.checks.map((v: Row, i: number) => (
              <div key={i} className="spread">
                <code>{v.name}</code>
                <Badge value={v.result} />
              </div>
            ))}
          </div>
        )}
        {tab === 4 && (
          <>
            <Raw
              data={{
                release: j.snapshot,
                preset_version: j.preset_version_id,
                graph: j.graph,
                policy: j.model_policy_snapshot_id,
              }}
              title={t(
                "รุ่น ทีม และนโยบายที่ผูกไว้",
                "Pinned release, preset and policy",
              )}
            />
            <h3>{t("การเลือกโมเดลแต่ละขั้นตอน", "Model routes by step")}</h3>
            {j.routes?.length ? (
              j.routes.map((route: Row) => (
                <Raw
                  key={route.id}
                  data={route}
                  title={
                    route.role +
                    " · " +
                    route.profile +
                    " · " +
                    new Date(route.admitted_at).toLocaleString()
                  }
                />
              ))
            ) : (
              <small>
                {t("ยังไม่มีการบันทึกการเรียกโมเดล", "No model calls recorded.")}
              </small>
            )}
          </>
        )}
        {tab === 0 && (
          <>
            {tasks.length ? (
              <>
                <progress
                  aria-label={t("งานย่อยเสร็จแล้ว", "Completed tasks")}
                  max={tasks.length}
                  value={
                    tasks.filter((r) => /^(completed|succeeded)$/.test(r.state))
                      .length
                  }
                />
                {tasks.map((task, i) => (
                  <div key={task.task_id} className="divider">
                    <div className="spread">
                      <strong>
                        {i + 1}. {task.role}
                      </strong>
                      <Badge value={task.state} />
                    </div>
                    {task.depends_on?.length > 0 && (
                      <small>
                        {t("ต่อจาก", "After")}{" "}
                        {task.depends_on
                          .map(
                            (dep: string) =>
                              tasks.find((r) => r.task_id === dep)?.role || dep,
                          )
                          .join(", ")}
                      </small>
                    )}
                    {task.answer && <p>{String(task.answer).slice(0, 500)}</p>}
                    <Raw data={task} />
                  </div>
                ))}
              </>
            ) : (
              <Empty>{t("ยังไม่ได้รับแผนงาน", "Waiting for a plan.")}</Empty>
            )}
          </>
        )}
        {tab === 1 && (
          <>
            <small>
              {t(
                "แสดง 120 เหตุการณ์ล่าสุด ส่งออกหลักฐานเพื่อดูประวัติที่เก็บไว้",
                "Latest 120 events. Export evidence for retained history.",
              )}
            </small>
            {!stream.events.length && <Empty />}
            {stream.events
              .slice()
              .reverse()
              .map((e) => (
                <details className="divider" key={e.seq} data-seq={e.seq}>
                  <summary>
                    #{e.seq} · {e.type}{" "}
                    <small>
                      {e.occurred_at &&
                        new Date(e.occurred_at).toLocaleTimeString()}
                    </small>
                  </summary>
                  <pre>{JSON.stringify(e.payload, null, 2)}</pre>
                </details>
              ))}
          </>
        )}
        {tab === 2 && (
          <>
            <div className="spread">
              <h3>{t("ผลตรวจรวม", "Combined verification")}</h3>
              <Badge value={j.verification?.result || "NOT_RUN"} />
            </div>
            {!j.verification && !j.verdict && !j.cancel_requested && target?.online !== false && <JobStatusNotice state="noEvidence" />}
            {j.verification && (
              <Raw
                data={j.verification}
                title={t("อ้างอิงคำสั่ง", "Verification operation")}
              />
            )}
            <Load source={ops} />
            {ops.data && <Operations operations={ops.items} />}
          </>
        )}
        {tab === 3 && (
          <>
            {artifacts.length ? (
              artifacts.map((a) => <Artifact item={a} key={a.artifact_id} />)
            ) : (
              <Empty>{t("ยังไม่มีไฟล์หลักฐาน", "No evidence files yet.")}</Empty>
            )}
          </>
        )}
        {tab === 4 && (
          <>
            <code>
              {j.job_id} · {j.session_id}
            </code>
            <Raw data={j} />
          </>
        )}
      </section>
    </>
  );
}
