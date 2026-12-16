import React, { useEffect, useRef } from "react";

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
            { backgroundColor: "#dcebe3" },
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
      <div>
        <small>AI Operations</small>
        <h1>System overview</h1>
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
                {Number.isFinite(data.at) && data.at > 0 ? new Date(data.at).toLocaleTimeString("th-TH", {
                  timeZone: "Asia/Bangkok",
                  hour12: false,
                }) : "No data"}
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
