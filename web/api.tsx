import React, { useContext, useState, useEffect, useRef } from "react";
import { CircleAlert, Loader, Inbox } from "lucide-react";

export type Row = Record<string, any>;
export const endpoint = "/api/v1";
export const path = (id: string) => encodeURIComponent(id);
export const Language = React.createContext(false);
export const useText = () => {
  const en = useContext(Language);
  return (th: string, english: string) => (en ? english : th);
};
let csrf = "";
export let codingOnly=false;
export function session(value: string, scope?:string) {
  codingOnly=scope==="coding";
  csrf = value;
}
export class Issue extends Error {
  status = 0;
  code = "";
  id = "";
}
function reject(response: Response, body: Row): never {
  if (response.status === 401 && csrf)
    window.dispatchEvent(new Event("expired"));
  const issue = new Issue();
  issue.status = response.status;
  issue.code = body.error?.code || body.code || "HTTP_" + response.status;
  issue.id = body.request_id || body.error?.request_id;
  throw issue;
}
const pending = new Set<string>();
// The browser stores opaque hashes and keys only. A lost reply keeps its key even across a reload.
export async function call(
  route: string,
  body?: Row,
  method = body ? "POST" : "GET",
) {
  const headers: Record<string, string> = {};
  const json = body ? JSON.stringify(body) : undefined;
  let intent = "";
  if (body) {
    headers["Content-Type"] = "application/json";
    if (csrf) headers["x-csrf-token"] = csrf;
    if (!route.startsWith("/auth/")) {
      const digest = await crypto.subtle.digest(
        "SHA-256",
        new TextEncoder().encode(method + route + json),
      );
      intent = "intent-" + Array.from(new Uint8Array(digest)).join("-");
      if (pending.has(intent))
        throw Object.assign(new Issue(), { code: "PENDING" });
      const key = sessionStorage.getItem(intent) || crypto.randomUUID();
      sessionStorage.setItem(intent, key);
      headers["Idempotency-Key"] = key;
      pending.add(intent);
    }
  }
  try {
    const res = await fetch(endpoint + route, {
      method,
      headers,
      body: json,
      cache: "no-store",
      signal: AbortSignal.timeout(18000),
    });
    const data: Row = res.status === 204 ? {} : await res.json();
    if (
      intent &&
      (res.ok ||
        (res.status >= 400 &&
          res.status < 500 &&
          ![408, 429].includes(res.status)))
    )
      sessionStorage.removeItem(intent);
    if (!res.ok) reject(res, data);
    return data;
  } finally {
    pending.delete(intent);
  }
}
export function refresh() {
  window.dispatchEvent(new Event("sync-data"));
}
export function useRemote(route: string, interval = 0) {
  const [result, set] = useState<{
    route: string;
    data?: Row;
    error?: unknown;
  }>({ route });
  useEffect(() => {
    let alive = true,
      version = 0,
      active = false,
      again = false;
    const load = async () => {
      if (!route) return;
      if (active) {
        again = true;
        return;
      }
      active = true;
      const current = ++version;
      try {
        const data = await call(route);
        if (
          route !== "/jobs" &&
          !route.startsWith("/jobs?") &&
          Array.isArray(data.items)
        ) {
          const cursors = new Set<string>();
          while (alive && current === version && data.next_cursor) {
            if (cursors.has(data.next_cursor)) throw new Error("Cursor cycle");
            cursors.add(data.next_cursor);
            const page = await call(
              route +
                (route.includes("?") ? "&" : "?") +
                "cursor=" +
                path(data.next_cursor),
            );
            data.items.push(...page.items);
            data.next_cursor = page.next_cursor;
          }
        }
        if (alive && current === version) set({ route, data });
      } catch (error) {
        if (alive && current === version) set({ route, error });
      } finally {
        active = false;
        if (alive && again) {
          again = false;
          void load();
        }
      }
    };
    void load();
    window.addEventListener("sync-data", load);
    const timer = interval ? setInterval(load, interval) : undefined;
    return () => {
      alive = false;
      clearInterval(timer);
      window.removeEventListener("sync-data", load);
    };
  }, [route, interval]);
  const { data, error } =
    result.route === route ? result : { data: undefined, error: undefined };
  return {
    data,
    error,
    items: (data?.items || []) as Row[],
    waiting: !data && !error,
  };
}
export function useAction() {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>();
  const [receipt, setReceipt] = useState<Row>();
  const lock = useRef(false);
  async function act(
    route: string,
    body: Row | (() => Row),
    method = "POST",
    done?: (value: Row) => void,
  ) {
    if (lock.current) return;
    lock.current = true;
    setBusy(true);
    setError(undefined);
    setReceipt(undefined);
    try {
      const value = await call(
        route,
        typeof body === "function" ? body() : body,
        method,
      );
      setReceipt(value);
      done?.(value);
      refresh();
    } catch (e) {
      setError(e);
    } finally {
      setBusy(false);
      lock.current = false;
    }
  }
  return {
    busy,
    error,
    receipt,
    act,
    clear: () => {
      setReceipt(undefined);
      setError(undefined);
    },
  };
}
export function Problem({ error }: { error: unknown }) {
  const t = useText();
  if (!error) return null;
  const err = error instanceof Issue ? error : new Issue();
  const messages: Record<number, string> = {
    401: t(
      "ตรวจสอบรหัสเจ้าของระบบแล้วลองอีกครั้ง",
      "Check the owner token and sign in again.",
    ),
    403: t(
      "คุณไม่มีสิทธิ์ทำรายการนี้ หรือเซสชันหมดอายุ",
      "Access denied or session expired.",
    ),
    404: t("ไม่พบรายการนี้", "This item is unavailable."),
    409: t(
      "ข้อมูลเปลี่ยนไปแล้ว โปรดโหลดใหม่และตรวจสอบอีกครั้ง",
      "State changed. Reload and review before retrying.",
    ),
    422: t(
      "ตรวจสอบข้อกำหนด สิทธิ์ และผลการรับรอง",
      "Check prerequisites, permissions and qualification.",
    ),
    400: t("ข้อมูลไม่ถูกต้อง ตรวจสอบช่องกรอก", "Check the submitted fields."),
  };
  return (
    <div className="notice bad" role="alert">
      <CircleAlert size={17} />{" "}
      {error instanceof SyntaxError
        ? t("รูปแบบ JSON ไม่ถูกต้อง", "Invalid JSON.")
        : (err.code === "TRAINING_DISABLED"
            ? t(
                "ยังไม่ได้เปิดใช้ระบบฝึกที่ผ่านการรับรอง ไม่มีงานฝึกเริ่มทำงาน",
                "Training backend is disabled. No training job was started.",
              )
            : err.code === "HOLDOUT_RETIRED"
              ? t(
                  "ใช้ชุดทดสอบนี้แล้ว ต้องเริ่มการทดลองใหม่",
                  "This holdout was used. Start a new experiment.",
                )
              : err.code === "UNTRUSTED_CONTENT"
                ? t(
                    "ข้อมูลมีคำสั่งนอกขอบเขตหรือข้อมูลอ่อนไหว",
                    "Content contains a prohibited instruction or sensitive data.",
                  )
                : messages[err.status]) ||
          (err.status
            ? t(
                "บริการปฏิเสธคำขอ ดูรหัสด้านล่าง",
                "Request rejected. See the code below.",
              )
            : t(
                "ขาดการเชื่อมต่อ ผลคำขอยังไม่ยืนยัน โปรดลองอีกครั้ง",
                "Connection lost. Outcome unconfirmed. Retry the same request.",
              ))}{" "}
      <code>
        {err.code} {err.id}
      </code>
    </div>
  );
}
export function Load({ source }: { source: ReturnType<typeof useRemote> }) {
  const t = useText();
  if (source.error)
    return (
      <div className="stack tight">
        <Problem error={source.error} />
        <button onClick={refresh}>{t("โหลดใหม่", "Retry")}</button>
      </div>
    );
  if (source.waiting)
    return (
      <div role="status">
        <Loader size={16} /> {t("กำลังโหลด…", "Loading…")}
      </div>
    );
  return null;
}
export function Empty({ children }: { children?: React.ReactNode }) {
  const t = useText();
  return (
    <div className="empty">
      <Inbox size={24} />
      {children || t("ยังไม่มีข้อมูล", "No records yet.")}
    </div>
  );
}
export function Raw({ data, title }: { data: unknown; title?: string }) {
  const t = useText();
  return (
    <details>
      <summary>{title || t("รายละเอียดทางเทคนิค", "Technical details")}</summary>
      <pre>{JSON.stringify(data, null, 2)}</pre>
    </details>
  );
}
export function Badge({ value }: { value?: string }) {
  const t = useText(),
    s = String(value || "unknown").toLowerCase();
  const labels: Record<string, string> = {
    expired: "หมดอายุ",
    checkpointing: "กำลังบันทึกจุดพัก",
    resuming: "กำลังเริ่มต่อ",
    draft: "ฉบับร่าง",
    staged: "เตรียมแล้ว",
    canary: "ทดสอบเฉพาะกลุ่ม",
    current: "ใช้อยู่",
    disputed: "ข้อมูลขัดแย้ง",
    archived: "เก็บเข้าคลังแล้ว",
    deleted: "ลบแล้ว",
    inactive: "ไม่ได้เปิดใช้",
    retired: "สิ้นสุดการใช้งาน",
    paused: "พักอยู่",
    exhausted: "ใช้งบครบแล้ว",
    rejected_scope: "อยู่นอกขอบเขต",
    rejected_quality: "ไม่ผ่านการประเมิน",
    structurally_valid: "ผ่านการตรวจโครงสร้าง",
    evaluated: "ประเมินแล้ว",
    packaged: "จัดเตรียมรุ่นแล้ว",
    unverified: "ยังไม่ตรวจ",
    integrity_verified: "ตรวจความครบถ้วนแล้ว",
    committed: "ยืนยันแล้ว",
    qualified_for_scope: "ผ่านตามขอบเขต",
    builtin: "ติดตั้งมากับระบบ",
    executing: "กำลังแก้ไข",
    awaiting_decision: "รอการตัดสินใจ",
    blocked_resource: "รอทรัพยากร",
    integrating: "กำลังรวมผล",
    interrupted: "ถูกขัดจังหวะ",
    outcome_unknown: "ยังไม่ยืนยันผล",
    queued: "อยู่ในคิว",
    running: "กำลังทำงาน",
    pending: "รอดำเนินการ",
    unknown: "ยังไม่ทราบ",
    completed: "เสร็จแล้ว",
    succeeded: "สำเร็จ",
    failed: "ล้มเหลว",
    cancelled: "ยกเลิกแล้ว",
    canceled: "ยกเลิกแล้ว",
    cancelling: "กำลังยกเลิก",
    blocked: "ติดขัด",
    blocked_runner: "รอเครื่องทำงาน",
    blocked_model: "รอโมเดล",
    reconciling: "กำลังตรวจสอบผล",
    online: "เชื่อมต่อแล้ว",
    offline: "ออฟไลน์",
    active: "เปิดใช้งาน",
    revoked: "ถอนสิทธิ์แล้ว",
    qualified: "ผ่านการรับรอง",
    unqualified: "ยังไม่รับรอง",
    draining: "รอจบงานเดิม",
    disabled: "ปิดใช้งาน",
    enabled: "เปิดใช้งาน",
    planning: "กำลังวางแผน",
    reviewing: "กำลังตรวจงาน",
    skipped: "ข้าม",
    ready: "พร้อม",
    waiting: "กำลังรอ",
  };
  const color =
    /^(completed|succeeded|pass|online|active|ready|qualified|enabled)$/.test(s)
      ? "ok"
      : /^(failed|fail|offline|revoked|rejected_scope|rejected_quality)$/.test(
            s,
          )
        ? "bad"
        : /block|unknown|reconcil|cancel|unqualified|drain|decision|disputed|exhausted|not_run|unresolved/.test(
              s,
            )
          ? "warn"
          : /running|planning|review|executing|integrating/.test(s)
            ? "info"
            : "";
  return (
    <span className={"badge " + color} data-state={s}>
      <i className="dot" />
      {labels[s]
        ? t(labels[s], s.replaceAll("_", " "))
        : value || t("ยังไม่ทราบ", "Unknown")}
    </span>
  );
}

