import React, {
  Fragment,
  useCallback,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
} from "react";
import {
  Check,
  CircleAlert,
  Clock,
  Copy,
  KeyRound,
  Lock,
  Pencil,
  Plus,
  RefreshCw,
  Search,
  Trash2,
  X,
} from "lucide-react";
import "./account.css";

type Id = string | number;
type ApiKey = {
  id: Id;
  name?: string;
  expires?: string | number | null;
  revoked?: boolean;
};
type Person = {
  id?: Id;
  email?: string;
  role?: string;
  status?: string;
  start?: string;
  end?: string;
  limit?: number;
  used?: number;
};
type ActivityRecord = {
  at?: string | number | null;
  email?: string;
  event?: string;
};
type TabKey = "keys" | "users" | "activity";
type StatusTone = "ok" | "warn" | "bad" | "muted";
type KeyState = "active" | "expired" | "revoked";
type KeyStatusInfo = {
  state: KeyState;
  label: string;
  tone: StatusTone;
  expiry: Date | null;
};
type RevealedKey = { localId: number; name: string; key: string };
type FieldErrors = Partial<Record<"name" | "days" | "start" | "end" | "limit", string>>;

const TIME_ZONE = "Asia/Bangkok";
const API_BASE = "/api/v1";
const DAY_MS = 24 * 60 * 60 * 1000;
const ACTIVITY_PAGE = 40;

class ApiFailure extends Error {
  status?: number;

  constructor(message: string, status?: number) {
    super(message);
    this.name = "ApiFailure";
    this.status = status;
  }
}

function idOf(value: { id?: Id } | null | undefined) {
  return String(value?.id ?? "");
}

function toNumber(value: unknown, fallback = 0) {
  const number = Number(value);
  return Number.isFinite(number) ? number : fallback;
}

function wholeNumber(value: unknown, fallback = 0) {
  return Math.max(0, Math.trunc(toNumber(value, fallback)));
}

function wholeLimit(value: unknown) {
  return Math.min(10000, wholeNumber(value, 0));
}

function normalizeTime(value: unknown) {
  const text = String(value ?? "").trim();
  return /^([01]\d|2[0-3]):[0-5]\d$/.test(text) ? text : "";
}

function addOneHour(time: string) {
  if (!normalizeTime(time)) return "";
  const [hours, minutes] = time.split(":").map(Number);
  return `${String((hours + 1) % 24).padStart(2, "0")}:${String(minutes).padStart(2, "0")}`;
}

function asDate(value: unknown): Date | null {
  if (value === null || value === undefined || value === "") return null;
  if (value instanceof Date) return Number.isNaN(value.getTime()) ? null : value;
  if (typeof value === "number" && Number.isFinite(value)) {
    return new Date(value < 1e12 ? value * 1000 : value);
  }
  const text = String(value).trim();
  if (!text) return null;
  if (/^\d+$/.test(text)) {
    const number = Number(text);
    return new Date(number < 1e12 ? number * 1000 : number);
  }
  const date = new Date(text);
  return Number.isNaN(date.getTime()) ? null : date;
}

const numberFormatter = new Intl.NumberFormat("th-TH");
const shortDateFormatter = new Intl.DateTimeFormat("th-TH", {
  day: "numeric",
  month: "short",
  year: "numeric",
  timeZone: TIME_ZONE,
});
const longDateFormatter = new Intl.DateTimeFormat("th-TH", {
  day: "numeric",
  month: "long",
  year: "numeric",
  timeZone: TIME_ZONE,
});
const timeFormatter = new Intl.DateTimeFormat("th-TH", {
  hour: "2-digit",
  minute: "2-digit",
  hourCycle: "h23",
  timeZone: TIME_ZONE,
});
const dayKeyFormatter = new Intl.DateTimeFormat("en-CA", {
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
  timeZone: TIME_ZONE,
});

function formatNumber(value: number) {
  return numberFormatter.format(Math.max(0, Math.trunc(Number.isFinite(value) ? value : 0)));
}

function formatShortDate(date: Date | null) {
  return date ? shortDateFormatter.format(date) : "";
}

function formatLongDate(date: Date) {
  return longDateFormatter.format(date);
}

function formatTime(date: Date | null) {
  return date ? timeFormatter.format(date) : "";
}

function formatDayKey(date: Date) {
  const parts = dayKeyFormatter.formatToParts(date);
  const pick = (type: "year" | "month" | "day") =>
    parts.find((part) => part.type === type)?.value ?? "";
  return `${pick("year")}-${pick("month")}-${pick("day")}`;
}

function errorTextFrom(payload: unknown) {
  if (typeof payload === "string") return payload.trim();
  if (!payload || typeof payload !== "object") return "";
  const record = payload as Record<string, unknown>;
  if (typeof record.error === "string" && record.error.trim()) {
    return record.error.trim();
  }
  if (record.error && typeof record.error === "object") {
    const nested = record.error as Record<string, unknown>;
    if (typeof nested.message === "string" && nested.message.trim()) {
      return nested.message.trim();
    }
    if (typeof nested.error === "string" && nested.error.trim()) {
      return nested.error.trim();
    }
  }
  if (typeof record.message === "string" && record.message.trim()) {
    return record.message.trim();
  }
  return "";
}

function messageOf(error: unknown, fallback: string) {
  return error instanceof Error && error.message.trim() ? error.message : fallback;
}

async function api(
  route: string,
  options: { method?: "GET" | "POST"; body?: unknown } = {},
): Promise<unknown> {
  const method = options.method ?? "GET";
  const headers: Record<string, string> = { Accept: "application/json" };
  let body: string | undefined;

  if (method !== "GET") {
    headers["Content-Type"] = "application/json";
    body = JSON.stringify(options.body ?? {});
  }

  let response: Response;
  try {
    response = await fetch(API_BASE + route, {
      method,
      headers,
      body,
      credentials: "same-origin",
      cache: "no-store",
    });
  } catch {
    throw new ApiFailure("เชื่อมต่อเซิร์ฟเวอร์ไม่ได้ ตรวจสอบการเชื่อมต่อแล้วลองอีกครั้ง");
  }

  let text = "";
  try {
    text = await response.text();
  } catch {
    text = "";
  }

  let payload: unknown = undefined;
  if (text.trim()) {
    try {
      payload = JSON.parse(text);
    } catch {
      if (response.ok) {
        throw new ApiFailure("รูปแบบข้อมูลจากเซิร์ฟเวอร์ไม่ถูกต้อง");
      }
    }
  }

  if (!response.ok) {
    const detail = errorTextFrom(payload);
    throw new ApiFailure(detail || `คำขอไม่สำเร็จ (HTTP ${response.status})`, response.status);
  }

  return payload;
}

async function apiList<T>(route: string, invalidMessage: string): Promise<T[]> {
  const payload = await api(route);
  if (!Array.isArray(payload)) throw new ApiFailure(invalidMessage);
  return payload as T[];
}

function keyStatus(key: ApiKey, now = Date.now()): KeyStatusInfo {
  const expiry = asDate(key.expires);
  if (Boolean(key.revoked)) {
    return { state: "revoked", label: "เพิกถอนแล้ว", tone: "muted", expiry };
  }
  if (!expiry || expiry.getTime() <= now) {
    return { state: "expired", label: "หมดอายุแล้ว", tone: "warn", expiry };
  }
  return { state: "active", label: "ใช้งานได้", tone: "ok", expiry };
}

function keyDescription(key: ApiKey, info: KeyStatusInfo) {
  if (info.state === "revoked") return "คีย์นี้ถูกเพิกถอนและใช้ไม่ได้แล้ว";
  if (!info.expiry) return "ไม่ทราบวันหมดอายุ";
  const expiry = formatShortDate(info.expiry);
  if (info.state === "expired") return `หมดอายุเมื่อ ${expiry}`;
  const remaining = Math.max(1, Math.ceil((info.expiry.getTime() - Date.now()) / DAY_MS));
  return `หมดอายุ ${expiry}, เหลืออีก ${formatNumber(remaining)} วัน`;
}

function roleLabel(role: unknown) {
  if (role === "admin") return "ผู้ดูแลระบบ";
  if (role === "user") return "ผู้ใช้ทั่วไป";
  return "ไม่ทราบบทบาท";
}

