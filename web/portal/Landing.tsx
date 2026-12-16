import { CodeScene } from "./Motion.tsx";
import React, { useEffect, useId, useRef, useState } from "react";
import {
  ArrowRight,
  Check,
  CircleAlert,
  Copy,
  Download,
  LockKeyhole,
  LogIn,
  ShieldCheck,
  Terminal,
} from "lucide-react";
import "./landing.css";

export type LandingRelease = {
  version: string;
  sha256: string;
  url: string;
  cli: string;
};

type LandingProps = {
  onLogin: () => void;
  release: LandingRelease | null;
};

type Step = {
  no: string;
  short: string;
  title: string;
  body: string;
  where: string;
};

const STEPS: Step[] = [
  {
    no: "01",
    short: "โจทย์",
    title: "โจทย์",
    body: "ระบุสิ่งที่อยากแก้ ผลลัพธ์ที่คาดหวัง และเกณฑ์ตรวจรับเป็นข้อ ๆ ได้ทั้งภาษาไทยและอังกฤษ",
    where: "หน้าสร้างงาน",
  },
  {
    no: "02",
    short: "แผน",
    title: "แผนงาน",
    body: "เลือกรูปแบบทีมและพื้นที่ทำงาน ระบบแสดงบทบาทและลำดับขั้นของงานไว้ในแท็บแผนงาน",
    where: "แท็บแผนงาน",
  },
  {
    no: "03",
    short: "เวิร์กสเปซ",
    title: "พื้นที่ทำงาน",
    body: "งานที่ส่งแล้วยึดรุ่น แคตตาล็อก และนโยบายโมเดลไว้ที่ตอนส่ง ไม่เปลี่ยนตามรุ่นที่อัปเดตทีหลัง",
    where: "พื้นที่ทำงานที่ผูกกับเครื่องทำงาน",
  },
  {
    no: "04",
    short: "ลงมือแก้",
    title: "ลงมือแก้",
    body: "ทีมอ่านโค้ด แก้ไฟล์ และรันเครื่องมือผ่านเครื่องทำงานของแต่ละพื้นที่ ส่วนคิวและสิทธิใช้ทรัพยากรอยู่ที่ศูนย์ควบคุม",
    where: "แท็บเหตุการณ์",
  },
  {
    no: "05",
    short: "ตรวจ",
    title: "ตรวจสอบ",
    body: "ผลทดสอบ คำสั่ง และ diff ถูกบันทึกเป็นหลักฐานของงาน ถ้ายังไม่ผ่าน งานย้อนกลับไปแก้ในพื้นที่เดิมได้ตามรอบที่กำหนด",
    where: "แท็บผลการทดสอบกับไฟล์และการแก้ไข",
  },
  {
    no: "06",
    short: "หลักฐาน",
    title: "รีวิวและส่งออกหลักฐาน",
    body: "ตรวจไฟล์ที่เปลี่ยนและดาวน์โหลดหลักฐานเป็น JSON ก่อนนำผลไปใช้ งานที่ไม่มีผลทดสอบจะแสดงว่ายังไม่ยืนยัน",
    where: "ปุ่มส่งออกหลักฐานในหน้างาน",
  },
];

const STATION_POINTS = [
  { x: 86, y: 128, lx: 90, ly: 102 },
  { x: 254, y: 128, lx: 254, ly: 102 },
  { x: 254, y: 238, lx: 254, ly: 270 },
  { x: 424, y: 238, lx: 424, ly: 212 },
  { x: 424, y: 364, lx: 424, ly: 398 },
  { x: 214, y: 364, lx: 214, ly: 340 },
];

/* One continuous channel: goal, plan, workspace, edit, check, receipt, then the change in the repository. */
const ROUTE =
  "M86 128 H244 Q254 128 254 138 V228 Q254 238 264 238 H414 Q424 238 424 248 V354 Q424 364 414 364 H224 Q214 364 214 374 V476 Q214 486 224 486 H494";
/* Where each station sits along ROUTE (0 to 1), followed by the repository endpoint. */
const STATION_FRACTIONS = [0, 0.15, 0.241, 0.384, 0.489, 0.666, 1];

