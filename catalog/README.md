# Capability operations

Node 24. Run from the repository root. `node catalog/manage.ts verify` compares the actual seed to CAPABILITY_MANIFEST.json. `node --test catalog/*.test.ts` exercises immutable role-scoped resources, stale changes, digest failures, grounded scripts, duplicate runner receipts, Git selection, synthetic MCP negotiation and a synthetic paired context comparison.

## Trust and placement

Four built-in private skills ship in skills.ts. Team orientation, backend contract, change review and completion evidence use role and keyword selection. The first instruction level is bounded at 3,500 characters per module and 10,000 combined. Additional resources are addressed through catalog.read with an id such as team-core/verification.md. Reads are resolved against the job snapshot. Workspace instructions still come from runner AGENTS.md. An imported package cannot modify platform authorization, grant new tools or execute an extension during import. Pi's executable adapter lives in pi/extension.ts. A foreign plugin requires an explicit adapter. Automatic execution of third-party hooks is unsupported.

The operator controls the catalog directory under TEAM_HOME. Keep it out of the target workspace. Run one coordinator writer, stop the coordinator for command-line activation and restore. Snapshot files are immutable by digest with an atomically replaced active pointer. Job pins survive updates. A missing pointer must be recovered from backup before restarting an existing installation. Grants are host-specific and excluded from backups. Revalidate and reprovision them after restore. Keep old snapshots until all related jobs and backups have expired. Imported capabilities are initially disabled. A package with reviewed evidence still needs an active selection and any target-side grant. Emergency disablement for existing jobs requires cancelling jobs and removing their grants. A running process must be reconciled.

Third-party candidates start disabled. upstream.json records GitHub README and available license blob IDs observed during the build. modules.json records selected SKILL.md and Anthropic license blobs. These identify files on the reviewed default branches only. No third-party script, weight, external service or global skill installation is needed. Installation must verify the operator-selected immutable commit and its actual license, including per-module licenses. Vercel license provenance needs explicit verification when absent from the selected tree. No third-party installation or live credential check is claimed here.

| Research ID | Adapter and qualification |
| --- | --- |
| superpowers-selected | Import the four named modules only. Run plan, debugging, verification and review tasks. Exclude instructions that conflict with the deterministic coordinator. |
| vercel-agent-skills | Select React and web design modules. Verify component output and narrow viewport. Keep deployment hooks disabled. |
| anthropic-skills | Select frontend-design, webapp-testing and mcp-builder with their license files. Verify a browser and protocol fixture. Markdown import excludes scripts. |
| supabase-agent-skills | Select PostgreSQL guidance. Verify a disposable schema and query plan. Hosted credentials are unnecessary. |
| playwright-cli, agent-browser | Install a pinned binary or Node entry point on the runner. Register one fixed argv action per approved CLI grant and call via mcp.call with empty arguments. Check against a disposable loopback page. Use browser.inspect for built-in browser inspection. |
| playwright-mcp | Install pinned stdio server on runner. Exercise a loopback navigation call and verify response, route policy and shutdown. |
| serena | Install a pinned isolated environment on runner, review GPL and component licenses, bind the language server to the test repository and check symbol lookup. |
| context7, github-mcp | Install pinned local stdio connectors centrally. A separate outbound data route and explicit credential scopes are required. Use a synthetic documentation query or read-only forge query. A local server binary does not provide an offline copy of hosted data. |
| gsd-core, bmad | Inspectable alternatives only. Blocked from activation because they take ownership of workflow scheduling. Replacing the workflow owner requires an explicit new architecture decision. |

## Install and qualify

Obtain an audited local checkout of the exact source shown by `node catalog/manage.ts seed`. Use HTTPS origin and full immutable commit, locked dependencies and a trusted installer. Run the build steps documented at that revision on the intended host. Record actual executable, entry module, dependency lock, runtime, license, operator and test evidence. Git packaging reads only committed regular blobs. Origin checks alone cannot establish authenticity. Verify source signatures or independently pinned commit identities. The importer does not install binaries or execute upstream build scripts.

~~~sh
CAT="$TEAM_HOME/catalog"
node catalog/manage.ts git-pack supabase-agent-skills "$REPO" "$COMMIT" catalog/skill-profile.example.json "$OUT/package.json"
node catalog/manage.ts verify "$OUT/package.json"
~~~

