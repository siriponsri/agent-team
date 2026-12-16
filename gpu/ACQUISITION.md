# QML acquisition and provenance

The selected primary is Qwen3 Coder 30B A3B Q4_K_M (17,988,419,552 bytes). Qwen3.5 9B Q4_K_M (5,680,522,464 bytes) is a fallback for resource-limited tasks subject to separate quality and capacity qualification. Both text bundles require 23,668,942,016 bytes before overhead. Fallback is explicit, never a silent switch. The optional 9B vision projector is metadata-only in this plan. No vision trial or allocation is implied.

The metadata review compared Hugging Face revision endpoints for both bases and both quantizations to models.lock.json. selection.json records URLs, license tags, immutable file identities, architecture metadata, base tokenizer/template blobs, engine and parser requirements. Both base and quantized repository metadata declare Apache-2.0. Preserve the original licenses, notices, provenance and modification disclosures when redistributing. This deployment consumes artifacts privately on QML. The selected plan does not authorize repackaging. Devstral has differing license metadata, and the remaining challengers lack fresh selection review. All remain disabled. The precise served template digest, operator support, tool-call parsing, memory peaks, quality and QA coexistence require separate verification after acquisition.

Generate the plan with the release source-tree SHA-256. Use a derived output path outside the tree digest.

~~~sh
python3 -B gpu/acquire.py manifest --source-tree-sha256 "$TREE" > MODEL_ACQUISITION_PLAN.json
python3 -B gpu/acquire.py metadata --model qwen3-coder-30b
python3 -B gpu/acquire.py metadata --model qwen3.5-9b
python3 -B gpu/test_acquire.py
~~~

Only the last test command opens a local fixture server. Metadata uses the public JSON endpoints only. Never run a download in Work, on the notebook or in a Docker build. Use the supervised site command `teamctl models sync` from the deployment runbook. The former `node gpu/artifacts.ts fetch` is removed. The host guard requires the trusted root installation record, SSH host key, machine ID, mount UUID, release, plan and selected IDs. Keep root-owned paths private and avoid changing mounts during acquisition.

All data is confined to QML under /data/agent-team. The transfer uses direct HTTPS with origin-restricted redirects and no bearer tokens. Public artifact authentication failures require checking upstream access before retry. The model service mounts a single immutable bundle read-only. The downloader verifies the immutable pin against upstream before requesting new bytes. A repeated sync of an intact bundle rehashes locally without network dependency. No automatic model manager, implicit hub fallback or model-containing image is required.

A serialized store lock protects free-space checks and per-bundle and SHA-256 locks protect publication. Budget the complete outstanding file even when a partial exists to allow a safe restart. Rollback copies already consume measured space. Strong ETags and exact Content-Range are required for resume. Ignored ranges restart from zero. Timeouts or interrupted writes keep private partials on the same filesystem for retry with the same plan. Hash failures discard invalid partials. Conflicting complete bundles are moved to quarantine and reported, never overwritten. Stop and reconcile active consumers before any manual cleanup. No timed deletion of partials, quarantine or older rollback bundles is automatic. Release the space only after identifying abandoned jobs and preserving rollback evidence.

Read models/manifests for bounded receipts, progress and request bindings. A killed process can leave a STARTED or TRANSFERRING record. First inspect the supervisor and locks, then replay the same operation identity. A verified receipt confirms byte identity only. Preserve failure logs and reconcile any QA pressure before retry.

## Selected model acceptance

Keep the primary and explicit fallback in separate qualification runs. Never enable both based on one trial. Run the acquisition tests on Linux with Python 3. The fixture temporarily applies the private file mode mask used by the QML CLI.

After both independent qualification runs, export the selected text profile rows unchanged from the site policy (one row per model, preserve JSON property order). Run the following on the protected evidence host with Node 24.

    node gpu/selected-reports.ts SELECTED_PROFILES.json EVIDENCE_DIRECTORY

The verifier checks both required manifest identities, separate reports and the existing task, operator and application evidence. A successful check covers stored evidence only. Recheck live admission before each dispatch. The existing-service pilot remains subject to its own fleet checks.
