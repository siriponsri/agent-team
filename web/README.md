# Agent-team owner console

Build from the repository root with `pnpm exec vite build web`. The control plane serves `web/dist` and the same-origin `/api/v1` API. Use the control plane URL from the local runbook. Hosted fonts, external UI services and third-party logins are unnecessary. The development loopback URL or an HTTPS origin is required for browser cryptography.

## Workflow

1. Sign in with the owner token. The browser receives an HttpOnly session cookie and keeps its CSRF token in memory. Sign out from the header to end the session. Language preference persists in local storage. The initial language is Thai.
2. Open Targets, create a one-time pairing code, and redeem it using the independent runner as described in the runner guide. The runner binds its root when it connects. Only an authenticated target with a journal appears in the list of workspaces. Rename a workspace in its details without moving the root. Check the OS and isolation profile before sending work.
3. Open New job. Select a workspace with its bound target, choose a published team preset, enter a goal and optional acceptance criteria, and submit once. The console requests local-only routing and uses the role aliases configured in Models. GPU placement is decided on the server. The synthetic provider runs real runner operations. Use disposable Git repositories in development.
4. Bookmark the job URL to reopen its identity. The Plan tab shows role dependencies and progress. The Events tab follows durable SSE sequence numbers, deduplicates events and reconnects from the last contiguous sequence. The visible list keeps 120 events. On reload the browser restores the last sequence from session storage, reads its visible tail from the authenticated API and resumes the stream at that cursor. Event contents are never cached in browser storage. Tests displays the recorded verification and runner receipts. Changes & files previews text up to 48,000 characters and downloads the complete retained file. Export evidence downloads JSON containing the job snapshot, event history through that snapshot and the operation ledger read at export. Download the original artifacts separately.
5. Steering adds a message to the current job. Cancellation requests a transition. Wait for the recorded result before assuming that an operation has stopped. A pending decision presents its proposal and server-provided actions. After a lost response, repeat the same input in the same tab. Hashed request fingerprints and opaque idempotency keys persist for uncertain responses until a definitive reply. No owner credential or goal text is saved by this logic.

## Administration

- Presets support drafting, publishing an existing version and archiving. A newly published version affects future jobs. Role order, mandatory reviewers and stale revisions are enforced by the server.
- Models takes immutable metadata and SHA-256 digests as lowercase hex. Validation and qualification are separate. Only eligible aliases can be bound. Check Diagnostics for admission. A fixture can run without an admitted GPU.
- Capabilities imports a staged digest from the catalog tooling. Inspect source, license, version, placement and role restrictions in the package details. Search filters the visible packages. The selected count includes hidden packages. Activate only the intended qualified set. Reapply a previous snapshot to restore its selection. The server resolves individual skills for each task.
- Drain a target before orderly revocation. Rotation status is polled while this screen remains open. Revocation does not confirm process termination.
- Diagnostics reports the control plane, counts of jobs by state, connected targets and current routing admission. Unknown or inaccessible services display an error. A previous heartbeat alone cannot establish readiness.

## Project evidence and releases

Each extension view is scoped to one registered workspace. The hash URL can include a workspace and source job, for example `#lab/<workspace_id>/<job_id>`. Selecting another workspace discards the previous source selection. Browsers remember the most recently viewed workspace ID for the tab. Forms use authenticated project mutations with request identities, entity revisions and active-pointer guards. Refresh a stale screen before considering the new state. Acknowledgement of a mutation alone never proves execution.

- **Job detail.** Review checks, command receipts and source artifacts before attesting to a free-text acceptance criterion. Attestation records the reviewed artifact revision. Retry asks the coordinator to re-evaluate the decision. The job retains its own release, workflow and model policy. The Details tab displays recorded generation routes. The fixture provider has no live model calls.
- **Memory.** Choose a completed source job, enter a topic and note, then search by words in the note. Inspect trust, expiry, revision and matched term count. A correction creates another revision. Re-query to verify retrieval. Archived notes leave retrieval. Deletion tombstones content. Copies already downloaded outside the application must be reviewed separately.
- **Evolution Lab.** From a completed job choose Derive a skill. Select an actual runner artifact and role. Qualification here checks the advisory text contract. It grants no tools and establishes no production utility. Create an experiment with an objective, source skill if appropriate, seed and fixed candidate budget. Start, pause, resume or cancel it. Manually stage prompts and repair limits, or use the optimizer to consume the remaining budget.
- **Evaluations.** Inspect rejected proposals, scope, frozen evaluator, paired software checks and missing metrics. Run selection before the locked holdout. A final split is single-use. Individual protected cases stay hidden. The compiler recovery evaluator measures a software contract only. No GPU or model-quality result is inferred.
- **Releases.** Stage a qualified candidate, start canary, and choose the canary explicitly on New job when performing controlled trials. Supply pairs as a JSON array of objects with `baseline_id` and `candidate_id` containing distinct matched job IDs. The server validates identity, repetitions, receipts and comparison scope. Production activation requires its own evidence. Activation changes the pointer for subsequent jobs. Check that previous jobs retain their pinned releases. Enter a reason before rollback or revocation. The synthetic deployment proves pointer transitions only.
- **Research.** Attach a claim to an observed runner artifact. Integrity verification tests the artifact bytes against the recorded digest. Export the evidence lineage and limitations. A separate reproduction needs a fresh job in a separate workspace. Integrity alone cannot establish scientific validity.
- **Training.** Consent to a redacted development export for one job. Prepare a draft using its export identity. Start only under a configured backend and approved compute grant. Observe the receipt before using checkpoint, resume or cancel. Disabled and unknown states convey no progress claim. Revoking an export does not erase downloaded copies.

## Repeatable Linux browser verification

Run after building the console. Install the locked Playwright browser with `pnpm exec playwright install chromium` or set `CHROMIUM_PATH` to a compatible local executable. Optionally set `SCREEN_DIR` to an empty output directory.

```sh
node tests/integration.ts --web
```

The test creates a disposable PostgreSQL cluster and Git repository, launches separate control and runner processes, and uses a fresh browser profile. It submits synthetic jobs against the independent runner, reads a real diff, verifies the browser evidence export, tests offline recovery, checks Thai and English at desktop and mobile viewport sizes, and exercises owner mutations including revocation. Never call the exported helper against an existing deployment. A desktop Chromium viewport is not a native mobile device, and a synthetic provider does not demonstrate real model quality. Browser connectivity loss is different from runner disconnection. Run the companion `node tests/integration.ts` suite for runner process recovery.

The extension browser harness in `web/lab-e2e.ts` runs within the same disposable workflow. It checks safe literal rendering of untrusted note text, revision history, retrieval after correction and deletion, skill derivation, experiment pause/resume, rejected protected input, paired selection, holdout, a stale two-tab activation conflict, pinned release behavior across rollback, research integrity and the disabled trainer path. The harness also checks keyboard actions, focus restoration and unavailable metrics. The production paired utility gate, native clients, hardware and a live trainer require separate evidence.

## Read-only test results

Open AI Operations and select Find test results, or bookmark `#receipts`. See the [Thai Windows walkthrough and optional Opensky plan](../docs/OPENSKY_HANDOFF_TH.md).
