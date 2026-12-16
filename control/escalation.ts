import { check, canonical, tx, job, event } from "./store.ts";
import { validateRoute } from "../pi/provider.ts";
// An operator opts in separately for each workspace. No automatic fallback.
export function externalProfile(workspace: string) {
  const {
    PI_EXTERNAL_URL: url,
    PI_EXTERNAL_MODEL: model,
    EXTERNAL_APPROVED_WORKSPACE: approval,
    EXTERNAL_MAX_REQUESTS: limit,
    ALLOW_EXTERNAL_CODE_TRANSFER: permit,
  } = process.env;
  const count = Number(limit);
  check(
    permit === "yes" &&
      workspace === approval &&
      url &&
      model &&
      Number.isSafeInteger(count) &&
      count > 0 &&
      count <= 100,
    "EXTERNAL_DISABLED",
    403,
  );
  validateRoute({ external: true, model, baseURL: url });
  return {
    profile_id: "approved-external",
    model,
    limit: count,
    digest: canonical([url, model, workspace, count]),
  };
}
export async function charge(jid: string) {
  await tx(async (c) => {
    const j = await job(c, jid);
    check(
      j.model_policy_id === "approved-external" && !j.cancel_requested,
      "EXTERNAL_DISABLED",
      403,
    );
    const p = externalProfile(j.workspace_id);
    check(
      p.digest === j.models.main.digest &&
        Number(j.external_requests || 0) < p.limit,
      "EXTERNAL_BUDGET_EXHAUSTED",
      403,
    );
    j.external_requests = (j.external_requests || 0) + 1;
    await event(c, j, "model.external.authorized", {
      used: j.external_requests,
      limit: p.limit,
    });
  });
}
