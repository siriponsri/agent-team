import React, { useEffect, useRef, useState } from "react";
import { Pause, Play } from "lucide-react";

const snippet = [
  'import { Team, Runner } from "modelvoyage"',
  'import { workspace } from "./project"',
  "",
  "export async function voyage(task) {",
  "  const project = await workspace.select()",
  "  const team = new Team({",
  '    runtime: "self-hosted",',
  '    tools: ["read", "diff", "test"],',
  "    workspace: project",
  "  })",
  "",
  "  const plan = await team.plan(task)",
  "  const patch = await team.code(plan)",
  "  const runner = new Runner(project)",
  "  const report = await runner.check(patch)",
  "",
  "  if (report.verified) {",
  "    return team.review(report.diff)",
  "  }",
  "  return team.repair(report)",
  "}",
  "",
];
const lines = snippet.map((line) =>
  line
    .split(
      /("[^"]*"|\b(?:const|import|from|await|async|function|export|return|if|new)\b|[.{}()[\],:])/g,
    )
    .filter(Boolean),
);
export function CodeScene() {
  const canvas = useRef<HTMLCanvasElement>(null);
  const [paused, stop] = useState(
    () => matchMedia("(prefers-reduced-motion: reduce)").matches,
  );
  useEffect(() => {
    const el = canvas.current!,
      ctx = el.getContext("2d");
    if (!ctx) return;
    let frame = 0,
      visible = true,
      last = -100,
      t = 0,
      x = 0,
      y = 0,
      dx = 0,
      dy = 0;
    const move = (e: PointerEvent) => {
      dx = e.clientX / window.innerWidth - 0.5;
      dy = e.clientY / window.innerHeight - 0.5;
    };
    function paint(at: number) {
      if (!ctx) return;
      if (!paused && visible && !document.hidden)
        frame = requestAnimationFrame(paint);
      if (at - last < 32 && at !== 0) return;
      if (last > 0) t += Math.min(Math.max(0, at - last), 60) / 1000;
      last = at;
      const w = el.clientWidth,
        h = el.clientHeight,
        scale = Math.min(devicePixelRatio, 1.5);
      if (!w || !h) return;
      if (
        el.width !== Math.round(w * scale) ||
        el.height !== Math.round(h * scale)
      ) {
        el.width = Math.round(w * scale);
        el.height = Math.round(h * scale);
      }
      ctx.setTransform(scale, 0, 0, scale, 0, 0);
      ctx.fillStyle = "#070f1d";
      ctx.fillRect(0, 0, w, h);
      x += (dx - x) * 0.07;
      y += (dy - y) * 0.07;
      const size = Math.min(37, Math.max(19, w / 43)),
        row = size * 1.54;
      const glow = ctx.createRadialGradient(
        w * 0.8,
        h * 0.5,
        0,
        w * 0.8,
        h * 0.5,
        w * 0.6,
      );
      glow.addColorStop(0, "#123450");
      glow.addColorStop(1, "#070f1d");
      ctx.fillStyle = glow;
      ctx.fillRect(0, 0, w, h);
      for (let depth = 0; depth < 2; depth++) {
        ctx.save();
        ctx.translate(
          w * (depth ? 0.43 : -0.09) + x * (depth ? 36 : 12),
          -row * 2 + y * 24,
        );
        ctx.transform(1, 0.065, -0.12, 1, 0, 0);
        ctx.font = "600 " + size * (depth ? 1 : 0.83) + "px Consolas,monospace";
        ctx.globalAlpha = depth ? 0.82 : 0.14;
        let shift = t * (depth ? 0.42 : 0.23);
        for (let j = 0; j < h / row + 7; j++) {
          const index =
            (j + Math.floor(shift) + 6 * (1 - depth)) % lines.length;
          const top = (j - (shift % 1)) * row;
          let px = 0;
          ctx.fillStyle = "#557a9f";
          ctx.fillText(String(index + 1).padStart(2, "0"), 0, top);
          px = size * 2.5;
          const active = j === Math.floor((h / row) * 0.55) + 3;
          let count = active && !paused ? Math.floor((t * 20) % 55) + 6 : 999;
          for (const v of lines[index]) {
            const token = v.slice(0, count);
            ctx.fillStyle = v.startsWith('"')
              ? "#eeb96e"
              : /^(const|import|from|await|async|function|export|return|if|new)$/.test(
                    v,
                  )
                ? "#fa817f"
                : /^\W+$/.test(v)
                  ? "#809ec4"
                  : /^[A-Z]|plan|code|review|repair|select|check/.test(v)
                    ? "#47e2d7"
                    : "#b4caf0";
            ctx.fillText(token, px, top);
            px += ctx.measureText(token).width;
            count -= token.length;
            if (!count) break;
          }
          if (active && depth && Math.cos(t * 6) > 0) {
            ctx.fillStyle = "#6df6e4";
            ctx.fillRect(px + 3, top - size * 0.8, 3, size);
          }
        }
        ctx.restore();
      }
    }
    function restart() {
      cancelAnimationFrame(frame);
      if (visible) paint(0);
    }
    const io = new IntersectionObserver(([entry]) => {
      visible = entry.isIntersecting;
      restart();
    });
    io.observe(el);
    const ro = new ResizeObserver(restart);
    ro.observe(el);
    document.addEventListener("visibilitychange", restart);
    if (!paused) window.addEventListener("pointermove", move);
    restart();
    return () => {
      cancelAnimationFrame(frame);
      io.disconnect();
      ro.disconnect();
      document.removeEventListener("visibilitychange", restart);
      window.removeEventListener("pointermove", move);
    };
  }, [paused]);
  return (
    <>
      <canvas aria-hidden="true" className="mv-code-scene" ref={canvas} />
      <button
        className="mv-pause"
        aria-label={paused ? "เล่นภาพเคลื่อนไหว" : "หยุดภาพเคลื่อนไหว"}
        onClick={() => stop(!paused)}
      >
        {paused ? <Play size={18} /> : <Pause size={18} />}
      </button>
    </>
  );
}
export function DashboardHeader({
  data,
}: {
  data: { online: number; total: number; models: number; at: number } | null;
}) {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const host = ref.current?.parentElement;
    if (!host || matchMedia("(prefers-reduced-motion: reduce)").matches) return;
    const observer = new MutationObserver((records) => {
      const changed = new Set<HTMLElement>();
      for (const m of records) {
        const v = m.target.parentElement;
        if (
          v &&
          v.closest("td, strong, b, dd") &&
          /\d/.test(v.textContent || "") &&
          v.offsetWidth < 350
        )
          changed.add(v);
      }
      for (const el of changed)
        el.animate(
          [
            { backgroundColor: "#44ddce50" },
            { backgroundColor: "transparent" },
          ],
          { duration: 800, easing: "ease-out" },
        );
    });
    observer.observe(host, { subtree: true, characterData: true });
    return () => observer.disconnect();
  }, []);
  return (
    <div ref={ref} className="mv-console">
      <CodeScene />
      <div>
        <small>MODELVOYAGE</small>
        <h1>ภาพรวมระบบ</h1>
        {data ? (
          <div className="mv-pulse">
            <span>
              <b>
                {data.online} / {data.total}
              </b>
              เครื่องออนไลน์
            </span>
            <span>
              <b>{data.models}</b>โมเดลในรายการ
            </span>
            <span>
              <b key={data.at}>
                {new Date(data.at).toLocaleTimeString("th-TH", {
                  timeZone: "Asia/Bangkok",
                  hour12: false,
                })}
              </b>
              ข้อมูลล่าสุด เวลาไทย
            </span>
          </div>
        ) : (
          <p>ยังไม่มีข้อมูลสดที่ยืนยันได้</p>
        )}
      </div>
    </div>
  );
}
