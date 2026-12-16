import { chromium } from "playwright";
import assert from "node:assert/strict";
import { resolve } from "node:path";

// Run after building web/vite.portal.ts. All requests are fulfilled locally.
const browser = await chromium.launch(process.env.BROWSER_CHANNEL ? {channel: process.env.BROWSER_CHANNEL} : {});
try {
  const page = await browser.newPage({ reducedMotion: "reduce" });
  await page.route("**/*", route => {
    const {pathname,origin} = new URL(route.request().url());
    if (origin !== "http://127.0.0.1:18446") return route.abort();
    if (pathname === "/api/v1/release") return route.fulfill({json:{
      version:"test", url:origin + "/install.exe", sha256:"a".repeat(64), cli:"fixture"
    }});
    if (pathname.startsWith("/api/")) return route.fulfill({status:401,json:{}});
    if (pathname === "/" || /^\/assets\/[\w.-]+$/.test(pathname))
      return route.fulfill({path:resolve("web/portal-dist", pathname === "/" ? "portal.html" : pathname.slice(1))});
    return route.abort();
  });
  for (const width of [1920,1440,1366,1024,390,320]) {
    await page.setViewportSize({width,height:900});
    await page.goto("http://127.0.0.1:18446/");
    const check = async lang => {
      await page.locator('a[href$="install.exe"]').waitFor();
      assert.equal(await page.locator("html").getAttribute("lang"),lang);
      assert.equal(/[ก-๙]/.test(await page.locator("body").innerText()),lang==="th");
      assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth),width);
      assert.equal(await page.locator(".ops-lang [aria-pressed=true]").innerText(),lang.toUpperCase());
      assert.equal(await page.locator("h1").evaluate(h=>h.scrollWidth<=h.clientWidth+1),true);
    };
    await check("en");
    await page.locator(".ops-lang button").last().click();
    await check("th");
    await page.reload();
    await check("th");
    await page.locator(".ops-intro button").click();
    await page.getByLabel("อีเมลหรือชื่อผู้ดูแล").waitFor();
    await page.reload();
    await page.locator(".ops-lang button").first().click();
    await check("en");
    await page.locator(".ops-intro button").click();
    await page.getByLabel("Email or admin username").waitFor();
    console.log("PASS",width);
  }
} finally { await browser.close(); }
