import { DashboardHeader } from "./Motion.tsx";
import React, { useEffect, useState } from "react";
import { createRoot } from "react-dom/client";
import "../theme.css";
import "../shell.css";
import Voyage from "../Voyage.tsx";
import Landing from "./Landing.tsx";
import Account from "./Account.tsx";
import "./portal.css";
function english() {
  try { return localStorage.getItem("aiops.language") !== "th"; }
  catch { return true; }
}
function translate(en: string, th: string) { return english() ? en : th; }
async function request(path: string, body?: object) {
  const res = await fetch(
    "/api/v1/" + path,
    body
      ? {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(body),
        }
      : {},
  );
  if (!res.ok)
    throw Error(
      res.status === 429
        ? translate("Try again in one minute.", "ลองอีกครั้งในหนึ่งนาที")
        : translate("Check your sign-in details and account permissions.", "ตรวจข้อมูลเข้าสู่ระบบและสิทธิ์ที่ได้รับจากผู้ดูแล"),
    );
  return res.json();
}
function Portal() {
  const [me, user] = useState<any>(null),
    [release, setRelease] = useState(null),
    [page, go] = useState("home"),
    [msg, tell] = useState(""),
    [sending, busy] = useState(false);
  const refresh = () =>
    request("me")
      .then(user)
      .catch(() => user(null));
  useEffect(() => {
    void refresh();
    request("release")
      .then(setRelease)
      .catch(() => {});
    const timer = setInterval(refresh, 60000);
    return () => clearInterval(timer);
  }, []);
  const route = me?.mustChange
    ? "password"
    : me
      ? ["account", "password"].includes(page)
        ? page
        : "dashboard"
      : page === "register"
        ? "register"
        : page === "home"
          ? "home"
          : "login";
  function open(dest: string) {
    tell("");
    go(dest);
  }
  if (route === "home")
    return <Landing release={release} onLogin={() => open("login")} />;
  async function submit(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    if (sending) return;
    const form = e.currentTarget,
      data = Object.fromEntries(new FormData(form));
    busy(true);
    tell("");
    try {
      await request("auth/" + route, data);
      form.reset();
      if (route === "register") {
        open("login");
        tell(translate("If this address is new, wait for administrator approval.", "หากอีเมลนี้ยังไม่ได้ลงทะเบียน โปรดรอผู้ดูแลอนุมัติบัญชี"));
      } else if (route === "password") {
        user(null);
        open("login");
        tell(translate("Password changed. Sign in again. Previous keys have been revoked.", "เปลี่ยนรหัสผ่านแล้ว โปรดเข้าสู่ระบบใหม่ คีย์เดิมถูกเพิกถอนแล้ว"));
      } else {
        await refresh();
        open("dashboard");
      }
    } catch (err) {
      tell((err as Error).message);
    } finally {
      busy(false);
    }
  }
  return (
    <main className="mv-portal">
      <nav>
        <b>AI Operations</b>
        {me && !me.mustChange ? (
          <>
            <button onClick={() => open("dashboard")} aria-current={route === "dashboard" ? "page" : undefined}>Team monitoring</button>
            <button onClick={() => open("account")} aria-current={route === "account" ? "page" : undefined}>Account</button>
            <button onClick={() => open("password")} aria-current={route === "password" ? "page" : undefined}>Password</button>
          </>
        ) : null}
        {me ? (
          <button
            onClick={async () => {
              await request("auth/logout", {});
              user(null);
              open("home");
            }}
          >
            {translate("Sign out", "ออกจากระบบ")}
          </button>
        ) : (
          <button onClick={() => open("home")}>{translate("Home", "กลับหน้าหลัก")}</button>
        )}
      </nav>
      {route === "dashboard" ? (
        <>
          <Voyage
            en={english()}
            admin={false}
            overview={(v) => <DashboardHeader data={v} />}
            projection
          />
        </>
      ) : route === "account" ? (
        <Account me={me} refresh={refresh} />
      ) : (
        <form className="mv-auth" key={route} onSubmit={submit}>
          <h1>
            {route === "register"
              ? "Register"
              : route === "password"
                ? "Set password"
                : "Sign in"}
          </h1>
          {route !== "password" ? (
            <label>
              {route === "register" ? translate("Email", "อีเมล") : translate("Email or admin username", "อีเมลหรือชื่อผู้ดูแล")}
              <input
                name="email"
                type={route === "register" ? "email" : "text"}
                autoComplete="username"
                required
              />
            </label>
          ) : (
            !me.mustChange && (
              <label>
                {translate("Current password", "รหัสผ่านปัจจุบัน")}
                <input
                  name="current"
                  type="password"
                  autoComplete="current-password"
                  required
                />
              </label>
            )
          )}
          <label>
            {route === "login" ? translate("Password", "รหัสผ่าน") : translate("New password (12 characters minimum)", "รหัสผ่านใหม่อย่างน้อย 12 ตัวอักษร")}
            <input
              name="password"
              type="password"
              required
              minLength={route === "login" ? 1 : 12}
              maxLength={256}
              autoComplete={
                route === "login" ? "current-password" : "new-password"
              }
            />
          </label>
          {route === "login" && (
            <details>
              <summary>{translate("First-time administrator activation", "เปิดบัญชีผู้ดูแลครั้งแรก")}</summary>
              <label>
                {translate("Private activation code", "รหัสเปิดใช้งานส่วนตัว")}
                <input name="proof" type="password" autoComplete="off" />
              </label>
            </details>
          )}
          {route === "password" && (
            <p>{translate("Changing your password signs you out on all devices and revokes all API keys.", "เมื่อเปลี่ยนแล้ว ทุกอุปกรณ์ต้องเข้าสู่ระบบใหม่และสร้าง API Key ใหม่")}</p>
          )}
          <p role="status">{msg}</p>
          <button disabled={sending} type="submit">
            {route === "register"
              ? translate("Request an account", "ส่งคำขอสมัคร")
              : route === "password"
                ? translate("Save password", "บันทึกรหัสผ่าน")
                : translate("Sign in", "เข้าสู่ระบบ")}
          </button>
          {!me && (
            <button
              type="button"
              onClick={() => open(route === "register" ? "login" : "register")}
            >
              {route === "register" ? translate("Already registered?", "มีบัญชีแล้ว") : translate("Create an account", "สมัครสมาชิก")}
            </button>
          )}
        </form>
      )}
    </main>
  );
}
createRoot(document.getElementById("root")!).render(<Portal />);

import "./motion.css";
