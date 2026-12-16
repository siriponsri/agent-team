# Runner operations

Run from the source root with Node 24 and the frozen dependencies installed. See [contract.md](contract.md) for wire arguments. Keep one independent runner home per workspace grant. The runner needs no inbound port.

## Local pairing

Choose a dedicated private local directory outside both the runner source and the test repository. The command below creates the directory with mode 0700 if absent. On Windows use a private directory with a user-only ACL. Start with a disposable, initialized Git repo that has at least one commit. The account running trusted commands must have the intended development privileges only. An owner creates a short-lived enrollment on the API. Pass its secret via a private environment variable for the first invocation only.

~~~sh
export TEAM_URL=http://127.0.0.1:4310
export RUNNER_ROOT="$HOME/dev/synthetic-repo"
export RUNNER_HOME="$HOME/.local/state/agent-team/synthetic"
export RUNNER_PROFILE=trusted-native
# Optional browser capability. Configure before pairing.
export CHROMIUM_PATH=/absolute/path/to/chromium
export RUNNER_ORIGINS=http://127.0.0.1:5173
# Set ENROLLMENT_SECRET privately before first launch
node runner/index.ts
~~~

~~~powershell
$env:TEAM_URL = 'http://127.0.0.1:4310'
$env:RUNNER_ROOT = (Resolve-Path "$HOME\dev\synthetic-repo").Path
$env:RUNNER_HOME = "$env:LOCALAPPDATA\agent-team\synthetic"
$env:RUNNER_PROFILE = 'trusted-native'
# Inject ENROLLMENT_SECRET privately
node runner/index.ts
~~~

On restart remove ENROLLMENT_SECRET and reuse the same configuration, directory and identity. Use a separate enrollment, checkout and journal for WSL. Each remote endpoint requires HTTPS/WSS. Configure API_URL with the complete /api/v1 path only if overriding TEAM_URL. The runner pins the API address, workspace identity, profile, origins, explicit tool filter and journal identity. It keeps tokens in a file under RUNNER_HOME with private POSIX permissions. Protect Windows ACLs, backups and parent directories separately. Never include the directory in a transfer bundle. Rotation installs a pending credential, reconnects, and commits locally on welcome. A revoked connection cannot stop a detached process.

## User service installation

From a stable extracted release, run the frozen dependency installation from the root first. Set the pairing environment above. Use the following commands instead of manually launching the foreground runner. Linux and WSL require an active systemd user manager. Windows requires Task Scheduler and Windows PowerShell under the intended user's account.

~~~sh
node runner/install.ts enroll
node runner/install.ts install
node runner/install.ts status
~~~

The enrollment step can also be performed implicitly by install. Unset the one-use enrollment secret after use. Startup reads settings in RUNNER_HOME/service.json. The service uses existing credentials in the private home. Enable login persistence only under the user's normal account policy. Do not run as administrator. Keep the source directory at the registered path. Drain every writer before upgrade, run `node runner/install.ts uninstall` from the original location, preserve the private home and install from the new verified path. Uninstall leaves credentials, process evidence, worktrees and logs intact. On service manager registration failure inspect the named unit or task and the private service.json before retrying. Test the actual manager and automatic login restart on each target.

## Local grants and limitations

- Default read-only grants provide selected workspace file tools and artifact access. RUNNER_TOOLS can narrow the list to comma-separated exact tool names. Scripts and MCP still need separate local digest grants under RUNNER_HOME/cache, as described in the catalog documentation.
- Trusted native grants include structured argv with shell expansion disabled. Explicit executable names such as pwsh or bash still invoke a shell. Commands, repository hooks and toolchain code can access resources available to the OS user. Use only trusted repositories and tasks. The working directory, credential filtering and path checks do not confine arbitrary native code. Never expose private information to this account merely because the model is local.
- The restricted profile checks Linux bubblewrap with isolated namespaces and binds system /usr read-only plus the selected repo at /work. It clears environment and network access. It does not grant Git, patches, LSP, MCP, scripts or browser tools. An unavailable probe denies terminal tools. Windows has no restricted implementation. A denied probe establishes fail-closed behavior only.
- Filesystem tools reject traversal, device names, symlinks and hard-linked files. Text patches use SHA-256 preconditions, private random staging names, Linux directory descriptors and per-file receipts. Windows uses native realpath/identity checks and requires native testing. Avoid concurrent untrusted changes to parent directories. There is a residual interval between final version check and replacement, and a multi-file edit can leave an applied subset. Never overwrite later user edits to recover.
- Worktrees start at the approved commit. Changes in the original dirty workspace stay there. Integration accepts distinct text paths and selected assets up to 1 MiB each, including additions, edits, deletes, renames and executable modes. Rename receipts pair the added path with the original deletion. Overlapping edits, Windows case-only moves, other binary files and CRLF digest mismatches require manual review. Use a second explicitly approved owner workflow for larger assets. No asset may be skipped silently. Detached worktrees stay available for inspection. Use git worktree list and remove a specific clean worktree only after review. Do not delete RUNNER_HOME or prune active records.
- Playwright opens a fresh isolated preview context with loopback origin filters. Use known local apps only. It is not a network sandbox. TS, TSX, JS and JSX support hover, definition, references, rename preview and bounded compiler diagnostics. See contract.md for the operational preflight and browser test workflow. LSP uses the language server with explicit TypeScript 6 tsserver because the TypeScript 7 compiler package has no legacy tsserver.js. Inspect browser availability with the actual binary and run the tests. Merely resolving a path is insufficient.
- Terminal log artifacts are capped at 16 MiB per command. Output uses 32 KiB byte cursors. Timing and truncation are in the final process detail. Filtering removes common tokens and control credentials but cannot detect every secret, including arbitrary file contents. Use synthetic data, do not print credentials, and review artifacts before sharing. Keep a disk-space margin for logs, worktrees, SQLite and backups.

