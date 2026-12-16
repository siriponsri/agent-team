import { strict as assert } from "node:assert";
import type { Page, Locator } from "playwright";

// Called only from the temporary PostgreSQL + loopback fixture in tests/integration.ts.
export async function labFlow(
  page: Page,
  project: string,
  job: string,
  submit: () => Promise<string>,
  shot: (name: string) => Promise<void>,
) {
  const navigate = async (tab: string) => {
    await page.locator('.lab-menu a[href^="#' + tab + '/"]').click();
    await page.locator('main[data-page="' + tab + '"]').waitFor();
    await page.waitForFunction(
      () => !document.querySelector("main [role=status] svg"),
    );
  };
  const create = (kind: string) => page.getByTestId("create-" + kind);
  const entity = (kind: string) =>
    page.locator('article[data-kind="' + kind + '"]').first();
  const post = async (control: Locator, status = 200, pointer = false) => {
    const response = page.waitForResponse(
      (r) =>
        new URL(r.url()).pathname === "/api/v1/lab" &&
        r.request().method() === "POST",
    );
    if(pointer) await control.click();
    else await control.press("Enter");
    const res = await response;
    const parsed = await res.json();
    assert.equal(
      res.status(),
      status,
      parsed.error?.code || "Unexpected status",
    );
    return parsed;
  };
  const act = (record: Locator, action: string, status = 200) =>
    post(record.locator('[data-action="' + action + '"]'), status);
  const state = (record: Locator, value: string) =>
    record
      .locator('[data-state="' + value + '"]')
      .first()
      .waitFor();
  await page.getByTestId("derive").focus();
  await page.keyboard.press("Enter");
  await create("skill").waitFor();
  assert.equal(await page.getByTestId("project").inputValue(), project);
  assert.equal(
    await create("skill").locator("select[name=job_id]").inputValue(),
    job,
  );
  await navigate("memory");
  const summary = page.locator(".lab-details summary");
  await summary.focus();
  await page.keyboard.press("Enter");
  const memory = create("memory");
  await memory.locator("input[name=key]").fill("browser");
  const attack =
    'ข้อมูลเก่า <img src=x onerror="window.unsafetest=1"> [link](javascript:alert(1))';
  await memory.locator("textarea").fill(attack);
  assert.equal((await post(memory.locator("button.primary"),400)).error.code,"UNTRUSTED_CONTENT");
  assert.equal(await page.getByTestId("note").count(),0);
  assert.equal(await page.evaluate(()=>Reflect.get(window,"unsafetest")),undefined);
  console.log("PASS blocked active markup before memory persistence");
  const injection="ข้อมูลเก่า <img src=x> [link](relative)";
  await memory.locator("input[name=key]").fill("browser");
  await memory.locator("textarea").fill(injection);
  const note = await post(memory.locator("button.primary"));
  const card = page.getByTestId("note");
  await state(card, "current");
  assert.equal(await card.locator("img").count(), 0);
  assert.equal(await card.locator(".prose").innerText(), injection);
  assert.equal(
    await page.evaluate(() => Reflect.get(window, "unsafetest")),
    undefined,
  );
  const retrieve = async (query: string) => {
    const form = page.getByTestId("retrieve");
    await form.locator("input").fill(query);
    const data = await post(form.locator("button"),200,true);
    await page.getByTestId("matches").waitFor();
    return data.items;
  };
  assert.equal((await retrieve("ข้อมูลเก่า"))[0].id, note.id);
  await card.getByRole("button", { name: "Correct" }).press("Enter");
  await card.locator("textarea").fill("ข้อมูลใหม่ · corrected");
  await post(card.getByRole("button", { name: "Confirm" }));
  await card.getByText("browser · r2").waitFor();
  assert(
    await card.locator("h3").evaluate((el) => document.activeElement === el),
  );
  assert.equal((await retrieve("ข้อมูลเก่า")).length, 0);
  assert.equal((await retrieve("corrected"))[0].revision, 2);
  await page.reload();
  await card.getByText("Revision history").press("Enter");
  await card.getByText("r2 · correct").waitFor();
  await shot("memory-history-en");
  await page.getByTestId("retrieve").locator("input").fill("corrected");
  await card.getByRole("button", { name: "Archive" }).click();
  await post(card.getByRole("button", { name: "Confirm" }));
  await state(card, "archived");
  await card.getByRole("button", { name: "Delete note" }).click();
  await post(card.getByRole("button", { name: "Confirm" }));
  await state(card, "deleted");
  assert.equal(await page.getByTestId("retrieve").locator("input").inputValue(),"corrected");
  assert.equal(await page.getByTestId("matches").count(),0);
  assert.equal((await retrieve("corrected")).length, 0);
  await navigate("lab");
  const skill = create("skill");
  await skill.locator("[name=artifact_id]").selectOption({ index: 1 });
  await skill
    .locator("textarea")
    .fill("Inspect the test log before reviewing changes.");
  const proposal = await post(skill.locator("button.primary"));
  const saved = entity("skill");
  await act(saved, "qualify");
  await act(saved, "enable");
  await state(saved, "enabled");
  const setup = create("experiment");
  await setup
    .locator("textarea")
    .fill("Repeat verification when a runner task fails");
  await setup.locator("select").selectOption(proposal.id);
  const experiment = await post(setup.locator("button.primary"));
  const study = entity("experiment");
  await act(study, "start");
  await act(study, "pause");
  await act(study, "resume");
  const stage = page.getByTestId("stage");
  await stage.locator("textarea").fill("Change control/server.ts");
  const rejected = await post(stage.locator("button.primary"));
  assert.equal(rejected.state, "rejected_scope");
  await stage
    .locator("textarea")
    .fill("Retry a failed verification within the repair allowance.");
  const candidate = await post(stage.locator("button.primary"));
  assert.equal(candidate.state, "structurally_valid");
  await navigate("evaluations");
  await page.reload();
  const valid = page.locator('[data-id="' + candidate.id + '"]');
  await page
    .locator('[data-id="' + rejected.id + '"] [data-state=rejected_scope]')
    .waitFor();
  const evaluation = await act(valid, "evaluate");
  assert.equal(evaluation.state, "evaluated");
  await valid.locator("dd[data-missing=true]").first().waitFor();
  assert.equal(
    await valid.locator("dd[data-missing=true]").first().innerText(),
    "—",
  );
  await page.setViewportSize({ width: 390, height: 844 });
  await page.locator(".lang").click();
  await page.locator("html[lang=th]").waitFor();
  await valid.getByText("ประเมินชุดทดสอบที่ล็อก").waitFor();
  await shot("selection-mobile-th");
  await page.locator(".lang").click();
  const result = await act(valid, "holdout");
  assert.equal(result.state, "qualified");
  assert.equal(result.data.holdout.results, undefined);
  const release = await act(valid, "publish");
  await navigate("releases");
  const current = entity("release");
  await act(current, "canary");
  await current.locator("[data-action=activate]").waitFor();
  await current
    .locator("summary")
    .filter({ hasText: "Compare paired job receipts" })
    .click();
  await current.locator("textarea[name=pairs]").fill(
    JSON.stringify([
      { baseline_id: job, candidate_id: experiment.id },
      { baseline_id: job, candidate_id: proposal.id },
    ]),
  );
  const invalid = await act(current, "utility", 404);
  assert.equal(invalid.error.code, "JOB_NOT_FOUND");
  await page.reload();
  await current.locator("[data-action=activate]").waitFor();
  // Keep a second owner view at the previous revision.
  const other = await page.context().newPage();
  try {
    await other.goto(page.url());
    const button = other.locator("[data-action=activate]").first();
    await button.waitFor();
    await act(current, "activate");
    await page
      .getByTestId("active-release")
      .filter({ hasText: release.id })
      .waitFor();
    await button.click();
    await other
      .getByRole("alert")
      .filter({ hasText: "REVISION_CONFLICT" })
      .waitFor();
  } finally {
    await other.close();
  }
  const pinned = await submit();
  assert.equal(await page.getByTestId("pinned").innerText(), release.id);
  await page
    .locator("[data-state=completed]")
    .first()
    .waitFor({ timeout: 60000 });
  await page.goto(new URL("/#jobs/" + job, page.url()).href);
  await page
    .getByTestId("pinned")
    .filter({ hasText: "Base release" })
    .waitFor();
  await page.locator('nav a[href="#releases"]').click();
  await current
    .locator("input[name=reason]")
    .fill("Verify rollback in the disposable project");
  await act(current, "rollback");
  await page
    .getByTestId("active-release")
    .filter({ hasText: "Base release" })
    .waitFor();
  await page.goto(new URL("/#jobs/" + pinned, page.url()).href);
  await page.getByTestId("pinned").filter({ hasText: release.id }).waitFor();
  await page.getByTestId("derive").click();
  await navigate("research");
  const claim = create("research");
  await claim.locator("[name=artifact_id]").selectOption({ index: 1 });
  await claim
    .locator("textarea")
    .fill("A runner artifact exists for this execution.");
  await post(claim.locator("button.primary"));
  assert.equal(
    (await act(entity("research"), "verify")).state,
    "integrity_verified",
  );
  await navigate("training");
  await create("export").locator("input").check();
  const ex = await post(create("export").locator("button.primary"));
  await create("training").locator("select").selectOption(ex.id);
  await post(create("training").locator("button.primary"));
  // Never contact a configured trainer through this browser test.
  if (!process.env.TRAINING_ENABLED) {
    assert.equal(
      (await act(entity("training"), "start", 403)).error.code,
      "TRAINING_DISABLED",
    );
    await page
      .getByRole("alert")
      .filter({ hasText: "TRAINING_DISABLED" })
      .waitFor();
    assert.equal(await page.locator("progress").count(), 0);
  }
  await act(entity("training"), "cancel");
  await act(entity("export"), "revoke");
  await page.setViewportSize({ width: 1366, height: 900 });
  await page.goto(new URL("/#jobs/" + job, page.url()).href);
  await page.getByTestId("goal").waitFor();
  return {
    project,
    note: note.id,
    skill: proposal.id,
    experiment: experiment.id,
    rejected: rejected.id,
    candidate: candidate.id,
    release: release.id,
    pinned,
    scope: "software-only",
  };
}