function userStatusInfo(status: unknown): { label: string; tone: StatusTone } {
  if (status === "active") return { label: "ใช้งานอยู่", tone: "ok" };
  if (status === "disabled") return { label: "ถูกระงับ", tone: "bad" };
  if (status === "pending") return { label: "รอเปิดใช้งาน", tone: "warn" };
  return { label: "ไม่ทราบสถานะ", tone: "muted" };
}

function windowLabel(startRaw: unknown, endRaw: unknown) {
  const start = normalizeTime(startRaw);
  const end = normalizeTime(endRaw);
  if (!start || !end) return "ไม่ระบุช่วงเวลา";
  if (start === end) return "ได้ตลอด 24 ชั่วโมง";
  return `${start} ถึง ${end} น.`;
}

function describeActivity(rawEvent: unknown): { label: string; raw: string } {
  const raw = String(rawEvent ?? "").trim();
  if (!raw) return { label: "ไม่ระบุกิจกรรม", raw: "" };
  if (/[\u0E00-\u0E7F]/.test(raw)) return { label: raw, raw: "" };

  const key = raw
    .toLowerCase()
    .replace(/[\s.:/-]+/g, "_")
    .replace(/^_+|_+$/g, "");

  if (key.includes("key") && (key.includes("revoke") || key.includes("delete"))) {
    return { label: "เพิกถอนคีย์ API", raw: "" };
  }
  if (key.includes("key") && (key.includes("create") || key.includes("issue") || key.includes("add"))) {
    return { label: "สร้างคีย์ API", raw: "" };
  }
  if (key.includes("password") && (key.includes("change") || key.includes("update") || key.includes("reset"))) {
    return { label: "เปลี่ยนรหัสผ่าน", raw: "" };
  }
  if (key.includes("logout") || key.includes("sign_out") || key.includes("signed_out")) {
    return { label: "ออกจากระบบ", raw: "" };
  }
  if (key.includes("login") || key.includes("sign_in") || key.includes("signed_in")) {
    return { label: "เข้าสู่ระบบ", raw: "" };
  }
  if (key.includes("register") || key.includes("signup") || key.includes("sign_up")) {
    return { label: "สมัครบัญชี", raw: "" };
  }
  if (
    key.includes("user") &&
    (key.includes("update") ||
      key.includes("edit") ||
      key.includes("patch") ||
      key.includes("enable") ||
      key.includes("disable") ||
      key.includes("suspend") ||
      key.includes("activate") ||
      key.includes("status") ||
      key.includes("limit") ||
      key.includes("quota"))
  ) {
    return { label: "ปรับการตั้งค่าผู้ใช้", raw: "" };
  }
  if (key.includes("account") && (key.includes("update") || key.includes("edit") || key.includes("patch"))) {
    return { label: "แก้ไขข้อมูลบัญชี", raw: "" };
  }
  if (/[A-Za-z]/.test(raw) && /\s/.test(raw) && !raw.includes("_") && !raw.includes(".")) {
    return { label: raw, raw: "" };
  }
  return { label: "กิจกรรมในระบบ", raw };
}

async function copyToClipboard(text: string) {
  if (navigator.clipboard && window.isSecureContext) {
    try {
      await navigator.clipboard.writeText(text);
      return;
    } catch {
      // The selection fallback below also works when clipboard permission is denied.
    }
  }
  const area = document.createElement("textarea");
  area.value = text;
  area.setAttribute("readonly", "");
  area.style.position = "fixed";
  area.style.top = "0";
  area.style.left = "-9999px";
  area.style.opacity = "0";
  document.body.appendChild(area);
  area.focus();
  area.select();
  area.setSelectionRange(0, text.length);
  let copied = false;
  try {
    copied = document.execCommand("copy");
  } finally {
    area.remove();
  }
  if (!copied) throw new Error("copy failed");
}

function StatusMark({ tone, children }: { tone: StatusTone; children: React.ReactNode }) {
  return (
    <span className="pa-mark-wrap" data-tone={tone}>
      <span className="pa-mark" aria-hidden="true" />
      <span>{children}</span>
    </span>
  );
}

function LoadingRows({ label, count = 3 }: { label: string; count?: number }) {
  const patterns = ["full", "mid", "short", "mid", "full"];
  return (
    <div className="pa-loading" role="status">
      <span>{label}</span>
      {Array.from({ length: count }, (_, index) => (
        <span
          key={index}
          className={`pa-skeleton pa-skeleton--${patterns[index % patterns.length]}`}
          aria-hidden="true"
        />
      ))}
    </div>
  );
}

function RevealedKeyCard({
  item,
  onDismiss,
}: {
  item: RevealedKey;
  onDismiss: () => void;
}) {
  const titleId = `pa-reveal-${item.localId}`;
  const [copied, setCopied] = useState(false);
  const [error, setError] = useState("");
  const timer = useRef<number | null>(null);

  useEffect(
    () => () => {
      if (timer.current !== null) window.clearTimeout(timer.current);
    },
    [],
  );

  async function handleCopy() {
    setError("");
    try {
      await copyToClipboard(item.key);
      setCopied(true);
      if (timer.current !== null) window.clearTimeout(timer.current);
      timer.current = window.setTimeout(() => setCopied(false), 3200);
    } catch {
      setCopied(false);
      setError("คัดลอกอัตโนมัติไม่สำเร็จ กรุณาเลือกข้อความคีย์แล้วคัดลอกเอง");
    }
  }

  return (
    <section className="pa-reveal" aria-labelledby={titleId}>
      <div className="pa-reveal-head">
        <div>
          <p className="pa-reveal-kicker">คีย์ใหม่ พร้อมใช้งาน</p>
          <h3 id={titleId}>{item.name || "คีย์ API"}</h3>
        </div>
        <button
          type="button"
          className="pa-reveal-close"
          onClick={onDismiss}
          aria-label={`ซ่อนคีย์ ${item.name || "API"}`}
          title="ซ่อนคีย์"
        >
          <X size={18} strokeWidth={1.8} aria-hidden="true" />
        </button>
      </div>
      <p className="pa-reveal-note">
        คัดลอกคีย์นี้ไปเก็บไว้ในที่ปลอดภัยก่อนปิดหน้านี้ ระบบจะแสดงคีย์เต็มเพียงครั้งเดียว
      </p>
      <div className="pa-secret">
        <code>{item.key}</code>
        <button type="button" className="pa-reveal-copy" onClick={() => void handleCopy()}>
          {copied ? (
            <Check size={16} strokeWidth={2} aria-hidden="true" />
          ) : (
            <Copy size={16} strokeWidth={1.8} aria-hidden="true" />
          )}
          <span>{copied ? "คัดลอกแล้ว" : "คัดลอกคีย์"}</span>
        </button>
      </div>
      <div className="pa-reveal-foot">
        <span role="status" aria-live="polite">
          {copied ? "คัดลอกคีย์ไปยังคลิปบอร์ดแล้ว" : ""}
        </span>
        {error ? (
          <span className="pa-reveal-error" role="alert">
            <CircleAlert size={14} strokeWidth={1.8} aria-hidden="true" />
            {error}
          </span>
        ) : null}
      </div>
    </section>
  );
}

