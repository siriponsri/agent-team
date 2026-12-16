import { useId, useState } from "react";
import type { Host } from "./Voyage.tsx";
import "./resource.css";

const fmt = (n: number | undefined, unit = "%") =>
  n == null ? "—" : Math.round(n) + unit;
const clock = (time: number, seconds = true) =>
  new Date(time).toLocaleTimeString("en-GB", {
    hour: "2-digit",
    minute: "2-digit",
    second: seconds ? "2-digit" : undefined,
  });
const palette = { gpu: "#3B6FD9", cpu: "#1B2A4A" };
type Reading = { at: number; gpu?: number; cpu?: number; x: number };
function trace(points: Reading[], key: "gpu" | "cpu", id: string) {
  // Separate gaps from zero utilization and leave missing intervals unpainted.
  const segments: { x: number; y: number }[][] = [];
  points.forEach((p, i) => {
    const value = p[key];
    if (value == null) return;
    if (!i || points[i - 1][key] == null || p.at - points[i - 1].at > 60000)
      segments.push([]);
    segments.at(-1)!.push({ x: p.x, y: 100 - value });
  });
  return (
    <g>
      <defs>
        <linearGradient id={id} x1="0" x2="0" y1="0" y2="1">
          <stop stopColor={palette[key]} stopOpacity=".26" />
          <stop offset="1" stopColor={palette[key]} stopOpacity=".015" />
        </linearGradient>
      </defs>
      {segments.map((s, i) => {
        const line = s.map((p) => p.x + "," + p.y).join(" ");
        return s.length === 1 ? (
          <circle
            key={i}
            cx={s[0].x}
            cy={s[0].y}
            r=".28"
            fill={palette[key]}
            stroke={palette[key]}
            strokeWidth="3"
            vectorEffect="non-scaling-stroke"
          />
        ) : (
          <g key={i}>
            <polygon
              points={s[0].x + ",100 " + line + " " + s.at(-1)!.x + ",100"}
              fill={"url(#" + id + ")"}
            />
            <polyline
              points={line}
              stroke={palette[key]}
              strokeWidth="2"
              fill="none"
              strokeLinejoin="round"
              strokeDasharray={key === "cpu" ? "5 3" : undefined}
              vectorEffect="non-scaling-stroke"
            />
          </g>
        );
      })}
    </g>
  );
}

