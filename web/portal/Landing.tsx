import React, { useState } from "react";
import "./landing.css";

function Infrastructure() {
  return <svg viewBox="0 0 600 510" className="ops-figure" aria-hidden="true" focusable="false">
    <defs>
      <pattern id="ops-dots" width="22" height="22" patternUnits="userSpaceOnUse"><circle cx="2" cy="2" r="1.2" fill="#A9C4F5"/></pattern>
      <pattern id="ops-grille" width="6" height="6" patternUnits="userSpaceOnUse"><path d="M1 0v6" stroke="#A9C4F5" strokeWidth="2"/></pattern>
    </defs>
    <rect x="16" y="18" width="568" height="474" fill="url(#ops-dots)"/>
    <circle cx="434" cy="155" r="123" fill="#F2B84B"/>
    <g fill="none" stroke="#3B6FD9" strokeWidth="2" strokeLinejoin="round">
      <path d="M30 306l99 54 90-50M53 257l119 65 82-45M315 395l95 52 143-77M365 372l81 43 112-61M455 264l76-41 41 23"/>
      <path className="ops-route" d="M30 306l99 54 90-50 96 85 95 52 143-77"/>
    </g>
    {[[30,306],[53,257],[553,370],[558,354],[572,246]].map(([x,y])=><circle key={x} cx={x} cy={y} r="5" fill="#F4F6FB" stroke="#3B6FD9" strokeWidth="2"/>)}
    <path fill="#A9C4F5" d="M81 349l204 111 215-115-207-109z"/>
    {[2,1,0].map(i=><g transform={`translate(0 ${i*77})`} key={i}>
      <g className="ops-rack" style={{animationDelay:`${(2-i)*115}ms`}} stroke="#1B2A4A" strokeWidth="2" strokeLinejoin="round">
        <path fill="#1B2A4A" d="M103 142l189 100v49L103 191z"/>
        <path fill="#3B6FD9" d="M292 242l189-100v49L292 291z"/>
        <path fill={i===0?"#F4F6FB":"#A9C4F5"} d="M103 142L292 42l189 100-189 100z"/>
        <g transform="matrix(1 .529 0 1 117 160)" stroke="none">
          <rect width="76" height="26" fill="url(#ops-grille)"/>
          {[0,1,2].map(j=><rect key={j} x={92+j*19} y="7" width="13" height="9" fill={j===2?"#F2B84B":"#A9C4F5"}/>)}
          <circle cx="161" cy="12" r="5" fill="#F4F6FB"/>
        </g>
        <g transform="matrix(1 -.529 0 1 307 245)" stroke="#A9C4F5" strokeWidth="2">
          {[0,1,2].map(j=><path key={j} d={`M5 ${6+j*7}h85`}/>)}
          <rect x="123" y="0" width="37" height="24" stroke="none" fill="url(#ops-grille)"/>
        </g>
        {i===0 && <g transform="matrix(1 .53 -1 .53 292 142)">
          <rect x="-52" y="-52" width="104" height="104" fill="#A9C4F5"/>
          <rect x="-39" y="-39" width="78" height="78" fill="#1B2A4A"/>
          {[0,90,180,270].map(angle=><g key={angle} transform={`rotate(${angle})`}>{[-32,-16,0,16,32].map(x=><path key={x} d={`M${x} -53v-20`} stroke="#3B6FD9" strokeWidth="3"/>)}</g>)}
          <path d="M-26 12l15-32h12l-15 32zm21 0l15-32h12L7 12z" fill="#F2B84B" stroke="none"/>
        </g>}
      </g>
    </g>)}
  </svg>
}

export type LandingRelease = { version: string; sha256: string; url: string; cli: string };
type LandingProps = { onLogin: () => void; release: LandingRelease | null };