function UserEditor({
  user,
  onCancel,
  onSaved,
}: {
  user: Person;
  onCancel: () => void;
  onSaved: (message: string) => void;
}) {
  const uid = useId().replace(/:/g, "");
  const startId = `${uid}-start`;
  const endId = `${uid}-end`;
  const limitId = `${uid}-limit`;
  const limitHelpId = `${uid}-limit-help`;

  const initialStart = normalizeTime(user.start);
  const initialEnd = normalizeTime(user.end);
  const [status, setStatus] = useState(
    user.status === "active" || user.status === "disabled" || user.status === "pending"
      ? user.status
      : "pending",
  );
  const [start, setStart] = useState(initialStart);
  const [end, setEnd] = useState(initialEnd);
  const [allDay, setAllDay] = useState(Boolean(initialStart) && initialStart === initialEnd);
  const [limit, setLimit] = useState(String(wholeLimit(user.limit)));
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [fields, setFields] = useState<FieldErrors>({});

  function changeAllDay(checked: boolean) {
    setAllDay(checked);
    if (checked) {
      setEnd(start);
    } else if (start && end === start) {
      setEnd(addOneHour(start));
    }
    setFields((current) => ({ ...current, start: undefined, end: undefined }));
  }

  function handleSubmit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy) return;

    const next: FieldErrors = {};
    const finalEnd = allDay ? start : end;
    const trimmedLimit = limit.trim();

    if (!normalizeTime(start)) next.start = "ระบุเวลาเริ่มในรูปแบบ 24 ชั่วโมง";
    if (!allDay && !normalizeTime(finalEnd)) next.end = "ระบุเวลาสิ้นสุดในรูปแบบ 24 ชั่วโมง";
    if (!/^\d+$/.test(trimmedLimit)) {
      next.limit = "ใส่จำนวนเต็มตั้งแต่ 0 ถึง 10000";
    } else {
      const amount = Number(trimmedLimit);
      if (amount < 0 || amount > 10000) next.limit = "โควต้าต้องอยู่ระหว่าง 0 ถึง 10000 ครั้ง";
    }

    setFields(next);
    setError("");
    if (Object.keys(next).length) {
      const first = next.start ? startId : next.end ? endId : limitId;
      document.getElementById(first)?.focus();
      return;
    }

    setBusy(true);
    void (async () => {
      try {
        await api(`/admin/users/${encodeURIComponent(String(user.id ?? ""))}`, {
          method: "POST",
          body: {
            status,
            start,
            end: finalEnd,
            limit: Number(trimmedLimit),
          },
        });
        onSaved(`บันทึกการตั้งค่าของ ${user.email || "ผู้ใช้"} แล้ว`);
      } catch (failure) {
        setError(messageOf(failure, "บันทึกการตั้งค่าไม่สำเร็จ กรุณาลองอีกครั้ง"));
        setBusy(false);
      }
    })();
  }

  return (
    <div className="pa-editbox">
      <h3>แก้ไขสิทธิ์ของ {user.email || "ผู้ใช้"}</h3>
      <p className="pa-edit-intro">
        เลือกสถานะ ช่วงเวลาที่เรียกผ่าน IDE และโควต้ารายวัน การเปลี่ยนแปลงมีผลกับบัญชีนี้ทันทีหลังบันทึก
      </p>
      <form onSubmit={handleSubmit} noValidate>
        <fieldset className="pa-edit-fieldset" disabled={busy}>
          <legend className="pa-sr">การตั้งค่าผู้ใช้</legend>
          <div className="pa-edit-grid">
            <div className="pa-field">
              <label className="pa-label" htmlFor={`${uid}-status`}>
                สถานะบัญชี
              </label>
              <select
                id={`${uid}-status`}
                value={status}
                onChange={(event) =>
                  setStatus(event.target.value as "active" | "disabled" | "pending")
                }
              >
                <option value="active">ใช้งานอยู่</option>
                <option value="disabled">ถูกระงับ</option>
                <option value="pending">รอเปิดใช้งาน</option>
              </select>
            </div>

            <div className="pa-field">
              <label className="pa-label" htmlFor={startId}>
                เริ่มเรียกได้ (เวลาไทย)
              </label>
              <input
                id={startId}
                type="time"
                value={start}
                onChange={(event) => {
                  const value = event.target.value;
                  setStart(value);
                  if (allDay) setEnd(value);
                  setFields((current) => ({ ...current, start: undefined }));
                }}
                aria-invalid={Boolean(fields.start)}
                aria-describedby={fields.start ? `${startId}-error` : undefined}
                required
              />
              {fields.start ? (
                <p className="pa-fielderror" id={`${startId}-error`} role="alert">
                  {fields.start}
                </p>
              ) : null}
            </div>

            <div className="pa-field">
              <label className="pa-label" htmlFor={endId}>
                สิ้นสุด (เวลาไทย)
              </label>
              <input
                id={endId}
                type="time"
                value={allDay ? start : end}
                onChange={(event) => {
                  setEnd(event.target.value);
                  setFields((current) => ({ ...current, end: undefined }));
                }}
                disabled={allDay}
                aria-invalid={Boolean(fields.end)}
                aria-describedby={fields.end ? `${endId}-error` : undefined}
                required
              />
              {fields.end ? (
                <p className="pa-fielderror" id={`${endId}-error`} role="alert">
                  {fields.end}
                </p>
              ) : null}
            </div>

            <div className="pa-field">
              <label className="pa-label" htmlFor={limitId}>
                โควต้ารายวัน (ครั้ง)
              </label>
              <input
                id={limitId}
                type="number"
                inputMode="numeric"
                min={0}
                max={10000}
                step={1}
                value={limit}
                onChange={(event) => {
                  setLimit(event.target.value);
                  setFields((current) => ({ ...current, limit: undefined }));
                }}
                aria-invalid={Boolean(fields.limit)}
                aria-describedby={`${limitHelpId}${fields.limit ? ` ${limitId}-error` : ""}`}
                required
              />
              <p className="pa-help" id={limitHelpId}>
                ตั้งเป็น 0 เพื่อหยุดเรียกผ่าน IDE ชั่วคราว
              </p>
              {fields.limit ? (
                <p className="pa-fielderror" id={`${limitId}-error`} role="alert">
                  {fields.limit}
                </p>
              ) : null}
            </div>
          </div>

          <div className="pa-edit-all">
            <label className="pa-check">
              <input
                type="checkbox"
                checked={allDay}
                onChange={(event) => changeAllDay(event.target.checked)}
              />
              <span>เรียกได้ตลอด 24 ชั่วโมง</span>
            </label>
          </div>
          <p className="pa-edit-hint">
            เริ่มเท่ากับสิ้นสุดหมายถึงใช้ได้ทั้งวัน ระบบคิดเวลาไทยเป็นหลัก โควต้านี้ไม่รวมการเปิดหน้าแดชบอร์ด
          </p>
        </fieldset>

        {error ? (
          <div className="pa-alert" role="alert">
            <CircleAlert size={16} strokeWidth={1.8} aria-hidden="true" />
            <span>{error}</span>
          </div>
        ) : null}

        <div className="pa-edit-actions">
          <button type="submit" className="pa-btn pa-btn--primary" disabled={busy}>
            {busy ? "กำลังบันทึก…" : "บันทึกการตั้งค่า"}
          </button>
          <button type="button" className="pa-btn pa-btn--quiet" onClick={onCancel} disabled={busy}>
            ยกเลิก
          </button>
        </div>
      </form>
    </div>
  );
}