Use a new output path for each version. Adjust the example to match the selected license, notice, runtime, tested OS, role, goal keywords and expected artifacts. Add a tools array listing exact authorized tool names for a connector. Supply license_evidence with a verified local license file if missing upstream. For original helpers, use `node catalog/manage.ts pack fields.json package.json` with the schema.ts package fields excluding digest. For a script specify kind script, placement runner, network none, runtime node24, tools ["script.run"], scripts [{ "path":"audit.mjs", "content":"..." }], resources [] and a full revision. Each helper is a standalone trusted module with no model-supplied argv. Use an isolated test account and never authorize arbitrary Markdown code.

For executable tests, adapt grant.example.json outside source control. Set enabled only after executable and argument review, set package_digest and hash the actual executable and every entry module. Provide a request JSON with path for scripts, or name and arguments for CLI and MCP. The probe executes the reviewed command under the caller's native identity in a disposable working directory. It has no OS sandbox. Use an isolated host or container with outbound traffic restricted by OS policy. Only probe external services with separate authorization.

~~~sh
node catalog/manage.ts probe "$OUT/package.json" "$OUT/probe-policy.json" "$OUT/request.json"
~~~

Review results independently. A successful invocation establishes transport only. For Markdown, test in a separate catalog and review the enabled and disabled contexts and expected reference behavior. After functional and license review create a review JSON containing result PASS, exact digest, license_reviewed true, target and a receipt reference. This file is an operator attestation. Keep its original receipts and exclude secrets. No model or owner HTTP endpoint may invoke stage.

~~~sh
node catalog/manage.ts stage "$CAT" "$OUT/package.json" "$OUT/review.json"
node catalog/manage.ts import "$CAT" "$ARTIFACT_ID"
node catalog/manage.ts list "$CAT"
node catalog/manage.ts activate "$CAT" "$QUALIFIED_DIGEST" "$CURRENT_REVISION" team-core change-review completion-evidence backend-contract supabase-agent-skills
~~~

Use the returned artifact_id, then qualify the import as described below before activation. The owner API accepts the same staged artifact_id and activation selection. Include all IDs to retain. Omit an ID to disable it. Pass the prior snapshot digest, its original enabled IDs and current revision to roll back. Repeating with a replacement package creates a new version while old snapshots retain their original bytes.

## Local grants and lifecycle

For execution, transfer the active snapshot metadata and policy to the selected machine using a trusted channel. Use the exact catalog_digest and manifest_digest from the reviewed package summary. The grant command reports required digests on mismatch and never auto-approves. For scripts omit command and executable_digest. For MCP and CLI use absolute paths, fixed args and separate hashes for secondary entry points. Use dedicated permissions on the full dependency tree. A runner cache is private to a bound target. Central grants live under the catalog itself.

~~~sh
node catalog/manage.ts grant "$CAT" "$RUNNER_HOME/cache" "$PACKAGE_ID" "$OUT/grant.json"
~~~

The first argument can be a trusted offline copy of the active catalog. Use the central catalog as destination for a QML connector. Remove the grant file to revoke subsequent calls. For intentional external calls set external true and supply only approved backend environment variable names in secrets. Central invocation also requires ALLOW_EXTERNAL_CONNECTORS=1 for approved outbound routes. Never pass provider credentials in prompts or policy files. Local-only operations require no connectors.

Model-facing methods are script.run with package_id and path, mcp.call or connector.call with package_id, name and arguments. The control plane adds metadata from the pinned snapshot, enforces role restrictions and the runner requires a matching local manifest digest. Each MCP call starts a verified stdio executable, negotiates capabilities, lists tools, calls one approved tool and closes the client even on failure. This lifecycle does not preserve stateful browser sessions across calls. Only trusted-native adapters that clean up descendants are suitable. Generic stdio transport cannot enforce filesystem or network isolation or guarantee child process cleanup after a host crash. External connectors must use isolated accounts and OS egress controls. Never blindly replay an uncertain operation.

## Paired evidence