export default function Landing({ onLogin, release }: LandingProps) {
  const [copyStatus, setCopyStatus] = useState("");
  const [en, setEn] = useState(() => {
    try { return localStorage.getItem("aiops.language") !== "th"; }
    catch { return true; }
  });
  React.useEffect(() => {
    const previous = document.documentElement.lang;
    document.documentElement.lang = en ? "en" : "th";
    return () => { document.documentElement.lang = previous; };
  }, [en]);
  function changeLanguage(next: boolean) {
    setEn(next);
    setCopyStatus("");
    try { localStorage.setItem("aiops.language", next ? "en" : "th"); }
    catch { /* Keep the selection in memory for this visit. */ }
  }
  const t = (english: string, thai: string) => en ? english : thai;
  let download: string | null = null;
  try {
    const url = new URL(release?.url || "", window.location.origin);
    if (typeof release?.version === "string" && release.version.trim() && typeof release.sha256 === "string" && /^[a-f0-9]{64}$/i.test(release.sha256) && typeof release.cli === "string" && release.cli.trim() && url.origin === window.location.origin && url.pathname === "/install.exe" && !url.username && !url.password && !url.search && !url.hash) download = url.href;
  } catch { /* Invalid release URLs are not offered. */ }
  async function copy(value: string) {
    try { await navigator.clipboard.writeText(value); setCopyStatus(t("Copied", "คัดลอกแล้ว")); }
    catch { setCopyStatus(t("Copy failed. Select the text to copy it manually.", "คัดลอกไม่สำเร็จ โปรดเลือกข้อความด้วยตนเอง")); }
  }
  return <div className="ops-landing" lang={en ? "en" : "th"}>
    <header className="ops-header">
      <a className="ops-brand" href="#top"><svg width="32" height="32" viewBox="0 0 32 32" aria-hidden="true"><rect width="32" height="32" rx="3" fill="#1B2A4A"/><path d="M5 23L12 8h6l-7 15z" fill="#A9C4F5"/><path d="M15 23l7-15h6l-7 15z" fill="#F2B84B"/></svg>AI Operations</a>
      <nav aria-label={t("Main navigation", "เมนูหลัก")}><div className="ops-lang" role="group" aria-label={t("Language", "ภาษา")}><button lang="en" aria-pressed={en} onClick={() => changeLanguage(true)}>EN</button><button lang="th" aria-pressed={!en} onClick={() => changeLanguage(false)}>TH</button></div><a href="#workspace">{t("Workspace","พื้นที่ทำงาน")}</a><a href="#access">{t("Downloads","ดาวน์โหลด")}</a><button onClick={onLogin}>{t("Sign in", "เข้าสู่ระบบ")}</button></nav>
    </header>
    <main id="top">
      <section className="ops-hero">
        <div className="ops-intro">
          <h1>AI Operations</h1>
          <p className="ops-lead">{t("Monitor servers", "ดูสถานะเซิร์ฟเวอร์")}<br/>{t("and AI models", "และโมเดลของทีม")}</p>
          <p>{t("Track GPU and memory use,", "ดูการใช้ GPU และหน่วยความจำ")}<br className="ops-wide"/> {t("check queues and see when data last changed.", "ตรวจคิวงานและเวลาที่อัปเดตล่าสุด")}</p>
          <div className="ops-actions"><button className="ops-primary" onClick={onLogin}>{t("Open dashboard", "เปิดแดชบอร์ด")} <span aria-hidden="true">↗</span></button><a href="#access"><svg aria-hidden="true" width="16" height="16" viewBox="0 0 512 512" fill="currentColor"><path d="M288 32c0-17.7-14.3-32-32-32s-32 14.3-32 32l0 242.7-73.4-73.4c-12.5-12.5-32.8-12.5-45.3 0s-12.5 32.8 0 45.3l128 128c12.5 12.5 32.8 12.5 45.3 0l128-128c12.5-12.5 12.5-32.8 0-45.3s-32.8-12.5-45.3 0L288 274.7 288 32zM64 352c-35.3 0-64 28.7-64 64l0 32c0 35.3 28.7 64 64 64l384 0c35.3 0 64-28.7 64-64l0-32c0-35.3-28.7-64-64-64l-101.5 0-45.3 45.3c-25 25-65.5 25-90.5 0L165.5 352 64 352zm368 56a24 24 0 1 1 0 48 24 24 0 1 1 0-48z"/></svg>{t("Download launcher", "ดาวน์โหลด Launcher")}</a></div>
        </div>
        <Infrastructure/>
      </section>
      <section className="ops-section" id="workspace"><div><h2>Workspace</h2><p>{t("Choose how to work with your team.", "เลือกช่องทางที่เหมาะกับงานของคุณ")}</p></div><div className="ops-list"><article><h3>Team monitoring</h3><p>{t("Compare servers and see which models are running.", "เปิดภาพรวมเพื่อติดตามงาน ผลลัพธ์ และทรัพยากรของทีม")}</p><button onClick={onLogin}>{t("Sign in", "เข้าสู่ระบบ")} <span aria-hidden="true">→</span></button></article><article><h3>T3 Code</h3><p>{t("Submit tasks after your administrator connects your project and Local Runner.", "ส่งงานผ่าน Agent Team เมื่อผู้ดูแลเชื่อมโปรเจกต์และ Local Runner แล้ว")}</p></article><article><h3>VS Code</h3><p>{t("Check status through MCP with your personal API key.", "ตรวจสถานะผ่าน MCP ด้วย API Key ส่วนตัว")}</p></article></div></section>
      <section className="ops-section ops-access" id="access"><div><h2>Downloads</h2><p>{t("Sign in to view your dashboard and manage account access.", "เข้าสู่ระบบเพื่อดูข้อมูลและจัดการบัญชีของคุณ")}</p><button className="ops-primary" onClick={onLogin}>{t("Sign in", "เข้าสู่ระบบ")} <span aria-hidden="true">→</span></button></div><div className="ops-release"><h3>Agent Team Launcher</h3><p>{t("For Windows with T3 Code and VS Code", "สำหรับ Windows ใช้กับ T3 Code และ VS Code")}</p>{download && release ? <><dl><div><dt>Version</dt><dd>{release.version}</dd></div><div><dt>SHA-256</dt><dd><code>{release.sha256}</code><button type="button" onClick={() => void copy(release.sha256)}><svg aria-hidden="true" width="16" height="16" viewBox="0 0 448 512" fill="currentColor"><path d="M208 0L332.1 0c12.7 0 24.9 5.1 33.9 14.1l67.9 67.9c9 9 14.1 21.2 14.1 33.9L448 336c0 26.5-21.5 48-48 48l-192 0c-26.5 0-48-21.5-48-48l0-288c0-26.5 21.5-48 48-48zM48 128l80 0 0 64-64 0 0 256 192 0 0-32 64 0 0 48c0 26.5-21.5 48-48 48L48 512c-26.5 0-48-21.5-48-48L0 176c0-26.5 21.5-48 48-48z"/></svg>{t("Copy SHA-256", "คัดลอก SHA-256")}</button></dd></div><div><dt>CLI</dt><dd><code>{release.cli}</code><button type="button" onClick={() => void copy(release.cli)}><svg aria-hidden="true" width="16" height="16" viewBox="0 0 448 512" fill="currentColor"><path d="M208 0L332.1 0c12.7 0 24.9 5.1 33.9 14.1l67.9 67.9c9 9 14.1 21.2 14.1 33.9L448 336c0 26.5-21.5 48-48 48l-192 0c-26.5 0-48-21.5-48-48l0-288c0-26.5 21.5-48 48-48zM48 128l80 0 0 64-64 0 0 256 192 0 0-32 64 0 0 48c0 26.5-21.5 48-48 48L48 512c-26.5 0-48-21.5-48-48L0 176c0-26.5 21.5-48 48-48z"/></svg>{t("Copy CLI command", "คัดลอกคำสั่ง CLI")}</button></dd></div></dl><p role="status">{copyStatus}</p><a href={download}><svg aria-hidden="true" width="16" height="16" viewBox="0 0 512 512" fill="currentColor"><path d="M288 32c0-17.7-14.3-32-32-32s-32 14.3-32 32l0 242.7-73.4-73.4c-12.5-12.5-32.8-12.5-45.3 0s-12.5 32.8 0 45.3l128 128c12.5 12.5 32.8 12.5 45.3 0l128-128c12.5-12.5 12.5-32.8 0-45.3s-32.8-12.5-45.3 0L288 274.7 288 32zM64 352c-35.3 0-64 28.7-64 64l0 32c0 35.3 28.7 64 64 64l384 0c35.3 0 64-28.7 64-64l0-32c0-35.3-28.7-64-64-64l-101.5 0-45.3 45.3c-25 25-65.5 25-90.5 0L165.5 352 64 352zm368 56a24 24 0 1 1 0 48 24 24 0 1 1 0-48z"/></svg>{t("Download for Windows", "ดาวน์โหลดสำหรับ Windows")}</a><details><summary>{t("Verify SHA-256", "ตรวจสอบ SHA-256")}</summary><p>{t("Compare the downloaded file’s SHA-256 with the value above.", "หลังดาวน์โหลด ให้เปรียบเทียบค่า SHA-256 ของไฟล์กับค่าด้านบน")}</p><code>Get-FileHash .\install.exe -Algorithm SHA256</code></details></> : <p role="status">{t("No verified download is available yet.", "ยังไม่มีข้อมูลไฟล์ดาวน์โหลดที่ตรวจสอบได้")}</p>}</div></section>
    </main><footer className="ops-footer"><a href="https://fontawesome.com/license/free" rel="noreferrer" target="_blank">Icons by Font Awesome Free 6.7.2 (CC BY 4.0)</a><strong>AI Operations</strong><span>Agent Team</span></footer>
  </div>;
}