export default function Account({ me, refresh }: { me: any; refresh: () => void }) {
  const baseId = useId().replace(/:/g, "");
  const account = (me && typeof me === "object" ? me : {}) as Person;
  const isAdmin = account.role === "admin";
  const accountId = idOf(account);

  const [keys, setKeys] = useState<ApiKey[]>([]);
  const [keysLoaded, setKeysLoaded] = useState(false);
  const [keysLoading, setKeysLoading] = useState(true);
  const [keysError, setKeysError] = useState("");
  const [keysNotice, setKeysNotice] = useState("");

  const [users, setUsers] = useState<Person[]>([]);
  const [usersLoaded, setUsersLoaded] = useState(false);
  const [usersLoading, setUsersLoading] = useState(false);
  const [usersError, setUsersError] = useState("");
  const [usersNotice, setUsersNotice] = useState("");
  const [userQuery, setUserQuery] = useState("");
  const [statusFilter, setStatusFilter] = useState<"all" | "active" | "disabled" | "pending">("all");
  const [editingId, setEditingId] = useState<string | null>(null);

  const [activity, setActivity] = useState<ActivityRecord[]>([]);
  const [activityLoaded, setActivityLoaded] = useState(false);
  const [activityLoading, setActivityLoading] = useState(false);
  const [activityError, setActivityError] = useState("");
  const [activityLimit, setActivityLimit] = useState(ACTIVITY_PAGE);

  const [tab, setTab] = useState<TabKey>("keys");
  const activeTab: TabKey = isAdmin ? tab : "keys";
  const [refreshing, setRefreshing] = useState(false);

  const [keyName, setKeyName] = useState("");
  const [keyDays, setKeyDays] = useState("30");
  const [createBusy, setCreateBusy] = useState(false);
  const [createError, setCreateError] = useState("");
  const [createFields, setCreateFields] = useState<FieldErrors>({});
  const [createdNotice, setCreatedNotice] = useState("");
  const [revealed, setRevealed] = useState<RevealedKey[]>([]);
  const [confirmingId, setConfirmingId] = useState<string | null>(null);
  const [revokingId, setRevokingId] = useState<string | null>(null);
  const [keyActionError, setKeyActionError] = useState<{ id: string; message: string } | null>(
    null,
  );

  const nameRef = useRef<HTMLInputElement>(null);
  const daysRef = useRef<HTMLInputElement>(null);
  const localIdRef = useRef(0);
  const keysSeq = useRef(0);
  const usersSeq = useRef(0);
  const activitySeq = useRef(0);

  const notifyParent = useCallback(() => {
    try {
      refresh();
    } catch {
      // Local account data still refreshes when the parent callback is unavailable.
    }
  }, [refresh]);

  const loadKeys = useCallback(async () => {
    const seq = ++keysSeq.current;
    setKeysLoading(true);
    setKeysError("");
    try {
      const list = await apiList<ApiKey>("/keys", "รูปแบบรายการคีย์จากเซิร์ฟเวอร์ไม่ถูกต้อง");
      if (seq !== keysSeq.current) return;
      setKeys(list);
      setKeysLoaded(true);
    } catch (failure) {
      if (seq !== keysSeq.current) return;
      setKeysError(messageOf(failure, "โหลดรายการคีย์ไม่สำเร็จ กรุณาลองอีกครั้ง"));
    } finally {
      if (seq === keysSeq.current) setKeysLoading(false);
    }
  }, []);

  const loadUsers = useCallback(async () => {
    if (!isAdmin) return;
    const seq = ++usersSeq.current;
    setUsersLoading(true);
    setUsersError("");
    try {
      const list = await apiList<Person>(
        "/admin/users",
        "รูปแบบรายชื่อผู้ใช้จากเซิร์ฟเวอร์ไม่ถูกต้อง",
      );
      if (seq !== usersSeq.current) return;
      setUsers(list);
      setUsersLoaded(true);
    } catch (failure) {
      if (seq !== usersSeq.current) return;
      setUsersError(messageOf(failure, "โหลดรายชื่อผู้ใช้ไม่สำเร็จ กรุณาลองอีกครั้ง"));
    } finally {
      if (seq === usersSeq.current) setUsersLoading(false);
    }
  }, [isAdmin]);

  const loadActivity = useCallback(async () => {
    if (!isAdmin) return;
    const seq = ++activitySeq.current;
    setActivityLoading(true);
    setActivityError("");
    try {
      const list = await apiList<ActivityRecord>(
        "/admin/activity",
        "รูปแบบบันทึกกิจกรรมจากเซิร์ฟเวอร์ไม่ถูกต้อง",
      );
      if (seq !== activitySeq.current) return;
      setActivity(list);
      setActivityLoaded(true);
    } catch (failure) {
      if (seq !== activitySeq.current) return;
      setActivityError(messageOf(failure, "โหลดบันทึกกิจกรรมไม่สำเร็จ กรุณาลองอีกครั้ง"));
    } finally {
      if (seq === activitySeq.current) setActivityLoading(false);
    }
  }, [isAdmin]);

  useEffect(() => {
    void loadKeys();
  }, [loadKeys]);

  useEffect(() => {
    if (isAdmin) {
      void loadUsers();
      void loadActivity();
      return;
    }
    usersSeq.current += 1;
    activitySeq.current += 1;
    setUsers([]);
    setUsersLoaded(false);
    setUsersLoading(false);
    setUsersError("");
    setUsersNotice("");
    setEditingId(null);
    setUserQuery("");
    setStatusFilter("all");
    setActivity([]);
    setActivityLoaded(false);
    setActivityLoading(false);
    setActivityError("");
    setActivityLimit(ACTIVITY_PAGE);
    setTab("keys");
  }, [isAdmin, loadUsers, loadActivity]);

  useEffect(
    () => () => {
      keysSeq.current += 1;
      usersSeq.current += 1;
      activitySeq.current += 1;
    },
    [],
  );

  const sortedKeys = useMemo(() => {
    const now = Date.now();
    const rank: Record<KeyState, number> = { active: 0, expired: 1, revoked: 2 };
    return [...keys].sort((left, right) => {
      const a = keyStatus(left, now);
      const b = keyStatus(right, now);
      if (rank[a.state] !== rank[b.state]) return rank[a.state] - rank[b.state];
      if (a.expiry && b.expiry && a.expiry.getTime() !== b.expiry.getTime()) {
        return a.expiry.getTime() - b.expiry.getTime();
      }
      if (Boolean(a.expiry) !== Boolean(b.expiry)) return a.expiry ? -1 : 1;
      return String(left.name ?? "").localeCompare(String(right.name ?? ""), "th");
    });
  }, [keys]);

  const usableKeyCount = useMemo(
    () => sortedKeys.filter((key) => keyStatus(key).state === "active").length,
    [sortedKeys],
  );

  const filteredUsers = useMemo(() => {
    const query = userQuery.trim().toLowerCase();
    return users.filter((user) => {
      const matchesQuery = !query || String(user.email ?? "").toLowerCase().includes(query);
      const matchesStatus = statusFilter === "all" || user.status === statusFilter;
      return matchesQuery && matchesStatus;
    });
  }, [users, userQuery, statusFilter]);

  const sortedActivity = useMemo(() => {
    return activity
      .map((record, index) => ({ record, index, date: asDate(record.at) }))
      .sort((left, right) => {
        if (!left.date && !right.date) return left.index - right.index;
        if (!left.date) return 1;
        if (!right.date) return -1;
        return right.date.getTime() - left.date.getTime() || left.index - right.index;
      });
  }, [activity]);

  const activityGroups = useMemo(() => {
    const visible = sortedActivity.slice(0, activityLimit);
    const groups: { key: string; label: string; items: typeof visible }[] = [];
    for (const entry of visible) {
      const key = entry.date ? formatDayKey(entry.date) : "unknown";
      const last = groups[groups.length - 1];
      if (last && last.key === key) {
        last.items.push(entry);
      } else {
        groups.push({
          key,
          label: entry.date ? formatLongDate(entry.date) : "ไม่ระบุวันที่",
          items: [entry],
        });
      }
    }
    return groups;
  }, [sortedActivity, activityLimit]);

  const tabs: {
    id: TabKey;
    label: string;
    count: string;
    countAria: string;
  }[] = [
    {
      id: "keys",
      label: "คีย์ API",
      count: keysLoaded ? formatNumber(usableKeyCount) : "…",
      countAria: keysLoaded
        ? `ใช้งานได้ ${formatNumber(usableKeyCount)} คีย์`
        : "กำลังโหลดจำนวนคีย์",
    },
    {
      id: "users",
      label: "ผู้ใช้ในระบบ",
      count: usersLoaded ? formatNumber(users.length) : "…",
      countAria: usersLoaded
        ? `ทั้งหมด ${formatNumber(users.length)} รายการ`
        : "กำลังโหลดจำนวนผู้ใช้",
    },
    {
      id: "activity",
      label: "บันทึกกิจกรรม",
      count: activityLoaded ? formatNumber(activity.length) : "…",
      countAria: activityLoaded
        ? `ทั้งหมด ${formatNumber(activity.length)} รายการ`
        : "กำลังโหลดจำนวนกิจกรรม",
    },
  ];

  function handleTabKeys(event: React.KeyboardEvent<HTMLDivElement>) {
    const currentIndex = tabs.findIndex((item) => item.id === activeTab);
    if (currentIndex < 0) return;
    let next = currentIndex;
    if (event.key === "ArrowRight") next = (currentIndex + 1) % tabs.length;
    else if (event.key === "ArrowLeft") next = (currentIndex - 1 + tabs.length) % tabs.length;
    else if (event.key === "Home") next = 0;
    else if (event.key === "End") next = tabs.length - 1;
    else return;

    event.preventDefault();
    const nextId = tabs[next].id;
    setTab(nextId);
    window.requestAnimationFrame(() => document.getElementById(`pa-tab-${nextId}`)?.focus());
  }

  async function refreshAll() {
    if (refreshing) return;
    setRefreshing(true);
    notifyParent();
    const jobs: Promise<void>[] = [loadKeys()];
    if (isAdmin) jobs.push(loadUsers(), loadActivity());
    await Promise.allSettled(jobs);
    setRefreshing(false);
  }

  async function handleCreateKey(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (createBusy) return;

    const name = keyName.trim();
    const daysText = keyDays.trim();
    const days = Number(daysText);
    const next: FieldErrors = {};

    if (!name) next.name = "ตั้งชื่อคีย์เพื่อให้รู้ว่าคีย์นี้ใช้กับอะไร";
    else if (name.length > 80) next.name = "ชื่อคีย์ต้องไม่เกิน 80 ตัวอักษร";
    if (!/^\d+$/.test(daysText) || !Number.isInteger(days) || days < 1 || days > 90) {
      next.days = "อายุคีย์ต้องเป็นจำนวนเต็ม 1 ถึง 90 วัน";
    }

    setCreateFields(next);
    setCreateError("");
    if (next.name) {
      nameRef.current?.focus();
      return;
    }
    if (next.days) {
      daysRef.current?.focus();
      return;
    }

    setCreateBusy(true);
    setCreatedNotice("");
    try {
      const payload = await api("/keys", { method: "POST", body: { name, days } });
      const keyValue =
        payload && typeof payload === "object"
          ? (payload as Record<string, unknown>).key
          : undefined;

      if (typeof keyValue !== "string" || !keyValue) {
        void loadKeys();
        throw new ApiFailure("เซิร์ฟเวอร์ไม่ได้ส่งคีย์กลับมา ตรวจสอบรายการคีย์ก่อนลองอีกครั้ง");
      }

      const localId = ++localIdRef.current;
      setRevealed((current) => [{ localId, name, key: keyValue }, ...current]);
      setKeyName("");
      setKeyDays(String(days));
      setCreateFields({});
      setCreatedNotice(`สร้างคีย์ ${name} แล้ว คีย์ใหม่อยู่ด้านบน`);
      notifyParent();
      void loadKeys();
    } catch (failure) {
      setCreateError(messageOf(failure, "สร้างคีย์ไม่สำเร็จ กรุณาลองอีกครั้ง"));
    } finally {
      setCreateBusy(false);
    }
  }

  async function handleRevokeKey(key: ApiKey) {
    const keyId = idOf(key);
    if (revokingId || !keyId) return;
    setRevokingId(keyId);
    setKeysNotice("");
    setKeyActionError(null);
    try {
      await api(`/keys/${encodeURIComponent(keyId)}/revoke`, { method: "POST", body: {} });
      setKeys((current) =>
        current.map((item) => (idOf(item) === keyId ? { ...item, revoked: true } : item)),
      );
      setConfirmingId(null);
      setKeysNotice(`เพิกถอนคีย์ “${key.name || "ไม่มีชื่อ"}” แล้ว`);
      notifyParent();
      void loadKeys();
    } catch (failure) {
      setKeyActionError({
        id: keyId,
        message: messageOf(failure, "เพิกถอนคีย์ไม่สำเร็จ กรุณาลองอีกครั้ง"),
      });
    } finally {
      setRevokingId(null);
    }
  }

  function handleUserSaved(message: string) {
    setEditingId(null);
    setUsersNotice(message);
    notifyParent();
    void loadUsers();
    void loadActivity();
  }

  function clearUserFilters() {
    setUserQuery("");
    setStatusFilter("all");
  }

  function openUserEditor(user: Person) {
    const id = idOf(user);
    if (!id) return;
    setEditingId(id);
    setUsersNotice("");
  }

  const showAdminTabs = isAdmin;

  const identityRole = roleLabel(account.role);
  const identityStatus = userStatusInfo(account.status);
  const monogram =
    String(account.email ?? "")
      .trim()
      .match(/[A-Za-z0-9\u0E00-\u0E7F]/)?.[0]
      ?.toUpperCase() ?? "บ";

  const hasLimit = account.limit !== undefined && account.limit !== null;
  const limitValue = hasLimit ? wholeLimit(account.limit) : 0;
  const usedValue = wholeNumber(account.used);
  const quotaPaused = hasLimit && limitValue === 0;
  const quotaOver = hasLimit && limitValue > 0 && usedValue > limitValue;
  const quotaFull = hasLimit && limitValue > 0 && usedValue === limitValue;
  const quotaPercent =
    hasLimit && limitValue > 0 ? Math.min(100, Math.max(0, (usedValue / limitValue) * 100)) : 0;
  const quotaTone = quotaOver ? "over" : quotaFull ? "full" : "ok";

  return (
    <div className="pa" aria-busy={refreshing}>
      <header className="pa-masthead">
        <div className="pa-masthead-copy">
          <p className="pa-kicker">บัญชีผู้ใช้</p>
          <h1>คีย์และการเข้าถึง</h1>
          <p className="pa-lede">
            สร้างคีย์สำหรับ IDE ตรวจดูโควต้ารายวัน และดูว่าบัญชีนี้เรียกใช้งานได้ในช่วงเวลาใด
          </p>
        </div>
        <button
          type="button"
          className="pa-btn pa-btn--quiet pa-refresh"
          onClick={() => void refreshAll()}
          disabled={refreshing}
        >
          <RefreshCw size={16} strokeWidth={1.8} aria-hidden="true" />
          <span>{refreshing ? "กำลังอัปเดต…" : "อัปเดตข้อมูล"}</span>
        </button>
      </header>

      <div className="pa-layout">
        <aside className="pa-side" aria-label="สรุปบัญชี">
          <section className="pa-block pa-identity" aria-label="ข้อมูลบัญชี">
            <span className="pa-monogram" aria-hidden="true">
              {monogram}
            </span>
            <div className="pa-identity-copy">
              <strong className="pa-email">{account.email || "ไม่พบอีเมลของบัญชี"}</strong>
              <div className="pa-identity-meta">
                <span>{identityRole}</span>
                <StatusMark tone={identityStatus.tone}>{identityStatus.label}</StatusMark>
              </div>
            </div>
          </section>

          <section className="pa-block" aria-labelledby={`${baseId}-quota-title`}>
            <h2 className="pa-block-title" id={`${baseId}-quota-title`}>
              <Clock size={15} strokeWidth={1.8} aria-hidden="true" />
              โควต้ารายวัน
            </h2>
            {!hasLimit ? (
              <>
                <p className="pa-paused-title">ยังไม่แสดงโควต้า</p>
                <p className="pa-meter-note">ระบบไม่ได้ส่งข้อมูลโควต้าของบัญชีนี้มา</p>
              </>
            ) : quotaPaused ? (
              <>
                <p className="pa-paused-title">พักการเรียกผ่าน IDE ชั่วคราว</p>
                <p className="pa-meter-note">
                  ผู้ดูแลตั้งโควต้าเป็น 0
                  <br />
                  บัญชีนี้จึงเรียกผ่าน IDE ไม่ได้
                  <br />
                  จนกว่าจะเปลี่ยนค่า
                </p>
              </>
            ) : (
              <>
                <p className="pa-quota-figure">
                  <strong>{formatNumber(usedValue)}</strong>
                  <span>จาก {formatNumber(limitValue)} ครั้ง</span>
                </p>
                <div
                  className="pa-meter"
                  data-tone={quotaTone}
                  role="progressbar"
                  aria-label="โควต้าการเรียกผ่าน IDE รายวันที่ใช้ไป"
                  aria-valuemin={0}
                  aria-valuemax={limitValue}
                  aria-valuenow={Math.min(usedValue, limitValue)}
                  aria-valuetext={`ใช้ไป ${formatNumber(usedValue)} จาก ${formatNumber(limitValue)} ครั้ง`}
                >
                  <span style={{ width: `${quotaPercent}%` }} />
                </div>
                <p className="pa-meter-note">
                  {quotaOver
                    ? `เกินโควต้าที่กำหนดไว้ ${formatNumber(usedValue - limitValue)} ครั้ง`
                    : quotaFull
                      ? "ใช้ครบโควต้าของวันนี้แล้ว"
                      : `เหลืออีก ${formatNumber(limitValue - usedValue)} ครั้งในวันนี้`}
                </p>
              </>
            )}
            <p className="pa-side-note">
              นับเฉพาะการเรียกผ่าน IDE
              <br />
              ไม่รวมการเปิดหน้าแดชบอร์ด
            </p>
          </section>

          <section className="pa-block" aria-labelledby={`${baseId}-window-title`}>
            <h2 className="pa-block-title" id={`${baseId}-window-title`}>
              ช่วงเวลาที่เรียกได้
            </h2>
            <p className="pa-window-value">{windowLabel(account.start, account.end)}</p>
            <p className="pa-side-note">ระบบใช้เวลาไทยเป็นหลักสำหรับช่วงเวลารายวัน</p>
          </section>
        </aside>

        <div className="pa-main">
          {showAdminTabs ? (
            <div
              className="pa-tabs"
              role="tablist"
              aria-label="ส่วนจัดการบัญชี"
              onKeyDown={handleTabKeys}
            >
              {tabs.map((item) => (
                <button
                  key={item.id}
                  id={`pa-tab-${item.id}`}
                  type="button"
                  role="tab"
                  className="pa-tab"
                  aria-selected={activeTab === item.id}
                  aria-controls={`pa-panel-${item.id}`}
                  tabIndex={activeTab === item.id ? 0 : -1}
                  onClick={() => setTab(item.id)}
                >
                  <span>{item.label}</span>
                  <span className="pa-tab-count" aria-hidden="true">
                    {item.count}
                  </span>
                  <span className="pa-sr">{item.countAria}</span>
                </button>
              ))}
            </div>
          ) : null}

          <section
            key={activeTab}
            id={`pa-panel-${activeTab}`}
            className="pa-panel"
            role={showAdminTabs ? "tabpanel" : undefined}
            aria-labelledby={showAdminTabs ? `pa-tab-${activeTab}` : undefined}
            aria-label={showAdminTabs ? undefined : "คีย์ API"}
            tabIndex={0}
          >
            {activeTab === "keys" ? (
              <>
                <div className="pa-panel-head">
                  <div>
                    <h2>คีย์ API สำหรับ IDE</h2>
                    <p>
                      สร้างคีย์เพื่อเชื่อม IDE เข้ากับบัญชีนี้ แต่ละคีย์แสดงเต็มเพียงครั้งเดียวหลังสร้าง
                      และกู้คืนไม่ได้หลังเพิกถอน
                    </p>
                  </div>
                  {keysLoaded ? (
                    <p className="pa-panel-count">
                      <strong>{formatNumber(usableKeyCount)}</strong> คีย์ที่ใช้งานได้
                    </p>
                  ) : null}
                </div>

                <section className="pa-create" aria-labelledby={`${baseId}-create-title`}>
                  <div className="pa-create-head">
                    <h3 id={`${baseId}-create-title`}>สร้างคีย์ใหม่</h3>
                    <p className="pa-create-lede">
                      <span>ตั้งชื่อแยกตามเครื่องหรือโปรเจกต์</span>{" "}
                      <span>เลือกอายุคีย์ได้ 1 ถึง 90 วัน</span>
                    </p>
                  </div>
                  <form className="pa-create-form" onSubmit={handleCreateKey} noValidate>
                    <div className="pa-fieldgroup">
                      <label className="pa-label" htmlFor={`${baseId}-key-name`}>
                        ชื่อคีย์
                      </label>
                      <input
                        ref={nameRef}
                        id={`${baseId}-key-name`}
                        type="text"
                        value={keyName}
                        onChange={(event) => {
                          setKeyName(event.target.value);
                          setCreateFields((current) => ({ ...current, name: undefined }));
                        }}
                        placeholder="เช่น IDE เครื่องทำงาน"
                        maxLength={80}
                        autoComplete="off"
                        spellCheck={false}
                        aria-invalid={Boolean(createFields.name)}
                        aria-describedby={
                          createFields.name ? `${baseId}-key-name-error` : undefined
                        }
                      />
                      {createFields.name ? (
                        <p
                          className="pa-fielderror"
                          id={`${baseId}-key-name-error`}
                          role="alert"
                        >
                          {createFields.name}
                        </p>
                      ) : null}
                    </div>

                    <fieldset className="pa-days">
                      <legend className="pa-label">อายุคีย์ (วัน)</legend>
                      <div className="pa-days-control">
                        <input
                          ref={daysRef}
                          id={`${baseId}-key-days`}
                          className="pa-days-input"
                          type="number"
                          inputMode="numeric"
                          min={1}
                          max={90}
                          step={1}
                          value={keyDays}
                          onChange={(event) => {
                            setKeyDays(event.target.value);
                            setCreateFields((current) => ({ ...current, days: undefined }));
                          }}
                          aria-label="อายุคีย์เป็นจำนวนวัน"
                          aria-invalid={Boolean(createFields.days)}
                          aria-describedby={
                            createFields.days ? `${baseId}-key-days-error` : undefined
                          }
                        />
                        <div className="pa-presets" role="group" aria-label="เลือกอายุคีย์ล่วงหน้า">
                          {[7, 30, 60, 90].map((preset) => (
                            <button
                              key={preset}
                              type="button"
                              className="pa-preset"
                              aria-pressed={Number(keyDays) === preset}
                              onClick={() => {
                                setKeyDays(String(preset));
                                setCreateFields((current) => ({ ...current, days: undefined }));
                              }}
                            >
                              {preset} วัน
                            </button>
                          ))}
                        </div>
                      </div>
                      {createFields.days ? (
                        <p
                          className="pa-fielderror"
                          id={`${baseId}-key-days-error`}
                          role="alert"
                        >
                          {createFields.days}
                        </p>
                      ) : null}
                    </fieldset>

                    <div className="pa-create-action">
                      <button
                        type="submit"
                        className="pa-btn pa-btn--primary pa-create-submit"
                        disabled={createBusy}
                      >
                        <Plus size={16} strokeWidth={2} aria-hidden="true" />
                        <span>{createBusy ? "กำลังสร้างคีย์…" : "สร้างคีย์"}</span>
                      </button>
                    </div>
                  </form>
                  {createError ? (
                    <div className="pa-alert" role="alert">
                      <CircleAlert size={16} strokeWidth={1.8} aria-hidden="true" />
                      <span>{createError}</span>
                    </div>
                  ) : null}
                </section>

                <p className="pa-sr" role="status" aria-live="polite">
                  {createdNotice}
                </p>

                {revealed.length > 0 ? (
                  <div className="pa-reveals" aria-label="คีย์ที่เพิ่งสร้าง">
                    {revealed.map((item) => (
                      <RevealedKeyCard
                        key={item.localId}
                        item={item}
                        onDismiss={() =>
                          setRevealed((current) =>
                            current.filter((entry) => entry.localId !== item.localId),
                          )
                        }
                      />
                    ))}
                  </div>
                ) : null}

                <div className="pa-subhead">
                  <h3>คีย์ทั้งหมด</h3>
                  <p>เรียงคีย์ที่ใช้งานได้ก่อน ตามด้วยคีย์ที่หมดอายุและถูกเพิกถอน</p>
                </div>

                {keysNotice ? (
                  <p className="pa-notice" role="status">
                    <Check size={16} strokeWidth={2} aria-hidden="true" />
                    {keysNotice}
                  </p>
                ) : null}

                {keysError ? (
                  <div className="pa-alert" role="alert">
                    <CircleAlert size={16} strokeWidth={1.8} aria-hidden="true" />
                    <span>{keysError}</span>
                    <button
                      type="button"
                      className="pa-btn pa-btn--quiet pa-btn--small"
                      onClick={() => void loadKeys()}
                    >
                      ลองอีกครั้ง
                    </button>
                  </div>
                ) : null}

                {keysLoading && keysLoaded ? (
                  <p className="pa-updating" role="status">
                    กำลังอัปเดตรายการคีย์…
                  </p>
                ) : null}

                {keysLoading && !keysLoaded ? (
                  <LoadingRows label="กำลังโหลดรายการคีย์…" />
                ) : null}

                {keysLoaded && !sortedKeys.length && !keysError ? (
                  <div className="pa-empty">
                    <span className="pa-empty-icon" aria-hidden="true">
                      <KeyRound size={20} strokeWidth={1.8} />
                    </span>
                    <div>
                      <h3>ยังไม่มีคีย์ API</h3>
                      <p>สร้างคีย์แรกด้านบนเพื่อเชื่อม IDE เข้ากับบัญชีนี้</p>
                    </div>
                  </div>
                ) : null}

                {keysLoaded && sortedKeys.length > 0 ? (
                  <ul className="pa-keylist">
                    {sortedKeys.map((key, index) => {
                      const keyId = idOf(key);
                      const info = keyStatus(key);
                      const confirming = confirmingId === keyId;
                      const revoking = revokingId === keyId;
                      return (
                        <li
                          key={keyId || `key-${index}`}
                          className="pa-keyrow"
                          aria-busy={revoking}
                        >
                          <div className="pa-keyrow-main">
                            <div className="pa-keyrow-title">
                              <strong>{key.name || "คีย์ไม่มีชื่อ"}</strong>
                              <StatusMark tone={info.tone}>{info.label}</StatusMark>
                            </div>
                            <p className="pa-keyrow-meta">{keyDescription(key, info)}</p>
                          </div>

                          {info.state !== "revoked" && !confirming ? (
                            <button
                              type="button"
                              className="pa-btn pa-btn--danger-quiet"
                              onClick={() => {
                                setConfirmingId(keyId);
                                setKeyActionError(null);
                                setKeysNotice("");
                              }}
                              disabled={Boolean(revokingId)}
                              aria-label={`เพิกถอนคีย์ ${key.name || "ไม่มีชื่อ"}`}
                            >
                              <Trash2 size={15} strokeWidth={1.8} aria-hidden="true" />
                              <span>เพิกถอน</span>
                            </button>
                          ) : null}

                          {confirming ? (
                            <div
                              className="pa-confirm"
                              role="group"
                              aria-label={`ยืนยันการเพิกถอนคีย์ ${key.name || "ไม่มีชื่อ"}`}
                            >
                              <p className="pa-confirm-text">
                                <CircleAlert size={16} strokeWidth={1.8} aria-hidden="true" />
                                <span>
                                  เพิกถอนคีย์ “{key.name || "ไม่มีชื่อ"}” ถาวรหรือไม่ IDE
                                  ที่ใช้คีย์นี้จะหยุดทำงานทันที และกู้คืนคีย์เดิมไม่ได้
                                </span>
                              </p>
                              <div className="pa-confirm-actions">
                                <button
                                  type="button"
                                  className="pa-btn pa-btn--danger"
                                  onClick={() => void handleRevokeKey(key)}
                                  disabled={revoking}
                                >
                                  {revoking ? "กำลังเพิกถอน…" : "ยืนยันการเพิกถอน"}
                                </button>
                                <button
                                  type="button"
                                  className="pa-btn pa-btn--quiet"
                                  onClick={() => {
                                    setConfirmingId(null);
                                    setKeyActionError(null);
                                  }}
                                  disabled={revoking}
                                >
                                  ยกเลิก
                                </button>
                              </div>
                            </div>
                          ) : null}

                          {keyActionError?.id === keyId ? (
                            <div className="pa-alert pa-key-alert" role="alert">
                              <CircleAlert size={16} strokeWidth={1.8} aria-hidden="true" />
                              <span>{keyActionError.message}</span>
                            </div>
                          ) : null}
                        </li>
                      );
                    })}
                  </ul>
                ) : null}
              </>
            ) : null}

            {activeTab === "users" && isAdmin ? (
              <>
                <div className="pa-panel-head">
                  <div>
                    <h2>ผู้ใช้และการเข้าถึง</h2>
                    <p>
                      กำหนดสถานะ ช่วงเวลาที่เรียกผ่าน IDE และโควต้ารายวันของผู้ใช้แต่ละคน
                      <br />
                      แถวของผู้ดูแลระบบแก้ไขจากหน้านี้ไม่ได้
                    </p>
                  </div>
                  {usersLoaded ? (
                    <p className="pa-panel-count">
                      <strong>{formatNumber(users.length)}</strong> บัญชีในระบบ
                    </p>
                  ) : null}
                </div>

                {usersNotice ? (
                  <p className="pa-notice" role="status">
                    <Check size={16} strokeWidth={2} aria-hidden="true" />
                    {usersNotice}
                  </p>
                ) : null}

                {usersError ? (
                  <div className="pa-alert" role="alert">
                    <CircleAlert size={16} strokeWidth={1.8} aria-hidden="true" />
                    <span>{usersError}</span>
                    <button
                      type="button"
                      className="pa-btn pa-btn--quiet pa-btn--small"
                      onClick={() => void loadUsers()}
                    >
                      ลองอีกครั้ง
                    </button>
                  </div>
                ) : null}

                {usersLoading && usersLoaded ? (
                  <p className="pa-updating" role="status">
                    กำลังอัปเดตรายชื่อผู้ใช้…
                  </p>
                ) : null}

                {usersLoading && !usersLoaded ? (
                  <LoadingRows label="กำลังโหลดรายชื่อผู้ใช้…" count={4} />
                ) : null}

                {usersLoaded && !users.length ? (
                  <div className="pa-empty">
                    <span className="pa-empty-icon" aria-hidden="true">
                      <KeyRound size={20} strokeWidth={1.8} />
                    </span>
                    <div>
                      <h3>ยังไม่มีผู้ใช้ในระบบ</h3>
                      <p>เมื่อมีบัญชีลงทะเบียน รายชื่อและสิทธิ์การเข้าถึงจะแสดงที่นี่</p>
                    </div>
                  </div>
                ) : null}

                {usersLoaded && users.length > 0 ? (
                  <>
                    <div className="pa-toolbar">
                      <div className="pa-search">
                        <Search size={16} strokeWidth={1.8} aria-hidden="true" />
                        <label className="pa-sr" htmlFor={`${baseId}-user-search`}>
                          ค้นหาผู้ใช้ด้วยอีเมล
                        </label>
                        <input
                          id={`${baseId}-user-search`}
                          type="search"
                          value={userQuery}
                          onChange={(event) => setUserQuery(event.target.value)}
                          placeholder="ค้นหาด้วยอีเมล"
                          autoComplete="off"
                          spellCheck={false}
                        />
                      </div>
                      <div className="pa-filter">
                        <label className="pa-sr" htmlFor={`${baseId}-user-status`}>
                          กรองตามสถานะบัญชี
                        </label>
                        <select
                          id={`${baseId}-user-status`}
                          value={statusFilter}
                          onChange={(event) =>
                            setStatusFilter(
                              event.target.value as "all" | "active" | "disabled" | "pending",
                            )
                          }
                        >
                          <option value="all">ทุกสถานะ</option>
                          <option value="active">ใช้งานอยู่</option>
                          <option value="disabled">ถูกระงับ</option>
                          <option value="pending">รอเปิดใช้งาน</option>
                        </select>
                      </div>
                      <p className="pa-count" aria-live="polite">
                        แสดง {formatNumber(filteredUsers.length)} จาก{" "}
                        {formatNumber(users.length)} รายการ
                      </p>
                      {userQuery || statusFilter !== "all" ? (
                        <button type="button" className="pa-linkbtn" onClick={clearUserFilters}>
                          ล้างตัวกรอง
                        </button>
                      ) : null}
                    </div>

                    {filteredUsers.length === 0 ? (
                      <div className="pa-empty">
                        <span className="pa-empty-icon" aria-hidden="true">
                          <Search size={20} strokeWidth={1.8} />
                        </span>
                        <div>
                          <h3>ไม่พบผู้ใช้ที่ตรงกับตัวกรอง</h3>
                          <p>ลองค้นหาด้วยอีเมลส่วนอื่น หรือล้างตัวกรองเพื่อดูรายชื่อทั้งหมด</p>
                          <button
                            type="button"
                            className="pa-btn pa-btn--quiet pa-btn--small"
                            onClick={clearUserFilters}
                          >
                            ล้างตัวกรอง
                          </button>
                        </div>
                      </div>
                    ) : (
                      <div className="pa-tablewrap">
                        <table className="pa-table pa-users-table">
                          <caption className="pa-sr">
                            รายชื่อผู้ใช้ สถานะ ช่วงเวลาที่เรียกได้ และโควต้ารายวัน
                          </caption>
                          <thead>
                            <tr>
                              <th scope="col">ผู้ใช้</th>
                              <th scope="col" className="pa-center">
                                สถานะ
                              </th>
                              <th scope="col">ช่วงเวลา (เวลาไทย)</th>
                              <th scope="col" className="pa-num">
                                โควต้าวันนี้ (ใช้ไป / ทั้งหมด)
                              </th>
                              <th scope="col">การจัดการ</th>
                            </tr>
                          </thead>
                          <tbody>
                            {filteredUsers.map((user, index) => {
                              const rowId = idOf(user);
                              const editing = editingId === rowId;
                              const canEdit = user.role === "user";
                              const statusInfo = userStatusInfo(user.status);
                              const limit = wholeLimit(user.limit);
                              const used = wholeNumber(user.used);
                              const over = limit > 0 && used > limit;
                              const isSelf =
                                Boolean(accountId && rowId === accountId) ||
                                Boolean(
                                  account.email &&
                                    user.email &&
                                    account.email.toLowerCase() === user.email.toLowerCase(),
                                );
                              return (
                                <Fragment key={rowId || `user-${index}`}>
                                  <tr
                                    className={
                                      editing
                                        ? "pa-user-row pa-user-row--editing"
                                        : "pa-user-row"
                                    }
                                  >
                                    <td data-label="ผู้ใช้">
                                      <div className="pa-user-email">
                                        <strong>{user.email || "ไม่ระบุอีเมล"}</strong>
                                        {isSelf ? (
                                          <span className="pa-you">บัญชีของคุณ</span>
                                        ) : null}
                                      </div>
                                      <span className="pa-user-role">{roleLabel(user.role)}</span>
                                    </td>
                                    <td data-label="สถานะ" className="pa-center">
                                      <StatusMark tone={statusInfo.tone}>
                                        {statusInfo.label}
                                      </StatusMark>
                                    </td>
                                    <td data-label="ช่วงเวลา" className="pa-windowcell">
                                      {windowLabel(user.start, user.end)}
                                    </td>
                                    <td data-label="โควต้าวันนี้" className="pa-num">
                                      {limit === 0 ? (
                                        <span className="pa-paused">พักการเรียกผ่าน IDE</span>
                                      ) : (
                                        <>
                                          <span className="pa-quota-num">
                                            <strong>{formatNumber(used)}</strong>
                                            <span> / {formatNumber(limit)}</span>
                                          </span>
                                          {over ? (
                                            <span className="pa-over">
                                              เกินโควต้า {formatNumber(used - limit)} ครั้ง
                                            </span>
                                          ) : null}
                                        </>
                                      )}
                                    </td>
                                    <td data-label="การจัดการ" className="pa-actioncell">
                                      {!canEdit ? (
                                        <span className="pa-readonly">
                                          <Lock size={14} strokeWidth={1.8} aria-hidden="true" />
                                          อ่านอย่างเดียว
                                        </span>
                                      ) : editing ? (
                                        <span className="pa-editing-label">กำลังแก้ไข</span>
                                      ) : (
                                        <button
                                          type="button"
                                          className="pa-btn pa-btn--quiet pa-btn--small"
                                          onClick={() => openUserEditor(user)}
                                          aria-label={`แก้ไขสิทธิ์ของ ${user.email || "ผู้ใช้"}`}
                                        >
                                          <Pencil size={15} strokeWidth={1.8} aria-hidden="true" />
                                          <span>แก้ไข</span>
                                        </button>
                                      )}
                                    </td>
                                  </tr>
                                  {editing && canEdit ? (
                                    <tr className="pa-editrow">
                                      <td colSpan={5}>
                                        <UserEditor
                                          key={rowId}
                                          user={user}
                                          onCancel={() => setEditingId(null)}
                                          onSaved={handleUserSaved}
                                        />
                                      </td>
                                    </tr>
                                  ) : null}
                                </Fragment>
                              );
                            })}
                          </tbody>
                        </table>
                      </div>
                    )}
                  </>
                ) : null}
              </>
            ) : null}

            {activeTab === "activity" && isAdmin ? (
              <>
                <div className="pa-panel-head">
                  <div>
                    <h2>บันทึกกิจกรรมล่าสุด</h2>
                    <p>
                      ดูว่าใครเข้าสู่ระบบ สร้างหรือเพิกถอนคีย์ และมีการเปลี่ยนสิทธิ์เมื่อใด
                      เวลาทั้งหมดเป็นเวลาไทย
                    </p>
                  </div>
                  {activityLoaded ? (
                    <p className="pa-panel-count">
                      <strong>{formatNumber(activity.length)}</strong> รายการ
                    </p>
                  ) : null}
                </div>

                {activityError ? (
                  <div className="pa-alert" role="alert">
                    <CircleAlert size={16} strokeWidth={1.8} aria-hidden="true" />
                    <span>{activityError}</span>
                    <button
                      type="button"
                      className="pa-btn pa-btn--quiet pa-btn--small"
                      onClick={() => void loadActivity()}
                    >
                      ลองอีกครั้ง
                    </button>
                  </div>
                ) : null}

                {activityLoading && activityLoaded ? (
                  <p className="pa-updating" role="status">
                    กำลังอัปเดตบันทึกกิจกรรม…
                  </p>
                ) : null}

                {activityLoading && !activityLoaded ? (
                  <LoadingRows label="กำลังโหลดบันทึกกิจกรรม…" count={5} />
                ) : null}

                {activityLoaded && !sortedActivity.length ? (
                  <div className="pa-empty">
                    <span className="pa-empty-icon" aria-hidden="true">
                      <Clock size={20} strokeWidth={1.8} />
                    </span>
                    <div>
                      <h3>ยังไม่มีกิจกรรมในระบบ</h3>
                      <p>เมื่อมีการเข้าสู่ระบบหรือสร้างคีย์ รายการล่าสุดจะแสดงที่นี่</p>
                    </div>
                  </div>
                ) : null}

                {activityLoaded && sortedActivity.length > 0 ? (
                  <>
                    <div className="pa-act-head" aria-hidden="true">
                      <span>เวลา</span>
                      <span>ผู้ใช้</span>
                      <span>กิจกรรม</span>
                    </div>
                    <div className="pa-activity">
                      {activityGroups.map((group) => (
                        <section
                          key={group.key}
                          className="pa-day"
                          aria-labelledby={`${baseId}-day-${group.key}`}
                        >
                          <h3 id={`${baseId}-day-${group.key}`}>{group.label}</h3>
                          <ol className="pa-actlist">
                            {group.items.map(({ record, date, index }) => {
                              const event = describeActivity(record.event);
                              return (
                                <li className="pa-actrow" key={`${group.key}-${index}`}>
                                  <time
                                    className="pa-act-time"
                                    dateTime={date ? date.toISOString() : undefined}
                                  >
                                    {date ? formatTime(date) : "ไม่ระบุ"}
                                  </time>
                                  <span className="pa-act-user">{record.email || "ไม่ระบุอีเมล"}</span>
                                  <span className="pa-act-event">
                                    {event.label}
                                    {event.raw ? <code>{event.raw}</code> : null}
                                  </span>
                                </li>
                              );
                            })}
                          </ol>
                        </section>
                      ))}
                    </div>
                    {sortedActivity.length > activityLimit ? (
                      <div className="pa-more">
                        <button
                          type="button"
                          className="pa-btn pa-btn--quiet"
                          onClick={() => setActivityLimit((current) => current + ACTIVITY_PAGE)}
                        >
                          <span>แสดงเพิ่มเติม</span>
                          <span className="pa-more-count">
                            อีก {formatNumber(sortedActivity.length - activityLimit)} รายการ
                          </span>
                        </button>
                      </div>
                    ) : null}
                  </>
                ) : null}
              </>
            ) : null}
          </section>
        </div>
      </div>
    </div>
  );
}
