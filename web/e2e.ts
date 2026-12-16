// Browser integration. Run only against a disposable fixture server with a dedicated repository.
import { labFlow } from "./lab-e2e.ts";
import { chromium } from "playwright";
import { strict as assert } from "node:assert";
import { createHash, randomUUID } from "node:crypto";
import { mkdir, readFile } from "node:fs/promises";
import { join } from "node:path";

export async function runWeb(
  url: string,
  token: string,
  workspace_id: string,
  target_id: string,
  historyFixture: (id: string) => Promise<void>,
) {
  const base = new URL(url).origin;
  assert(
    ["localhost", "127.0.0.1", "[::1]"].includes(new URL(base).hostname),
    "Use a loopback fixture",
  );
  const browser = await chromium.launch({
    executablePath: process.env.CHROMIUM_PATH,
  });
  const screen = process.env.SCREEN_DIR;
  const browserContext = await browser.newContext({
    viewport: { width: 1366, height: 900 },
    acceptDownloads: true,
  });
  const page = await browserContext.newPage();
  const errors: string[] = [];
  page.on("pageerror", (e) => errors.push(e.message));
  page.setDefaultTimeout(15000);
  const shot = async (name: string) => {
    if (screen) {
      await mkdir(screen, { recursive: true });
      await page.screenshot({ path: join(screen, name + ".png") });
    }
    assert(
      await page.evaluate(() => document.body.scrollWidth <= innerWidth + 1),
      "Horizontal overflow on " + name,
    );
  };
  const submit = async () => {
    await page.locator('nav a[href="#new"]').click();
    await page.locator('[name="workspace"]').selectOption(workspace_id);
    await page.locator('[name="preset"]').selectOption("focused-repair");
    await page.getByText("SYNTHETIC_DEMO", { exact: true }).first().waitFor();
    await page.getByTestId("example-0").click()
    const draft=page.locator("textarea[name=goal]")
    const text=await draft.inputValue()
    assert(text.length>20)
    await page.getByTestId("example-1").click()
    assert((await draft.inputValue()).startsWith(text+"\n"))
    const goal = "SYNTHETIC_DEMO · browser " + randomUUID();
    await page.locator("textarea[name=goal]").fill(goal);
    const response = page.waitForResponse(
      (r) =>
        r.url() === base + "/api/v1/jobs" && r.request().method() === "POST",
    );
    await page.locator("main form button.primary").click();
    const res = await response;
    assert(res.ok(), "Job submission returned " + res.status());
    const body = await res.json();
    assert.equal(body.target_id, target_id);
    assert.equal(body.workspace_id, workspace_id);
    await page.waitForURL("**/#jobs/" + body.job_id);
    await page.getByTestId("goal").waitFor();
    assert.equal(await page.getByTestId("goal").innerText(), goal);
    for(const [k,index] of [[1,2],[2,3],[0,0]]){
      await page.getByTestId("guide-"+k).click()
      await page.locator('[data-testid="tab-'+index+'"][aria-pressed=true]').waitFor()
    }
    console.log("PASS no-code examples retain draft, tests, files and plan on same job")
    return body.job_id;
  };
  try {
    await page.goto(base);
    await page.locator("input[name=token]").waitFor();
    assert.equal(await page.locator("html").getAttribute("lang"), "th");
    await shot("login-th");
    await page.locator("input[name=token]").fill(token);
    await page.locator("form button.primary").click();
    await page.getByRole("button", { name: "เพิ่มเซิร์ฟเวอร์" }).waitFor();
    await shot("voyage-th");
    await page.locator(".lang").click();
    const button = (name: string) =>
      page.getByRole("button", { name, exact: true }).first().click();
    await button("Add server");
    await page.locator("dialog input[name=name]").fill("SYNTHETIC_DEMO");
    await button("Save");
    const pair = await page.getByTestId("pair-token").innerText();
    await button("Done");
    const heartbeat = await fetch(base + "/api/v1/voyage/heartbeat", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        authorization: "Bearer " + pair,
      },
      body: JSON.stringify({
        cpu: 24,
        ram: 4000,
        ramTotal: 16000,
        disk: 1280,
        diskTotal: 4096,
        uptime: 2400,
        netIn: 1240,
        netOut: 1300,
        gpus: [
          {
            name: "Demo GPU",
            uuid: "demo",
            util: 42,
            temp: 64,
            watts: 95,
            vram: 2048,
            vramTotal: 8192,
          },
        ],
        models: [
          {
            name: "demo-id",
            status: "loaded",
            runtime: "ollama",
            context: 4096,
            latency: 4.2,
          },
        ],
      }),
    });
    assert.equal(heartbeat.status, 200);
    await historyFixture(pair.split(".")[0]!);
    await button("Refresh");
    await page.getByText("demo-id", { exact: true }).first().waitFor();
    await button("Add model");
    await page.locator("dialog input[name=match]").fill("demo-id");
    await page.locator("dialog input[name=name]").fill("Demo Vision");
    await button("Save");
    await page.getByText("Demo Vision", { exact: true }).first().waitFor();
    const chart = page.locator(".rc-grid [role=slider]");
    await page.locator('.rc-grid [aria-valuemax="60"]').waitFor();
    await chart.press("Home");
    assert.equal(await chart.getAttribute("aria-valuenow"), "1");
    await chart.press("End");
    assert.equal(await chart.getAttribute("aria-valuenow"), "60");
    await chart.press("Escape");
    await page.locator(".mv-model summary").first().click();
    await page.locator(".mv-model[open] .mv-readings").waitFor();
    await page.locator(".mv-model summary").first().click();
    await page.evaluate(() => scrollTo(0, 0));
    await shot("voyage-en");
    await page.setViewportSize({ width: 390, height: 844 });
    await page.locator(".lang").click();
    await shot("voyage-mobile");
    await page.locator(".lang").click();
    await page.setViewportSize({ width: 1366, height: 900 });
    const sim = await browserContext.newPage();
    sim.on("pageerror", (e) => errors.push(e.message));
    await sim.goto(base + "/compare/");
    await sim.locator("#app button").first().waitFor({ timeout: 5000 });
    await sim.close();
    await page.locator('a[href="#home"]').first().click();
    await page.getByRole("heading", { name: "Overview" }).waitFor();
    await shot("overview-en");
    const watch = await browserContext.newPage();
    watch.on("pageerror", (e) => errors.push(e.message));
    watch.setDefaultTimeout(16000);
    const stream = "**/api/v1/voyage/live";
    await watch.route(stream, (r) => r.abort());
    await watch.goto(base + "/#voyage");
    const flow = watch.getByTestId("topology");
    await watch.locator('[data-link="retry"]').waitFor();
    await watch.unroute(stream);
    await watch.locator('[data-link="live"]').waitFor();
    await watch.evaluate(() => {
      const root = document.querySelector("[data-testid=topology]")!;
      new MutationObserver(() => {
        if (root.getAttribute("data-animating") === "true")
          root.setAttribute("data-observed", root.getAttribute("data-job")!);
      }).observe(root, {
        attributes: true,
        attributeFilter: ["data-animating"],
      });
    });
    const job = await submit();
    await watch.locator('[data-observed="' + job + '"]').waitFor();
    await flow.getByRole("button", { name: "Pause motion" }).click();
    assert.equal(await flow.getAttribute("data-animating"), "false");
    await flow.getByRole("button", { name: "Resume motion" }).click();
    await flow.locator("button[data-task]").first().click();
    assert.equal(
      await flow
        .locator("button[data-task]")
        .first()
        .getAttribute("aria-pressed"),
      "true",
    );
    assert((await flow.locator('a[href="#jobs/' + job + '"]').count()) === 1);
    if (screen)
      await watch.screenshot({
        path: join(screen, "dashboard-ab-en.png"),
        fullPage: true,
      });
    await flow.scrollIntoViewIfNeeded();
    if (screen)
      await flow.screenshot({ path: join(screen, "topology-en.png") });
    await watch.setViewportSize({ width: 390, height: 844 });
    await watch.locator(".lang").click();
    await watch.locator("html[lang=th]").waitFor();
    assert(
      await watch.evaluate(
        () => document.documentElement.scrollWidth <= innerWidth + 1,
      ),
    );
    if (screen) {
      await watch.screenshot({
        path: join(screen, "dashboard-ab-mobile.png"),
        fullPage: true,
      });
      await flow.screenshot({ path: join(screen, "topology-mobile.png") });
      await watch.setViewportSize({ width: 1440, height: 960 });
      await watch.screenshot({
        path: join(screen, "dashboard-ab-th.png"),
        fullPage: true,
      });
    }
    await watch.locator(".lang").click();
    await watch
      .locator("[data-testid=topology][data-state=completed]")
      .waitFor({ timeout: 60000 });
    assert.equal(await flow.getAttribute("data-animating"), "false");
    await watch.close();
    console.log(
      "PASS topology stream reconnect, live agent motion, pause/resume, drilldown and mobile",
    );
    await page.getByTestId("tab-1").click();
    await page.locator("[data-seq]").first().waitFor();
    await page
      .locator("[data-state=completed]")
      .first()
      .waitFor({ timeout: 60000 });
    await page.getByTestId("tab-2").click();
    await page.locator("[data-state=pass]").first().waitFor();
    await page.getByTestId("tab-3").click();
    await page.getByTestId("preview").first().click();
    await page.getByTestId("content").first().waitFor();
    await shot("artifacts-en");
    const download = page.waitForEvent("download");
    await page.getByRole("button", { name: "Export evidence" }).click();
    const report = JSON.parse(
      await readFile(await (await download).path(), "utf8"),
    );
    assert.equal(report.snapshot.job_id, job);
    assert(
      report.events.length > 0 &&
        report.events.length === report.snapshot.latest_event_seq,
    );
    const artifactDownload = page.waitForEvent("download");
    await page.locator("a[download]").first().click();
    const savedFile = await (await artifactDownload).path();
    const bytes = await readFile(savedFile);
    assert.equal(
      createHash("sha256").update(bytes).digest("hex"),
      report.snapshot.artifacts[0].sha256,
    );
    const denied = await fetch(
      base +
        "/api/v1/artifacts/" +
        report.snapshot.artifacts[0].artifact_id +
        "/content",
    );
    assert.equal(denied.status, 401);
    const extensions = process.env.TEAM_CODING_PROBE==="1" ? {scope:"coding"} : await labFlow(page, workspace_id, job, submit, shot);
    await page.context().setOffline(true);
    await page.getByRole("alert").first().waitFor();
    await page.context().setOffline(false);
    await page
      .getByRole("button", { name: "Retry" })
      .first()
      .click()
      .catch(() => {});
    await page.getByTestId("goal").waitFor();
    const resumed = page.waitForRequest(
      (r) =>
        r.url().includes("/jobs/" + job + "/events?after_seq=") &&
        Number(new URL(r.url()).searchParams.get("after_seq")) > 0,
    );
    await page.reload();
    await resumed;
    await page.getByTestId("goal").waitFor();
    await page.getByTestId("tab-1").click();
    await page.locator("[data-seq]").first().waitFor();
    const seq = await page
      .locator("[data-seq]")
      .evaluateAll((rows) =>
        rows.map((r) => Number(r.getAttribute("data-seq"))),
      );
    assert(
      seq.length <= 120 && seq.every((n, i) => i === 0 || seq[i - 1] === n + 1),
      "Replayed events must be contiguous and unique",
    );
    await page.getByTestId("tab-0").click();
    assert(page.url().endsWith(job));
    await page.setViewportSize({ width: 390, height: 844 });
    await page.locator(".lang").click();
    await page.locator("html[lang=th]").waitFor();
    await page.locator("[data-state=online]").first().waitFor();
    await shot("job-mobile-th");
    for (const route of [
      "targets",
      "presets",
      "models",
      "catalog",
      "reports",
    ]) {
      await page.locator('nav a[href="#' + route + '"]').click();
      await page.locator('main[data-page="' + route + '"] h1').waitFor();
      await page.waitForFunction(
        () => !document.querySelector("main [role=status] svg"),
      );
      assert.equal(await page.getByRole("alert").count(), 0, route);
      await shot(route + "-mobile-th");
    }
    const cancelled = await submit();
    await page.getByTestId("cancel").click();
    await page
      .locator("[data-state=cancelled]")
      .first()
      .waitFor({ timeout: 30000 });
    await page.locator(".lang").click();
    await page.locator("html[lang=en]").waitFor();
    const visit = async (route: string) => {
      await page.locator('nav a[href="#' + route + '"]').click();
      await page.locator('main[data-page="' + route + '"] h1').waitFor();
      await page.waitForFunction(
        () => !document.querySelector("main [role=status] svg"),
      );
    };
    const press = (name: string) =>
      page.getByRole("button", { name, exact: true }).first().click();
    // Exercise two owner sessions racing one revision. All data belongs to the temporary server.
    const other = async (route: string, body: unknown, method = "POST") => {
      const res = await fetch(base + "/api/v1/" + route, {
        method,
        headers: {
          "Content-Type": "application/json",
          Authorization: "Bearer " + token,
          "Idempotency-Key": randomUUID(),
        },
        body: JSON.stringify(body),
      });
      assert(res.ok, "Independent edit failed " + route);
    };
    await visit("models");
    await page.getByText("Register a profile", { exact: true }).click();
    const profile = "demo-" + randomUUID();
    for (const key of [
      "model",
      "profile_id",
      "parser",
      "artifact_digest",
      "runtime_digest",
      "template_digest",
    ]) {
      await page
        .locator("input[name=" + key + "]")
        .fill(key.endsWith("digest") ? "d".repeat(64) : profile);
    }
    await press("Register");
    await page.getByRole("heading", { name: profile }).waitFor();
    const alias = page
      .locator("form")
      .filter({ has: page.locator("select[aria-label=main]") });
    await alias.locator("select").selectOption(profile);
    await alias.getByRole("button").click();
    await page
      .getByRole("alert")
      .filter({ hasText: "CAPABILITY_UNQUALIFIED" })
      .waitFor();
    await visit("presets");
    const presetName = "demo-" + randomUUID();
    await page.getByText("New draft", { exact: true }).first().click();
    await page.locator("input[name=name]").first().fill(presetName);
    const draft = page.waitForResponse(
      (r) =>
        r.url().endsWith("/admin/presets") && r.request().method() === "POST",
    );
    await press("Save draft");
    const created = await (await draft).json();
    const card = page
      .locator("section")
      .filter({ has: page.getByRole("heading", { name: presetName }) });
    await card.getByRole("button", { name: "Publish" }).waitFor();
    await other(
      "admin/presets/" + created.preset_id,
      {
        expected_revision: created.revision,
        name: presetName,
        roles: created.roles,
      },
      "PATCH",
    );
    await card.getByRole("button", { name: "Publish" }).click();
    await card
      .getByRole("alert")
      .filter({ hasText: "REVISION_CONFLICT" })
      .waitFor();
    await page.reload();
    await card.getByRole("button", { name: "Publish" }).last().click();
    await card.getByText("Published", { exact: true }).waitFor();
    await card.getByRole("button", { name: "Archive" }).click();
    await card.getByText("Archived", { exact: true }).waitFor();
    assert.equal(await card.locator(".divider").count(), 2);
    await visit("catalog");
    const records = await page.request.get(base + "/api/v1/catalog/snapshots");
    const active = (await records.json()).items.find((s: any) => s.active);
    await other("admin/catalog/snapshots/" + active.digest + "/activate", {
      expected_revision: active.revision,
      selected_package_ids: active.packages
        .filter((p: any) => p.enabled)
        .map((p: any) => p.id),
    });
    await page
      .getByRole("button", { name: /Activate for new jobs/ })
      .first()
      .click();
    await page
      .getByRole("alert")
      .filter({ hasText: "REVISION_CONFLICT" })
      .waitFor();
    await visit("targets");
    await press("Rotate credential");
    await page.locator("[data-state=committed]").first().waitFor();
    await press("Drain");
    await page.locator("h2 + div [data-state=draining]").first().waitFor();
    await press("Resume");
    await page.locator("h2 + div [data-state=active]").first().waitFor();
    await press("Revoke");
    await press("Confirm revocation");
    await page.locator("h2 + div [data-state=revoked]").first().waitFor();
    await page.locator("[data-state=offline]").first().waitFor();
    await press("Sign out");
    await page.locator("input[name=token]").waitFor();
    assert.deepEqual(errors, []);
    const receipt = {
      extensions,
      browser: browser.version(),
      viewports: ["1366x900", "390x844"],
      mode: "SYNTHETIC_DEMO",
      job,
      cancelled,
      events: report.events.length,
      owner: [
        "registration",
        "unqualified alias rejection",
        "stale preset and catalog",
        "published history",
        "credential rotation",
        "idle drain/resume/revoke",
        "logout",
      ],
    };
    console.log("Browser workflow", JSON.stringify(receipt));
    return receipt;
  } finally {
    await browser.close();
  }
}
