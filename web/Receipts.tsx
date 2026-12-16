import { useRef, useState, useEffect } from "react";
import { Search } from "lucide-react";
import { call, useText, type Row } from "./api.tsx";
import { receipt } from "./receipt.ts";
import "./receipts.css";

const norm = (s: string) =>
  s.normalize("NFKC").trim().replace(/\s+/g, " ").toLowerCase();
export default function Receipts() {
  const t = useText();
  const [query, setQuery] = useState("");
  const [list, setList] = useState<Row[]>([]);
  const [picked, pick] = useState<Row>();
  const [proof, setProof] = useState<Awaited<ReturnType<typeof receipt>>>();
  const [status, set] = useState("idle");
  const sequence = useRef(0);
  const date = (v: number | string) =>
    new Date(v).toLocaleString(t("th-TH", "en-GB"), {
      dateStyle: "medium",
      timeStyle: "medium",
    });
  function clear() {
    sequence.current++;
    pick(undefined);
    setProof(undefined);
    setList([]);
    set("idle");
  }
  useEffect(
    () => () => {
      sequence.current++;
    },
    [],
  );
  async function search() {
    clear();
    const ticket = sequence.current;
    const term = norm(query)
      .replace(/^เปิด\s*modelvoyage\s*แล้วพาไปดูงาน\s*/, "")
      .replace(/\s*รอบล่าสุด$/, "")
      .trim();
    if (!term) return;
    set("busy");
    try {
      const found = new Map<string, Row>();
      let cursor = "";
      const seen = new Set<string>();
      do {
        if (seen.has(cursor) || seen.size >= 50) throw Error();
        seen.add(cursor);
        const data = await call(
          "/jobs?limit=100" +
            (cursor ? "&cursor=" + encodeURIComponent(cursor) : ""),
        );
        if (ticket !== sequence.current) return;
        for (const j of data.items)
          if (
            typeof j.goal === "string" &&
            norm(j.goal).includes(term) &&
            Number.isFinite(Date.parse(j.created_at))
          )
            found.set(j.job_id, j);
        cursor = data.next_cursor;
      } while (cursor);
      setList(
        [...found.values()].sort(
          (a, b) => Date.parse(b.created_at) - Date.parse(a.created_at),
        ),
      );
      set("found");
    } catch {
      if (ticket === sequence.current) set("error");
    }
  }
  async function open(j: Row) {
    const ticket = ++sequence.current;
    pick(j);
    setProof(undefined);
    set("checking");
    try {
      const result = await receipt(j);
      if (ticket === sequence.current) {
        setProof(result);
        set("done");
      }
    } catch {
      if (ticket === sequence.current) set("error");
    }
  }
  return (
    <section className="stack receipt-search" aria-label="ModelVoyage">
      <a href="#voyage">{t("กลับไปที่ ModelVoyage", "Back to ModelVoyage")}</a>
      <h1>{t("ค้นหาผลทดสอบ", "Find test results")}</h1>
      <form
        className="row"
        onSubmit={(e) => {
          e.preventDefault();
          void search();
        }}
      >
        <label className="grow">
          {t("ชื่องานหรือข้อความค้นหา", "Job name or search text")}
          <input
            type="search"
            value={query}
            onChange={(e) => {
              clear();
              setQuery(e.target.value);
            }}
            placeholder="DR QA"
            maxLength={240}
          />
        </label>
        <button
          className="primary"
          disabled={!query.trim() || status === "busy"}
        >
          <Search size={16} />
          {t("ค้นหา", "Search")}
        </button>
      </form>
      <div aria-live="polite">
        {status === "idle" &&
          t(
            "ค้นเฉพาะงานเดิม ไม่มีการส่งงานใหม่",
            "Read existing jobs only. No new submission.",
          )}
        {status === "busy" && t("กำลังค้นหา", "Searching")}
        {list.length > 1 &&
          t(
            "พบหลายงาน เลือกตามเวลา เรียงจากใหม่ไปเก่า",
            "Choose a job by time. Newest first.",
          )}
        {status === "found" &&
          !list.length &&
          t("ไม่พบงาน ลองใช้ชื่อสั้นลง", "No results. Try a shorter name.")}
      </div>
      {list.map((j) => (
        <button
          key={j.job_id}
          type="button"
          className="receipt-choice"
          aria-pressed={picked?.job_id === j.job_id}
          onClick={() => void open(j)}
        >
          <span>
            <strong>{j.goal}</strong>
            <small>
              {date(j.created_at)}{" "}
              {j.state === "completed"
                ? t("จบงานแล้ว", "Completed")
                : j.state === "failed"
                  ? t("งานล้มเหลว", "Failed")
                  : j.state === "cancelled"
                    ? t("ยกเลิกแล้ว", "Cancelled")
                    : t("ยังไม่จบงาน", "Unfinished")}{" "}
              {j.provider === "fixture" ? "SYNTHETIC_DEMO" : ""}
            </small>
          </span>
          {t("ดูผลทดสอบ", "View tests")}
        </button>
      ))}
      <div aria-live="polite" className="stack">
        {status === "checking" && t("กำลังตรวจหลักฐาน", "Checking evidence")}
        {status === "error" && (
          <p role="alert">
            {t(
              "ยังยืนยันไม่ได้ โปรดค้นหาอีกครั้งหรือตรวจหลักฐานของงาน",
              "Cannot verify. Search again or check the job evidence.",
            )}
          </p>
        )}
        {picked && proof && (
          <article className="panel stack">
            <h2>{picked.goal}</h2>
            {picked.provider === "fixture" && <strong>SYNTHETIC_DEMO</strong>}
            <small>
              {t("บันทึกผลเมื่อ ", "Reported ")}
              {date(proof.at)}
            </small>
            <strong>
              {proof.ok
                ? t("ผลทดสอบผ่าน", "Tests passed")
                : t("ผลทดสอบไม่ผ่าน", "Tests failed")}
            </strong>
            <div>
              {t("ผ่าน ", "Passed ")}
              {proof.passed} {t("จาก ", "of ")}
              {proof.total} {t("รายการ", "tests")}
            </div>
            <code>{proof.command}</code>
            {proof.names.map((name, i) => (
              <div key={i}>{name}</div>
            ))}
            <strong>{t("ไฟล์ที่เปลี่ยน", "Changed files")}</strong>
            {proof.files.length
              ? proof.files.map((f, i) => <code key={i}>{f}</code>)
              : t("ดูรายละเอียดในไฟล์ diff ของงาน", "See the job diff")}
            <small>
              {t("ตรวจหลักฐานแล้วจาก ", "Verified against ")}report.json
            </small>
          </article>
        )}
      </div>
    </section>
  );
}