export default function ResourceChart({
  servers,
  en,
  zeroBased = false,
}: {
  zeroBased?: boolean;
  servers: Host[];
  en: boolean;
}) {
  const t = (th: string, english: string) => (en ? english : th);
  const id = useId();
  const [choice, choose] = useState("");
  const [cursor, setCursor] = useState<number>();
  const host =
    servers.find((s) => s.id === choice) ??
    servers.find((s) => s.enabled && s.online) ??
    servers[0];
  const samples = [...(host?.history ?? [])];
  if (host?.sample && !samples.some((s) => s.at === host.sample?.at))
    samples.push(host.sample);
  const selected = samples
    .filter((s) => Number.isFinite(Date.parse(s.at)))
    .sort((a, b) => Date.parse(a.at) - Date.parse(b.at))
    .slice(-60);
  const start = Date.parse(selected[0]?.at),
    end = Date.parse(selected.at(-1)?.at ?? ""),
    span = end - start;
  const points = selected.map((s) => {
    const measured = (s.gpus ?? []).flatMap((g) =>
      g.util == null ? [] : [g.util],
    );
    const at = Date.parse(s.at);
    return {
      at,
      x: span ? (100 * (at - start)) / span : 50,
      cpu: s.cpu,
      gpu: measured.length
        ? measured.reduce((a, b) => a + b, 0) / measured.length
        : undefined,
    };
  });
  const idx =
    cursor == null
      ? points.length - 1
      : points.reduce(
          (best, p, i) =>
            Math.abs(p.at - cursor) < Math.abs(points[best].at - cursor)
              ? i
              : best,
          0,
        );
  const point = points[idx],
    devices = selected[idx]?.gpus ?? [];
  const same =
    devices.length > 0 && devices.every((g) => g.name === devices[0].name);
  const stale = host && (!host.enabled || !host.online);
  const total = Math.round(span / 1000);
  const duration =
    total >= 3600
      ? Math.floor(total / 3600) +
        t(" ชม. ", " h ") +
        (Math.floor(total / 60) % 60) +
        t(" นาที", " min")
      : total >= 60
        ? Math.floor(total / 60) +
          t(" นาที ", " min ") +
          (total % 60) +
          t(" วิ.", " s")
        : total + t(" วิ.", " s");
  const title = "Resource usage";
  const hasMetrics = points.some((p) => p.cpu != null || p.gpu != null);
  const ticks = span > 360000 ? 6 : span > 18000 ? 4 : 2;
  return (
    <section className="rc-grid" aria-label={title}>
      <div className="rc-box">
        <div className="rc-line">
          <h2>{title}</h2>
          {host && (
            <select
              value={host.id}
              aria-label={t("เครื่องที่แสดงในกราฟ", "Chart server")}
              onChange={(e) => {
                choose(e.target.value);
                setCursor(undefined);
              }}
            >
              {servers.map((s) => (
                <option key={s.id} value={s.id}>
                  {s.name}
                </option>
              ))}
            </select>
          )}
        </div>
        {stale && (
          <p className="rc-warning">
            {!host.enabled
              ? t("พักการติดตาม", "Paused")
              : host.lastSeen
                ? t("ข้อมูลเก่า", "Stale data")
                : t("รอการเชื่อมต่อ", "Awaiting connection")}{" "}
            {host.lastSeen &&
              new Date(host.lastSeen).toLocaleString(en ? "en-GB" : "th-TH")}
          </p>
        )}
        <div className="rc-legend">
          <div>
            <span>{t("GPU เฉลี่ย", "GPU avg.")}</span>
            <strong>{fmt(point?.gpu)}</strong>
          </div>
          <div>
            <span>CPU</span>
            <strong>{fmt(point?.cpu)}</strong>
          </div>
          <small>
            {cursor != null && point
              ? new Date(point.at).toLocaleString(en ? "en-GB" : "th-TH")
              : span > 0
                ? t("ย้อนหลัง ", "Last ") + duration
                : point
                  ? clock(point.at)
                  : "—"}
          </small>
        </div>
        {!hasMetrics ? (
          <p className="rc-empty">
            {host
              ? t(
                  "ยังไม่มีข้อมูลการใช้งาน CPU หรือ GPU",
                  "No CPU or GPU measurements yet.",
                )
              : t(
                  "เพิ่มเซิร์ฟเวอร์เพื่อเริ่มติดตาม",
                  "Add a server to start monitoring.",
                )}
          </p>
        ) : (
          <div className="rc-plot">
            <div className="rc-scale">
              {[100, 75, 50, 25, 0].map((n) => (
                <span key={n}>{n}%</span>
              ))}
            </div>
            <div className="rc-area">
              <div
                className="rc-slider"
                tabIndex={0}
                role="slider"
                aria-label={title}
                aria-valuemin={1}
                aria-valuemax={points.length}
                aria-valuenow={idx + 1}
                aria-valuetext={
                  clock(point.at) +
                  " GPU " +
                  fmt(point.gpu) +
                  " CPU " +
                  fmt(point.cpu)
                }
                onKeyDown={(e) => {
                  const positions: Record<string, number> = {
                    ArrowRight: idx + 1,
                    ArrowUp: idx + 1,
                    ArrowLeft: idx - 1,
                    ArrowDown: idx - 1,
                    Home: 0,
                    End: points.length - 1,
                  };
                  if (e.key === "Escape") setCursor(undefined);
                  if (Object.hasOwn(positions, e.key)) {
                    e.preventDefault();
                    setCursor(
                      points[
                        Math.max(
                          0,
                          Math.min(points.length - 1, positions[e.key]),
                        )
                      ].at,
                    );
                  }
                }}
                onBlur={() => setCursor(undefined)}
                onPointerMove={(e) => {
                  const box = e.currentTarget.getBoundingClientRect();
                  setCursor(
                    start + (span * (e.clientX - box.left)) / box.width,
                  );
                }}
                onPointerDown={(e) => {
                  const box = e.currentTarget.getBoundingClientRect();
                  setCursor(
                    start + (span * (e.clientX - box.left)) / box.width,
                  );
                }}
                onPointerLeave={(e) => {
                  if (e.pointerType === "mouse") setCursor(undefined);
                }}
              >
                <svg
                  viewBox="0 0 100 100"
                  preserveAspectRatio="none"
                  aria-hidden="true"
                >
                  {[0, 25, 50, 75, 100].map((y) => (
                    <line
                      key={y}
                      x1="0"
                      x2="100"
                      y1={y}
                      y2={y}
                      stroke="#dfe5ee"
                      strokeDasharray="4 4"
                      vectorEffect="non-scaling-stroke"
                    />
                  ))}
                  {trace(points, "gpu", id + "gpu")}
                  {trace(points, "cpu", id + "cpu")}
                  {cursor != null && (
                    <line
                      x1={point.x}
                      x2={point.x}
                      y1="0"
                      y2="100"
                      stroke="#62748c"
                      strokeDasharray="4 3"
                      vectorEffect="non-scaling-stroke"
                    />
                  )}
                </svg>
                {(["gpu", "cpu"] as const).map(
                  (k) =>
                    point[k] != null && (
                      <i
                        key={k}
                        style={{
                          background: palette[k],
                          left: point.x + "%",
                          bottom: point[k] + "%",
                        }}
                      />
                    ),
                )}
              </div>
              <div className="rc-times">
                {span ? (
                  Array.from({ length: ticks + 1 }, (_, i) => (
                    <span key={i}>
                      {clock(start + (span * i) / ticks, span < 360000)}
                    </span>
                  ))
                ) : (
                  <span>
                    {clock(start)} {t("รอค่าถัดไป", "Awaiting next sample")}
                  </span>
                )}
              </div>
            </div>
          </div>
        )}
      </div>
      <div className="rc-box">
        <div className="rc-line">
          <h2>{same ? devices[0].name : "GPU"}</h2>
          <small>
            {host?.name}{" "}
            {devices.length > 0 &&
              " " +
                devices.length +
                t(" ใบ", devices.length === 1 ? " GPU" : " GPUs")}
          </small>
        </div>
        {point && (cursor != null || stale) && (
          <small>
            {t("ข้อมูล ณ ", "As of ")}
            {new Date(point.at).toLocaleString(en ? "en-GB" : "th-TH")}
          </small>
        )}
        {!devices.length && (
          <p className="rc-empty">
            {t("ยังไม่มีข้อมูลราย GPU", "No device readings reported.")}
          </p>
        )}
        {devices.map((g, i) => (
          <div className="rc-device" key={g.uuid || i}>
            <div className="rc-line">
              <b title={g.uuid}>
                GPU {zeroBased ? i : String(i + 1).padStart(2, "0")}
                {!same && " " + g.name}
              </b>
              <strong>{fmt(g.util)}</strong>
            </div>
            <div className="rc-track">
              {g.util != null && <div style={{ width: g.util + "%" }} />}
            </div>
            <div className="rc-line">
              <small>
                VRAM {g.vram == null ? "—" : (g.vram / 1024).toFixed(1)} /{" "}
                {g.vramTotal == null ? "—" : +(g.vramTotal / 1024).toFixed(1)}{" "}
                GiB
              </small>
              <small>{fmt(g.temp, " °C")}</small>
            </div>
          </div>
        ))}
      </div>
    </section>
  );
}