// Parse the event data independent of the SSE event name. On a gap resume at the last contiguous sequence.
export function useStream(route: string) {
  const [events, setEvents] = useState<Row[]>([]);
  const [state, setState] = useState("connecting");
  useEffect(() => {
    const ctrl = new AbortController();
    // Store only an opaque job cursor. Repopulate the visible tail from the
    // authorized server before reattaching, never from persisted event text.
    const storageKey = "events:" + route;
    const previous = Number(sessionStorage.getItem(storageKey));
    let hydrated = false;
    let after = 0,
      timer: ReturnType<typeof setTimeout>,
      wake: ReturnType<typeof setTimeout>;
    const read = async () => {
      try {
        if (!hydrated && Number.isSafeInteger(previous) && previous > 0) {
          const start = Math.max(0, previous - 120);
          const history = await call(
            route + "/events?format=json&after_seq=" + start + "&limit=120",
          );
          if (ctrl.signal.aborted) return;
          const rows = history.items.filter((e: Row) => e.seq <= previous);
          if (
            previous <= history.latest_event_seq &&
            rows.length === previous - start &&
            rows.every((r: Row, i: number) => r.seq === start + i + 1)
          ) {
            setEvents(rows);
            after = previous;
          }
        }
        hydrated = true;
        const res = await fetch(
          endpoint + route + "/events?after_seq=" + after,
          { signal: ctrl.signal, cache: "no-store" },
        );
        if (!res.ok || !res.body) {
          if (res.status === 401) window.dispatchEvent(new Event("expired"));
          if (res.status === 410) {
            setState("pruned");
            return;
          }
          throw new Error();
        }
        setState("live");
        const reader = res.body
          .pipeThrough(new TextDecoderStream())
          .getReader();
        let buffer = "";
        try {
          for (;;) {
            const { done, value } = await reader.read();
            if (done) break;
            buffer = (buffer + value).replaceAll("\r\n", "\n");
            const chunks = buffer.split("\n\n");
            buffer = chunks.pop() || "";
            const batch: Row[] = [];
            let next = after;
            for (const chunk of chunks) {
              const data = chunk
                .split("\n")
                .filter((l) => l.startsWith("data:"))
                .map((l) => l.slice(5))
                .join("\n");
              if (!data) continue;
              const item = JSON.parse(data);
              if (!item.seq || item.seq <= next) continue;
              if (item.seq !== next + 1) throw new Error("gap");
              next = item.seq;
              batch.push(item);
            }
            if (batch.length && !ctrl.signal.aborted) {
              after = next;
              sessionStorage.setItem(storageKey, String(after));
              setEvents((prev) => prev.concat(batch).slice(-120));
              clearTimeout(wake);
              wake = setTimeout(refresh, 300);
            }
          }
        } finally {
          void reader.cancel().catch(() => {});
        }
      } catch {}
      if (!ctrl.signal.aborted) {
        setState("retry");
        timer = setTimeout(read, 2000);
      }
    };
    void read();
    return () => {
      ctrl.abort();
      clearTimeout(timer);
      clearTimeout(wake);
    };
  }, [route]);
  return { events, state };
}