function BrandMark() {
  return (
    <svg
      width="34"
      height="23"
      viewBox="0 0 34 23"
      aria-hidden="true"
      focusable="false"
      fill="none"
    >
      <path
        stroke="currentColor"
        strokeWidth="3.6"
        d="M1 18H4.5 M6 16L14 6L20 13"
      />
      <path
        stroke="var(--mvl-accent)"
        strokeWidth="2.6"
        d="M9 19L14 13L21 19L31 6"
      />
      <path fill="var(--mvl-accent)" d="M26 4H34V12Z" />
    </svg>
  );
}

function PassagePlate({
  mode,
  active = STEPS.length - 1,
  stamp,
}: {
  mode: "hero" | "atlas";
  active?: number;
  stamp?: string;
}) {
  const uid = useId().replace(/:/g, "");
  const gridId = `mvl-grid-${uid}`;
  const clipId = `mvl-clip-${uid}`;
  const titleId = `mvl-plate-title-${uid}`;
  const descId = `mvl-plate-desc-${uid}`;
  const atlas = mode === "atlas";
  const reached = (i: number) => !atlas || i <= active;

  return (
    <svg
      className="mvl-plate"
      data-mode={mode}
      viewBox="0 0 560 720"
      role={atlas ? undefined : "img"}
      aria-hidden={atlas ? true : undefined}
      aria-labelledby={atlas ? undefined : `${titleId} ${descId}`}
    >
      <title id={titleId}>แผนภาพเส้นทางงานจากโจทย์ถึงรีโป</title>
      <desc id={descId}>
        แผนภาพเส้นทางตั้งแต่โจทย์ของทีม ผ่านแผนงาน พื้นที่ทำงาน การลงมือแก้ และการตรวจสอบ
        ไปสิ้นสุดที่การเปลี่ยนแปลงในรีโป พร้อมเส้นประวนซ่อมเมื่อตรวจไม่ผ่าน
      </desc>
      <defs>
        <pattern
          id={gridId}
          width="40"
          height="40"
          patternUnits="userSpaceOnUse"
        >
          <circle cx="20" cy="20" r="1" fill="#c1cedf" />
        </pattern>
        <clipPath id={clipId}>
          <rect x="28" y="58" width="504" height="634" />
        </clipPath>
      </defs>

      <rect
        className="mvl-plate-paper"
        x="10"
        y="10"
        width="540"
        height="700"
        rx="2"
      />
      <rect
        className="mvl-plate-frame"
        x="10"
        y="10"
        width="540"
        height="700"
        rx="2"
      />
      <rect
        className="mvl-plate-frame-in"
        x="20"
        y="20"
        width="520"
        height="680"
        rx="1"
      />

      <g clipPath={`url(#${clipId})`}>
        <rect x="28" y="58" width="504" height="634" fill={`url(#${gridId})`} />

        {/* Compass rose */}
        <g transform="translate(470 128)">
          <circle className="mvl-compass" r="27" />
          <circle className="mvl-compass" r="20" strokeDasharray="2 5" />
          <path
            className="mvl-compass-line"
            d="M-27 0 H-8 M8 0 H27 M0 -27 V-8 M0 8 V27"
          />
          <path className="mvl-compass-fill" d="M0 -23 L6 0 L0 -5 Z" />
          <path className="mvl-compass-out" d="M0 -23 L-6 0 L0 -5 Z" />
          <circle className="mvl-compass-fill" r="2.1" />
          <text className="mvl-t-mono" x="0" y="-35" textAnchor="middle">
            N
          </text>
        </g>

        {/* Repair loop back to the edit station */}
        <g>
          <path
            className="mvl-loop"
            d="M435 364 H466 Q476 364 476 354 V248 Q476 238 466 238 H441"
          />
          <path className="mvl-loop-head" d="M437 238 L447 232.5 V243.5 Z" />
          <text
            className="mvl-t-loop"
            transform="rotate(-90 496 301)"
            x="496"
            y="301"
            textAnchor="middle"
          >
            วนซ่อมเมื่อตรวจไม่ผ่าน
          </text>
        </g>

        {/* Repository panel */}
        <g>
          <rect
            className="mvl-repo"
            x="310"
            y="404"
            width="218"
            height="192"
            rx="2"
          />
          <text className="mvl-t-repo" x="324" y="432">
            รีโปของคุณ
          </text>
          <text className="mvl-t-mono" x="514" y="432" textAnchor="end">
            main
          </text>
          <path className="mvl-repo-line" d="M324 486 H514" />
          <path
            className="mvl-repo-branch"
            d="M396 486 C396 562 458 562 458 486"
          />
          <circle
            className="mvl-dot mvl-dot--solid"
            cx="348"
            cy="486"
            r="3.6"
          />
          <circle
            className="mvl-dot mvl-dot--solid"
            cx="372"
            cy="486"
            r="3.6"
          />
          <circle className="mvl-dot" cx="396" cy="486" r="4" />
          <circle className="mvl-dot" cx="427" cy="543" r="4" />
          <circle className="mvl-dot" cx="458" cy="486" r="4" />
          <text className="mvl-t-soft" x="324" y="580">
            diff และไฟล์ที่เปลี่ยนพร้อมรีวิว
          </text>
        </g>

        {/* Route */}
        <path className="mvl-route-guide" d={ROUTE} />
        <path className="mvl-route" d={ROUTE} pathLength={1} />

        {/* Stations */}
        {STATION_POINTS.map((p, i) => (
          <g
            key={STEPS[i].no}
            className="mvl-stn"
            data-on={reached(i)}
            data-current={atlas && i === active}
          >
            <circle className="mvl-stn-circle" cx={p.x} cy={p.y} r="10" />
            <circle className="mvl-stn-dot" cx={p.x} cy={p.y} r="3.4" />
            <text className="mvl-t-stn" x={p.lx} y={p.ly} textAnchor="middle">
              {STEPS[i].no} {STEPS[i].short}
            </text>
          </g>
        ))}

        {/* The change that lands in the repository */}
        <g className="mvl-end" data-on={reached(5)}>
          <circle className="mvl-end-ring" cx="494" cy="486" r="10" />
          <circle className="mvl-end-dot" cx="494" cy="486" r="4" />
        </g>

        {/* Legend */}
        <g className="mvl-plate-legend">
          <line className="mvl-rule" x1="40" y1="530" x2="294" y2="530" />
          <line
            x1="40"
            y1="562"
            x2="76"
            y2="562"
            stroke="var(--mvl-accent)"
            strokeWidth="2.8"
            strokeLinecap="round"
          />
          <text className="mvl-t-soft" x="88" y="567">
            เส้นทางของงาน
          </text>
          <line
            x1="40"
            y1="592"
            x2="76"
            y2="592"
            stroke="var(--mvl-sub)"
            strokeWidth="1.4"
            strokeDasharray="5 5"
            strokeLinecap="round"
          />
          <text className="mvl-t-soft" x="88" y="597">
            วนซ่อมเมื่อตรวจไม่ผ่าน
          </text>
          <circle
            cx="58"
            cy="622"
            r="7"
            fill="var(--mvl-plate)"
            stroke="var(--mvl-ink)"
            strokeWidth="1.5"
          />
          <circle cx="58" cy="622" r="2.4" fill="var(--mvl-ink)" />
          <text className="mvl-t-soft" x="88" y="627">
            จุดที่ต้องดูในแดชบอร์ด
          </text>
        </g>
      </g>

      <g className="mvl-plate-head">
        <text className="mvl-t-head" x="32" y="44">
          แผนที่การเดินทางของงาน
        </text>
        <text className="mvl-t-stamp" x="528" y="44" textAnchor="end">
          {stamp || "แผ่นที่ 1"}
        </text>
        <line className="mvl-rule" x1="28" y1="58" x2="532" y2="58" />
      </g>
    </svg>
  );
}

