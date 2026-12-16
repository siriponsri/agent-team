import { chromium } from "playwright";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { fixture } from "./receipt-fixture.ts";
const browser = await chromium.launch({
  executablePath: process.env.CHROMIUM_PATH,
  args: ["--disable-background-networking"],
});
try {
  const page = await browser.newPage({ serviceWorkers: "block" });
  page.setDefaultTimeout(4500);
  const unsafe: string[] = [],
    errors: string[] = [];
  page.on("pageerror", (e) => errors.push(e.message));
  const origin = "http://127.0.0.1:41999";
  let data = fixture("ok"),
    reads: string[] = [];
  await page.route("**/*", async (route) => {
    const req = route.request(),
      url = new URL(req.url());
    if (url.origin !== origin || req.method() !== "GET") {
      unsafe.push(req.method() + " " + url.origin);
      return route.abort();
    }
    if (
      url.pathname === "/" ||
      /^\/assets\/[\w.-]+\.(css|js)$/.test(url.pathname)
    ) {
      const path = url.pathname === "/" ? "/index.html" : url.pathname;
      return route.fulfill({
        body: await readFile("web/dist" + path),
        contentType: path.endsWith("js")
          ? "text/javascript"
          : path.endsWith("css")
            ? "text/css"
            : "text/html",
      });
    }
    const path = url.pathname.slice(7) + url.search;
    reads.push(path);
    const item = data.get(path);
    if (path === "/jobs/qa-new" && data.has("race"))
      data.set(path, { ...(item as object), revision: 11 });
    if (typeof item === "string") return route.fulfill({ body: item });
    return route.fulfill({
      json: item ?? { items: [] },
      status: item ? 200 : 404,
    });
  });
  for (const [s, width] of [
    ["ok", 1920],
    ["duplicate", 1366],
    ["ok", 390],
    ["wrong", 390],
    ["fail", 1366],
    ["race", 1366],
    ["wrong-op", 1366],
    ["missing", 1366],
    ["stale", 1366],
    ["old", 1366],
    ["metadata", 1366],
    ["corrupt", 1366],
  ] as const) {
    data = fixture(s);
    if (s === "race") data.set("race", true);
    reads = [];
    await page.setViewportSize({ width, height: 850 });
    await page.goto(origin + "/#voyage");
    await page.reload();
    await page.getByRole("link", { name: "ค้นหาผลทดสอบ" }).click();
    const input = page.getByRole("searchbox");
    await input.fill("เปิด ModelVoyage แล้วพาไปดูงาน DR QA รอบล่าสุด");
    await input.press("Enter");
    const choices = page.locator(".receipt-choice");
    await choices.first().waitFor();
    assert.equal(await choices.count(), s === "duplicate" ? 2 : 1);
    assert(!reads.some((x) => x.startsWith("/jobs/")));
    if (s === "duplicate") await page.getByText(/พบหลายงาน/).waitFor();
    await choices.first().click();
    assert(reads.every((x) => !x.includes("qa-old")));
    if (s === "fail") {
      await page.getByText("ผลทดสอบไม่ผ่าน", { exact: true }).waitFor();
      assert.match(await page.locator("article").innerText(), /2 จาก 3/);
    } else if (s === "ok" || s === "duplicate") {
      await page.getByText("ผลทดสอบผ่าน", { exact: true }).waitFor();
      assert.match(await page.locator("article").innerText(), /3 จาก 3/);
      await page.getByText("duration.mjs", { exact: true }).waitFor();
      assert(reads.includes("/artifacts/report/content"));
      if (s === "duplicate") {
        await choices.last().click();
        await page.getByText(/ยังยืนยันไม่ได้/).waitFor();
        assert.equal(await page.locator("article").count(), 0);
      }
    } else {
      await page.getByText(/ยังยืนยันไม่ได้/).waitFor();
      assert.equal(await page.locator("article").count(), 0);
    }
    assert(
      await page.evaluate(
        () => document.documentElement.scrollWidth <= innerWidth,
      ),
    );
    assert.deepEqual(unsafe, []);
    assert.deepEqual(errors, []);
    console.log("PASS", s, width);
  }
} finally {
  await browser.close();
}