Run `node catalog/compare.ts trials.json` with an array of records shaped as in compare.ts. Supply one enabled and one disabled run per fixed task, distinct job IDs and catalog digests, the same baseline and exact profile. Capture result, elapsed_ms, retries, human_corrections, invalid_tools and receipt. Record resource telemetry and QA observations alongside receipts. A blocked or unrun pair gets no outcome delta. The included fixture measures context selection only. Live task quality is NOT_RUN pending W17.

## Mandatory scoped promotion gate (supersedes direct activation after import)

Only bundled, digest-matched private instructions have BUILTIN status. A third-party package transitions from STAGED to integrity VALIDATED and IMPORTED_DISABLED. Neither prose nor a probe receipt grants compatibility. A trusted operator sets CATALOG_SCOPE to a JSON object with os, runtime, tool_version, profile and workflow reflecting the approved deployment envelope. Keep it identical on the qualification and service processes. For heterogeneous runner environments, restrict grants to matching targets and scope. Missing scope disables all imported capabilities.

~~~sh
node catalog/manage.ts binding "$OUT/package.json"
node catalog/manage.ts qualify "$CAT" "$IMPORTED_DIGEST" "$PACKAGE_ID" "$OUT/qualification.json"
node catalog/manage.ts activate "$CAT" "$QUALIFIED_DIGEST" "$CURRENT_REVISION" team-core backend-contract change-review completion-evidence "$PACKAGE_ID"
node catalog/manage.ts revoke "$CAT" "$PACKAGE_ID" "$NEXT_REVISION"
~~~

Use the four binding hashes with the strict qualification.ts evidence fields. Include scope, evaluator, evaluator_version, run_id, receipt_digest (sha256: followed by the 64 hex digits), valid_until (UTC ISO timestamp), result, canary and effects. All three outcomes must be PASS. Keep the actual signed-off independent run record with the release. This CLI trusts the offline operator's evidence attestation and does not independently audit behavioral quality. Invalid, expired, drifted or failed canary evidence cannot promote. A qualified snapshot is still disabled until activation. Concurrent writers serialize with a SQLite lock and compare the active revision before atomic pointer replacement. An interrupted pointer update either leaves the prior release or the complete replacement. Re-read the revision and digest before retry. Revocation prevents reactivation of the affected digest and removes it from the next selection. Existing jobs retain their immutable snapshots, subject to scope and expiry checks. Remove host grants for immediate stop of future calls and reconcile already running processes. Roll back to a prior non-revoked, still-qualified digest using the current revision.

### Run evidence, upgrades and recovery

An integrity import remains disabled. To prepare an offline qualification, save the output of `binding` together with the exact scope, evaluator identity and version, run_id, validity deadline and three PASS outcomes as fields.json. Exclude receipt_digest and runs from this input. Supply separate retained evaluator reports in the order behavior, canary, effects. Each JSON report needs kind, result, run_id, evaluator, evaluator_version, scope, package_digest and a nonempty observations array. The offline operator remains responsible for authenticating the evaluator and preserving run outputs.

~~~sh
node catalog/manage.ts seal fields.json behavior.json canary.json effects.json > qualification.json
node catalog/manage.ts qualify "$CAT" "$IMPORTED_DIGEST" "$PACKAGE_ID" qualification.json
node --test catalog/catalog.test.ts ops/catalog-upgrade.test.ts
~~~

The seal checks matching report identities and outcomes, hashes each report as canonical JSON and binds the complete qualification to receipt_digest. A hash alone does not establish independent authorship. Legacy attestations lacking run digests, expired proofs and mismatched deployment scopes fail closed. Requalify under the intended release before cutover. A new package revision needs fresh evidence and a new host grant. For an enrolled runner perform the local binding in runner/grant.ts using its exact approved snapshot. Removing a package from the active selection preserves previous job pins. A revoked digest cannot be reactivated. Use runner grant revocation and reconcile running effects for emergency withdrawal.

Each successful promotion appends the prior and next digest, revision, revocation and timestamp to the atomically replaced active.json. The SQLite file is only a writer mutex. Failed writes before pointer replacement may leave an inactive snapshot. Re-read the active revision and history after interruption. Restore the pointer from a consistent backup if it is missing alongside existing snapshots. The Linux paired fixture compares equal text normalization results on the local runner with and without the helper and checks revocation separately. Its measurements include no live model, native Windows or QML evidence.