async function copyText(text: string) {
  let firstError: unknown;
  if (
    typeof navigator !== "undefined" &&
    navigator.clipboard &&
    window.isSecureContext
  ) {
    try {
      await navigator.clipboard.writeText(text);
      return;
    } catch (error) {
      firstError = error;
    }
  }
  const area = document.createElement("textarea");
  area.value = text;
  area.setAttribute("readonly", "");
  area.setAttribute("aria-hidden", "true");
  area.style.position = "fixed";
  area.style.top = "0";
  area.style.left = "0";
  area.style.opacity = "0";
  area.style.pointerEvents = "none";
  document.body.appendChild(area);
  area.focus();
  area.select();
  let ok = false;
  try {
    ok = document.execCommand("copy");
  } catch (error) {
    firstError = firstError ?? error;
  } finally {
    area.remove();
  }
  if (!ok) throw firstError ?? new Error("copy failed");
}

function CopyButton({ text, label }: { text: string; label: string }) {
  const [state, setState] = useState<"idle" | "ok" | "err">("idle");
  const timer = useRef<number | null>(null);

  useEffect(
    () => () => {
      if (timer.current !== null) window.clearTimeout(timer.current);
    },
    [],
  );

  const run = async () => {
    if (timer.current !== null) window.clearTimeout(timer.current);
    try {
      await copyText(text);
      setState("ok");
    } catch {
      setState("err");
    }
    timer.current = window.setTimeout(() => setState("idle"), 2600);
  };

  return (
    <>
      <button
        type="button"
        className="mvl-btn mvl-copy"
        data-state={state}
        aria-label={`คัดลอก${label}`}
        onClick={() => void run()}
      >
        {state === "ok" ? (
          <Check size={16} aria-hidden="true" />
        ) : state === "err" ? (
          <CircleAlert size={16} aria-hidden="true" />
        ) : (
          <Copy size={16} aria-hidden="true" />
        )}
        <span>
          {state === "ok"
            ? "คัดลอกแล้ว"
            : state === "err"
              ? "คัดลอกไม่สำเร็จ"
              : "คัดลอก"}
        </span>
      </button>
      <span className="mvl-sr" role="status">
        {state === "ok"
          ? `คัดลอก${label}แล้ว`
          : state === "err"
            ? `คัดลอก${label}ไม่สำเร็จ กรุณาเลือกข้อความแล้วคัดลอกเอง`
            : ""}
      </span>
    </>
  );
}

