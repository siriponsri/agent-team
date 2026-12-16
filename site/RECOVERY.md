# Isolated multi-store recovery

Use the same verified source and Node 24 environment for both operations. On a disposable Linux host, run `node site/rehearsal.ts` from the repository root. It creates its own temporary PostgreSQL cluster, catalog and SQLite runner with a synthetic receipt. It exercises lock refusal, sequence skew, digest conflict, partial archive, verified restore, occupied database and ciphertext corruption.

## Capture

Stop admissions and drain all work. Reconcile unknown effects. Stop the controller, trainer, all runner processes, deployment workers and external writers for the entire capture. Prevent automatic restarts. Verify each journal was acknowledged through its final receipt. Use an authorized offline maintenance host with consistent private copies of all runner homes, or local access to the quiescent homes. A stopped SQLite database may need its WAL. Keep credentials, original Git repositories, private worktrees and release images separately protected. Do not copy weights. Use encrypted private storage with capacity for temporary cleartext SQLite snapshots and metadata. Restrict access to the bundle and protect against substitution with older bundles.

Set DATABASE_URL to the source PostgreSQL URI, TEAM_HOME to the central state directory, BACKUP_KEY_HEX to a separately managed random 32-byte key encoded in hex. Supply credentials via a protected environment. Use absolute paths and a new destination outside the source trees. Include every bound runner exactly once.

```sh
python3 -B site/checkpoint.py save "$NEW_BUNDLE" "$SITE_ROOT" "$FIRST_RUNNER_HOME" "$SECOND_RUNNER_HOME"
```

Capture holds the deployment lock and SQLite writer reservations. It checks the central cursors and receipt digests before and after the existing encrypted PostgreSQL and Pi export. It seals deployment metadata and SQLite snapshots using separate salted AES-GCM keys. The final authenticated COMMITTED manifest binds the encrypted files in order. Require successful exit and an isolated restore rehearsal before accepting this generation. Quarantine incomplete attempts. Check for temporary cleartext after host failure. Memory must accommodate the largest individual file and encryption buffers.

## Verify without activation

Use a separate maintenance environment. Set DATABASE_URL to an isolated empty destination inaccessible to services and TEAM_HOME to a fresh directory. Keep the same key. The restore parent must already exist and be private.

```sh
python3 -B site/checkpoint.py restore "$BUNDLE" "$NEW_RESTORE_DIRECTORY"
```

Expect RECOVERY_HOLD and a VERIFIED marker. Keep the isolated database and all paths offline even if a crash occurs after database commit. Never reuse partial destinations. Restored runner-N directories follow capture order starting at zero. Validate the recorded binding, root fingerprint, actual user changes, process ownership, credentials, release pointer, migration level, DR QA priority and active allocations independently. Review the site journal and all pending effects before any service restart. Hold removal and cutover require the existing operational reconciliation procedure. A successful offline verification establishes matching stored receipts. It cannot establish current hardware state or reconstruct external writes and in-flight actions.

## Rehearsal coverage

The service rehearsal in `site/lifecycle.py` runs only against the loopback cluster created by `node site/rehearsal.ts`. It passes the real deployment interpreter two independently staged copies of one build, using a local subprocess driver. It exercises fresh and repeated application, forced controller termination, re-enrollment avoidance, an interruption after the upgraded service starts, receipt replay without a second start, and rollback to the original directory. It compares both ModelVoyage inventory and target identities across restoration, verifies a marker file survives in the runner workspace and checks generated credential values against service logs and journal files. All model, external gateway and GPU steps in this driver report NOT_RUN. It cannot certify cross-version schema downgrade, Docker image builds, systemd, TLS, QML ownership or GPU readiness.

The combined restore always writes the controller recovery hold **inside the database restore transaction**, even for drained systems. A fault injected after database commit and before deployment extraction tests the window in which the restored database exists but the site lacks a verified pointer. Both the interrupted and successful restores must keep the database hold. The existing controller checks it before accepting work. A recovery marker is not evidence of operational readiness. Do not clear the hold before full reconciliation. Use `python3 -B -m unittest discover -s site -v` for independent stage receipt crash replay, stale plan and pointer rejection, credential and archive checks.

## Interrupted jobs and lineage

The rehearsal also seeds an accepted write and a pinned job, plus memory, skill, research, experiment, candidate, release, export and training records in the disposable cluster. It captures a secondary runner artifact, reopens the restored SQLite journal with the original workspace binding in an isolated process, then submits the same operation twice. Both replies must reference the same unknown-outcome receipt. A writer fence stays active and owner content must remain unchanged. This tests recovery at the Runner dispatch boundary. It does not connect an operational client or waive a reconciliation decision.

Check the restored database while isolated with `node ops/restore-check.ts`. Review unresolved_operations alongside unresolved_training and unresolved_jobs. The release command refuses unresolved effects and training even with a matching schema attestation. Preserve the hold when evidence is incomplete. Recover from a different verified generation if reconciliation cannot be established. Never replay a write to discover whether it happened. Verify live credentials outside the restore directory because runner enrollment tokens are intentionally not bundled.

The verifier compares revision history, current entity snapshots, deletion tombstones, job references, candidate and release links, exports, training and oracle references, artifacts and journal identities. The negative probes restore an old memory payload, remove a referenced artifact, corrupt the candidate digest and remove a history revision inside transactions that are rolled back. For the legacy v1 migration and Pi transcript case also run `node --test ops/backup.test.ts`.