## Recovery

A detached Node supervisor owns each command, records OS start information and an atomic final result, and honors cancellation files and the execution deadline even while disconnected. Linux uses a process group. Windows uses taskkill /T /F against a live child. Escaped daemons, destroyed supervisors, native Windows behavior and nonstandard group handling need independent verification. Never assume expiry proves that descendants stopped.

Stop the runner before offline inspection. Use the original environment with the same grant and profile.

~~~sh
node runner/reconcile.ts
~~~

This prints unresolved operations, PIDs, start identities and observed file hashes. A live supervisor retains ownership. If a process survived, let it finish or request cancellation via the original job. If no reliable completion exists, inspect OS ownership and descendants, compare actual user changes and staged paths against the journal and preserve any later edits. After personally confirming that the writer and descendants have stopped and the files have been reviewed, record failure of the unresolved operation locally.

~~~sh
node runner/reconcile.ts OPERATION_ID --verified-stopped-and-files-reviewed
node runner/index.ts
~~~

For an interrupted structured patch, after review and local backup use `node runner/reconcile.ts OPERATION_ID --restore-matched-only` before closing it. This restores only paths that still match the staged result. Inspect again after interruption. Stop if the owner has independently made an identical edit. Resolve independently changed paths manually. Version 2 of the journal adds preimages, grant digests and job catalog pins. The journal contains private historical source bytes and must stay on the protected runner. Older rows without preimages cannot be restored automatically.

The command refuses known live writers. It does not rerun, undo or declare the mutation successful. Reconnection replays missing durable receipts. If the journal is missing or changed, stop and recover the original identity, DB, WAL and worktrees from a consistent snapshot. Reconcile workspace changes and processes before reconnecting. Creating another identity to clear an unknown operation is unsafe.

For backup, quiesce jobs and supervisors, stop the runner, then copy the entire private home, workspace and Git metadata together with permissions to encrypted storage. Keep the same canonical paths and filesystem identity. A restore to another device changes file identity and requires new enrollment after manual reconciliation. The central database cannot recreate uncommitted work.

## Qualification

~~~sh
node --test runner/*.test.ts
~~~

Set CHROMIUM_PATH to a working browser to include the preview test. The transport test uses a real runner against a synthetic WebSocket peer. The main integration suite separately tests the control plane. On Windows and WSL repeat these commands with independent grants and verify process-tree termination, case handling, cancellation, and journal replay on each OS. Keep native evidence separate from Linux results.

## Pin a runner utility to an enrolled device

These steps apply only to runner-side scripts, CLI adapters and MCP servers. Use the original RUNNER_HOME, RUNNER_ROOT and RUNNER_PROFILE=trusted-native. First enroll the runner. The operator verifies the selected package, scope and its exact executable and artifact hashes, then stages its reviewed grant under RUNNER_HOME/cache as described in catalog/README.md. Keep a verified private copy of the active catalog snapshot JSON for offline binding. Use the exact snapshot bytes from snap-<hex>.json in the central catalog store and the corresponding sha256-prefixed digest. Keep all model files on QML. The snapshot is metadata and approved utility source only.

~~~sh
node runner/grant.ts bind "$PACKAGE_ID" "$CATALOG_DIGEST" "$SNAPSHOT_PATH"
~~~

The binding records proof expiry, grant contents, OS and machine identity, Node version, execution profile, enrolled target and workspace, canonical repository identity and journal identity. Every paired utility call checks this binding before creating its supervisor and again inside the helper. No model-controlled argument can create a binding through the tool protocol. Native administrator or trusted shell access can change local files, so maintain separation between hosts and untrusted work.

~~~sh
node runner/grant.ts revoke "$PACKAGE_ID" "$CATALOG_DIGEST"
~~~

Revocation denies future admissions, including retained jobs that use that pinned utility. It does not undo prior effects or prove that a running process terminated. Reconcile any such process under the existing operation ID. The old grant file cannot re-enable a revoked snapshot. Requalify with a new, evidence-bearing snapshot and bind its reviewed grant after a target change, expired scope or revocation.

During partial patch recovery, only journal-confirmed applied paths whose current bytes and native Unix modes still match the staged result can be restored automatically. Paths with missing completion receipts require manual review even if they match the intended bytes. Re-running recovery does not modify already restored paths. Windows mode and case behavior still need a native check.