function CommandSnippet({
  command,
  label,
}: {
  command: string;
  label: string;
}) {
  return (
    <div className="mvl-snippet" role="group" aria-label={label}>
      <Terminal size={16} aria-hidden="true" />
      <code>{command}</code>
      <CopyButton text={command} label={label} />
    </div>
  );
}

function safeDownloadUrl(value: unknown) {
  const raw = typeof value === "string" ? value.trim() : "";
  if (!raw || /\s/.test(raw)) return "";
  if (/^https?:\/\//i.test(raw) || /^\/(?!\/)/.test(raw)) return raw;
  return "";
}

function clean(value: unknown) {
  return typeof value === "string" ? value.trim() : "";
}

function shortVersion(value: string) {
  return value.length > 20 ? `${value.slice(0, 18)}…` : value;
}

export default function Landing({ onLogin, release }: LandingProps) {
  const rel = release ?? null;
  const ready = rel !== null;
  const version = rel ? clean(rel.version) : "";
  const sha = rel ? clean(rel.sha256) : "";
  const cli = rel ? clean(rel.cli) : "";
  const href = rel ? safeDownloadUrl(rel.url) : "";
  const canDownload = ready && !!version && !!sha && !!href;

  const [active, setActive] = useState(STEPS.length - 1);
  const [still, setStill] = useState(true);
  const passageRef = useRef<HTMLElement | null>(null);

  useEffect(() => {
    const el = passageRef.current;
    if (
      !el ||
      typeof window === "undefined" ||
      typeof window.matchMedia !== "function"
    )
      return;
    const reduce = window.matchMedia("(prefers-reduced-motion: reduce)");
    const wide = window.matchMedia("(min-width: 1100px)");
    let frame = 0;

    const apply = () => {
      frame = 0;
      const animate = !reduce.matches && wide.matches;
      setStill(!animate);
      if (!animate) {
        el.style.setProperty("--mvl-p", "1");
        setActive(STEPS.length - 1);
        return;
      }
      const rect = el.getBoundingClientRect();
      const vh = window.innerHeight;
      const distance = el.offsetHeight - vh;
      const scrolled =
        distance > 0 ? Math.min(Math.max(-rect.top, 0), distance) : 0;
      // A step becomes current when its row reaches the reading line at half the viewport.
      const line = vh * 0.5;
      const items = el.querySelectorAll<HTMLElement>(".mvl-step");
      const starts: number[] = [];
      items.forEach((item) =>
        starts.push(item.getBoundingClientRect().top - rect.top - line),
      );
      let index = 0;
      for (let i = 0; i < starts.length; i++)
        if (scrolled >= starts[i]) index = i;
      index = Math.min(STEPS.length - 1, Math.max(0, index));
      const from = starts[index] ?? 0;
      const until = index + 1 < starts.length ? starts[index + 1] : distance;
      const local =
        until > from
          ? Math.min(1, Math.max(0, (scrolled - from) / (until - from)))
          : 1;
      const a = STATION_FRACTIONS[index] ?? 0;
      const b =
        STATION_FRACTIONS[Math.min(index + 1, STATION_FRACTIONS.length - 1)] ??
        1;
      el.style.setProperty("--mvl-p", (a + (b - a) * local).toFixed(4));
      setActive(index);
    };
    const request = () => {
      if (!frame) frame = window.requestAnimationFrame(apply);
    };
    const sync = () => request();

    apply();
    window.addEventListener("scroll", request, { passive: true });
    window.addEventListener("resize", request);
    reduce.addEventListener?.("change", sync);
    wide.addEventListener?.("change", sync);
    return () => {
      if (frame) window.cancelAnimationFrame(frame);
      window.removeEventListener("scroll", request);
      window.removeEventListener("resize", request);
      reduce.removeEventListener?.("change", sync);
      wide.removeEventListener?.("change", sync);
    };
  }, []);

  return (
    <div className="mvl" id="mvl-top">
      <a className="mvl-skip" href="#mvl-start">
        ข้ามไปที่เนื้อหา
      </a>

      <header className="mvl-bar">
        <div className="mvl-wrap mvl-bar-in">
          <a
            className="mvl-brand"
            href="#mvl-top"
            aria-label="ModelVoyage กลับขึ้นด้านบน"
          >
            <BrandMark />
            <span>ModelVoyage</span>
          </a>
          <nav className="mvl-nav" aria-label="เมนูหลัก">
            <a href="#mvl-passage">การเดินทางของงาน</a>
            <a href="#mvl-clients">ไคลเอนต์</a>
            <a href="#mvl-download">ดาวน์โหลด</a>
          </nav>
          <button
            type="button"
            className="mvl-btn mvl-btn--quiet mvl-bar-login"
            onClick={onLogin}
          >
            <LogIn size={17} aria-hidden="true" />
            เข้าสู่ระบบ
          </button>
        </div>
      </header>

      <main className="mvl-main" id="mvl-start">
        <section className="mvl-hero" aria-labelledby="mvl-hero-h">
          <CodeScene />
          <div className="mvl-wrap mvl-hero-grid">
            <div className="mvl-hero-copy">
              <p className="mvl-kicker">
                <span className="mvl-kicker-rule" aria-hidden="true" />
                AGENT TEAM / DEVELOPER HUB
              </p>
              <h1 className="mvl-h1" id="mvl-hero-h">
                <span className="mvl-h1-line">สั่งงานจาก IDE</span>
                <span className="mvl-h1-line">ดูผลใน ModelVoyage</span>
              </h1>
              <p className="mvl-hero-lede">
                เชื่อม T3 Code และ VS Code กับ Agent Team ดูสถานะเครื่องและโมเดล
                พร้อมจัดการคีย์ IDE ของคุณในหน้าจอเดียว
              </p>
              <div className="mvl-actions">
                <button
                  type="button"
                  className="mvl-btn mvl-btn--primary mvl-btn--lg"
                  onClick={onLogin}
                >
                  เข้าสู่ระบบ
                  <ArrowRight size={18} aria-hidden="true" />
                </button>
                <a className="mvl-btn mvl-btn--lg" href="#mvl-download">
                  <Download size={17} aria-hidden="true" />
                  ดาวน์โหลดไคลเอนต์
                </a>
              </div>
              <p className="mvl-hero-fact">
                <ShieldCheck size={18} aria-hidden="true" />
                <span>งานที่ไม่มีผลทดสอบจะแสดงว่ายังไม่ยืนยัน</span>
              </p>
            </div>
          </div>
        </section>

        <section
          className="mvl-passage"
          id="mvl-passage"
          ref={passageRef}
          data-still={still}
          aria-labelledby="mvl-passage-h"
        >
          <div className="mvl-wrap">
            <header className="mvl-passage-head">
              <p className="mvl-kicker mvl-kicker--dark">
                <span className="mvl-kicker-rule" aria-hidden="true" />
                แผนที่การเดินทาง
              </p>
              <h2 id="mvl-passage-h">จากโจทย์ถึงรีโปในหกช่วง</h2>
              <p className="mvl-passage-lead">
                เลื่อนอ่านทีละช่วงเพื่อดูว่าเกิดอะไรขึ้นที่ไหน และเปิดดูผลได้จากแท็บใดใน
                ModelVoyage
              </p>
            </header>

            <div className="mvl-passage-grid">
              <div className="mvl-atlas">
                <div className="mvl-atlas-sticky">
                  <PassagePlate
                    mode="atlas"
                    active={still ? STEPS.length : active}
                  />
                </div>
              </div>

              <ol className="mvl-steps">
                {STEPS.map((step, i) => (
                  <li
                    key={step.no}
                    className="mvl-step"
                    data-current={!still && i === active}
                    aria-current={!still && i === active ? "step" : undefined}
                  >
                    <span className="mvl-step-no" aria-hidden="true">
                      {step.no}
                    </span>
                    <div className="mvl-step-body">
                      <h3>{step.title}</h3>
                      <p>{step.body}</p>
                      <p className="mvl-step-meta">
                        <span>ดูในแดชบอร์ด</span>
                        {step.where}
                      </p>
                    </div>
                  </li>
                ))}
              </ol>
            </div>
          </div>
        </section>

        <section
          className="mvl-clients"
          id="mvl-clients"
          aria-labelledby="mvl-clients-h"
        >
          <div className="mvl-wrap">
            <header className="mvl-sec-head">
              <p className="mvl-kicker">
                <span className="mvl-kicker-rule" aria-hidden="true" />
                ไคลเอนต์
              </p>
              <h2 id="mvl-clients-h">ทำงานจากไคลเอนต์ที่คุณใช้อยู่</h2>
              <p className="mvl-sec-lead">
                รองรับ T3 Code และ VS Code ติดตั้งตัวเชื่อมบน Windows
                แล้วเปิดโปรเจกต์ที่ได้รับสิทธิ์เพื่อดูสถานะเครื่องและโมเดลจาก IDE ของคุณ
              </p>
            </header>

            <p className="mvl-clients-note">
              <Terminal size={17} aria-hidden="true" />
              <span>
                ติดตั้งตัวเชื่อมจากหัวข้อดาวน์โหลดให้เสร็จก่อนเปิด IDE
                คีย์ส่วนตัวจากพอร์ทัลอ่านสถานะได้เท่านั้น
                การสั่งงานกับคลังโค้ดต้องมีสิทธิ์แยกสำหรับโปรเจกต์และ Local Runner
              </span>
            </p>

            <div className="mvl-client-grid">
              <article
                className="mvl-client mvl-client--lead"
                aria-labelledby="mvl-client-t3"
              >
                <header className="mvl-client-head">
                  <h3 id="mvl-client-t3">T3 Code</h3>
                  <span className="mvl-client-kind">Local ACP provider</span>
                </header>
                <p className="mvl-client-desc">
                  เปิดโปรเจกต์ที่ได้รับสิทธิ์ใน T3 Code แล้วเรียกเครื่องมือ Agent Team
                  เพื่อดูรายการงานเดิมและสถานะของเครื่อง
                </p>
                <ol className="mvl-client-steps">
                  <li>ติดตั้งตัวเชื่อมรุ่นล่าสุดจากหัวข้อดาวน์โหลด</li>
                  <li>เปิด T3 Code และโปรเจกต์ที่ได้รับสิทธิ์</li>
                  <li>เรียกเครื่องมือ Agent Team ในเซสชันเพื่อดูรายการงานเดิม</li>
                </ol>
                <p className="mvl-client-aside">
                  หากเปิดโปรเจกต์แล้วเห็นงานเป็นศูนย์ แปลว่าได้รับคำตอบแล้วและไม่มีงานในหน้านั้น
                </p>
              </article>

              <article
                className="mvl-client"
                aria-labelledby="mvl-client-vscode"
              >
                <header className="mvl-client-head">
                  <h3 id="mvl-client-vscode">VS Code</h3>
                  <span className="mvl-client-kind">
                    ส่วนขยาย Agent Team Status
                  </span>
                </header>
                <p className="mvl-client-desc">
                  เปิด Command Palette แล้วเลือกคำสั่งตรวจการเชื่อมต่อ
                  เมื่อมีส่วนขยายและโปรไฟล์ MCP ที่ผู้ดูแลตั้งไว้แล้ว หากยังยืนยันไม่ได้
                  ให้ตรวจการติดตั้งตัวเชื่อมอีกครั้ง
                </p>
                <CommandSnippet
                  command="Agent Team: ตรวจการเชื่อมต่อ"
                  label="คำสั่งตรวจการเชื่อมต่อใน VS Code"
                />
              </article>
            </div>

            <details className="mvl-source">
              <summary>คำสั่งโปรไฟล์สำหรับผู้ติดตั้งจากซอร์ส</summary>
              <div className="mvl-source-body">
                <p>
                  หลังติดตั้งบริดจ์ด้วย <code>node clients/install.ts install</code>{" "}
                  แล้ว สร้างโปรไฟล์ของแต่ละไคลเอนต์ได้จากคำสั่งต่อไปนี้
                  คำสั่งทั้งหมดรันจากโฟลเดอร์ซอร์สที่ติดตั้งด้วย Node 24
                  บนเครื่องเดียวกับที่เปิดไคลเอนต์
                </p>
                <CommandSnippet
                  command="node clients/install.ts profile t3"
                  label="คำสั่งโปรไฟล์ T3 Code"
                />
                <CommandSnippet
                  command="node clients/install.ts profile vscode"
                  label="คำสั่งโปรไฟล์ VS Code"
                />
                <p className="mvl-source-foot">
                  ไฟล์โปรไฟล์เป็นเพียงส่วน JSON สำหรับตั้งค่าไคลเอนต์
                  ไม่มีโทเค็นของระบบรวมอยู่ด้วย เก็บโทเค็นของบริดจ์ไว้ในไฟล์ส่วนตัวของผู้ติดตั้ง
                </p>
              </div>
            </details>
          </div>
        </section>

        <section
          className="mvl-download"
          id="mvl-download"
          aria-labelledby="mvl-download-h"
        >
          <div className="mvl-wrap">
            <header className="mvl-sec-head">
              <p className="mvl-kicker">
                <span className="mvl-kicker-rule" aria-hidden="true" />
                ดาวน์โหลด
              </p>
              <h2 id="mvl-download-h">ตัวเชื่อมและคำสั่ง CLI</h2>
              <p className="mvl-sec-lead">
                ดาวน์โหลดตัวเชื่อมสำหรับ Windows ตรวจค่า SHA-256 และคัดลอกคำสั่ง CLI
                ไปรันใน PowerShell ได้จากหน้านี้
              </p>
            </header>

            <div className="mvl-manifest">
              <div className="mvl-manifest-head">
                <div className="mvl-manifest-title-group">
                  <p className="mvl-manifest-label">
                    ตัวเชื่อม ModelVoyage สำหรับ Windows
                  </p>
                  <p className="mvl-manifest-title">
                    {canDownload
                      ? `รุ่น ${shortVersion(version)}`
                      : "ยังไม่มีข้อมูลรุ่น"}
                  </p>
                </div>
                <div className="mvl-manifest-actions">
                  {canDownload ? (
                    <a
                      className="mvl-btn mvl-btn--primary mvl-btn--lg"
                      href={href}
                      download
                      rel="noopener noreferrer"
                    >
                      <Download size={18} aria-hidden="true" />
                      ดาวน์โหลดตัวเชื่อม
                    </a>
                  ) : (
                    <button
                      type="button"
                      className="mvl-btn mvl-btn--primary mvl-btn--lg"
                      disabled
                    >
                      <Download size={18} aria-hidden="true" />
                      ดาวน์โหลดตัวเชื่อม
                    </button>
                  )}
                  <button
                    type="button"
                    className="mvl-btn mvl-btn--lg"
                    onClick={onLogin}
                  >
                    <LogIn size={17} aria-hidden="true" />
                    เข้าสู่ระบบ
                  </button>
                </div>
              </div>

              {!canDownload && (
                <p className="mvl-notice" role="status">
                  <CircleAlert size={18} aria-hidden="true" />
                  <span>
                    {ready
                      ? "ข้อมูลรุ่นที่ได้รับยังไม่ครบถ้วน ปุ่มดาวน์โหลดจึงถูกปิดไว้ กรุณาติดต่อผู้ดูแลระบบ"
                      : "ยังไม่มีข้อมูลรุ่นที่พร้อมให้ดาวน์โหลดในขณะนี้ ปุ่มดาวน์โหลดจึงถูกปิดไว้ กรุณากลับมาตรวจสอบอีกครั้งหรือติดต่อผู้ดูแลระบบ"}
                  </span>
                </p>
              )}

              <dl className="mvl-ledger">
                <div className="mvl-ledger-row">
                  <dt>รุ่น</dt>
                  <dd>
                    {version ? (
                      <code className="mvl-code">{version}</code>
                    ) : (
                      <span className="mvl-muted">ยังไม่มีข้อมูล</span>
                    )}
                  </dd>
                </div>
                <div className="mvl-ledger-row">
                  <dt>SHA-256</dt>
                  <dd className="mvl-ledger-value">
                    {sha ? (
                      <>
                        <code className="mvl-code mvl-hash">{sha}</code>
                        <CopyButton text={sha} label="ค่า SHA-256" />
                      </>
                    ) : (
                      <span className="mvl-muted">ยังไม่มีข้อมูล</span>
                    )}
                  </dd>
                </div>
                <div className="mvl-ledger-row">
                  <dt>คำสั่ง CLI</dt>
                  <dd className="mvl-ledger-value">
                    {cli ? (
                      <>
                        <code className="mvl-code">{cli}</code>
                        <CopyButton text={cli} label="คำสั่ง CLI" />
                      </>
                    ) : (
                      <span className="mvl-muted">ยังไม่มีข้อมูล</span>
                    )}
                  </dd>
                </div>
              </dl>

              <details className="mvl-verify">
                <summary>วิธีตรวจไฟล์ด้วย SHA-256</summary>
                <div className="mvl-verify-body">
                  <p>
                    หลังดาวน์โหลดแล้ว ให้คำนวณค่าแฮชของไฟล์และเทียบกับค่า SHA-256
                    ด้านบนทีละตัวอักษร
                  </p>
                  <div className="mvl-verify-grid">
                    <div>
                      <span className="mvl-verify-label">PowerShell</span>
                      <code className="mvl-code">
                        Get-FileHash .\install.exe -Algorithm SHA256
                      </code>
                    </div>
                    <div>
                      <span className="mvl-verify-label">Linux และ macOS</span>
                      <code className="mvl-code">sha256sum install.exe</code>
                    </div>
                  </div>
                </div>
              </details>
            </div>
          </div>
        </section>

        <section className="mvl-close" aria-labelledby="mvl-close-h">
          <div className="mvl-wrap mvl-close-in">
            <div>
              <h2 id="mvl-close-h">เริ่มจากบัญชีของคุณ</h2>
              <p>
                เข้าสู่ระบบเพื่อเปิดภาพรวม สร้างคีย์สำหรับ IDE
                และตรวจดูสถานะเครื่องกับโมเดลได้ในที่เดียว
              </p>
            </div>
            <button
              type="button"
              className="mvl-btn mvl-btn--primary mvl-btn--lg"
              onClick={onLogin}
            >
              เข้าสู่ระบบ
              <ArrowRight size={18} aria-hidden="true" />
            </button>
          </div>
        </section>
      </main>

      <footer className="mvl-foot">
        <div className="mvl-wrap mvl-foot-in">
          <a
            className="mvl-brand"
            href="#mvl-top"
            aria-label="ModelVoyage กลับขึ้นด้านบน"
          >
            <BrandMark />
            <span>ModelVoyage</span>
          </a>
          <p className="mvl-foot-note">
            <LockKeyhole size={14} aria-hidden="true" />
            แดชบอร์ดของ Agent Team ประมวลผลด้วยโมเดลภายในเท่านั้น
          </p>
          <p>© 2026 Agent Team</p>
        </div>
      </footer>
    </div>
  );
}
