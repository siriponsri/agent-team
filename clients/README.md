# Client integration and W16 checks
 
For bridges, provision TEAM_JOB_TOKEN on control and use that value as OWNER_TOKEN on the client process. This credential allows jobs and supporting reads across the single private project, with local inference only. It cannot administer settings or pair a runner. Use the owner credential only for trusted administrator actions.

Run from the installed source root with Node 24. Use a disposable runner workspace for commissioning. Set `TEAM_URL` to the control origin (default `http://127.0.0.1:4310`, HTTPS for non-loopback). Supply `OWNER_TOKEN` to the trusted service process via a secret injector. Keep it out of model prompts, working trees, command arguments and exported logs. The process is an owner-level bridge for a private deployment. Use one private `TEAM_CLIENT_DIR` per owner and deployment (default `~/.agent-team/clients`). Protect this folder with OS access controls. Never share a bridge with an untrusted user.

## CLI

```powershell
node clients/cli.ts targets
node clients/cli.ts workspaces
$env:TEAM_TARGET = 'replace-with-target-id'
$env:TEAM_WORKSPACE = 'replace-with-bound-workspace-id'
$env:TEAM_PRESET = 'focused-repair'
node clients/config.ts
$env:TEAM_REQUEST_ID = [guid]::NewGuid().ToString()
$j = node clients/cli.ts submit 'Run the agreed repository check' | ConvertFrom-Json
Remove-Item Env:TEAM_REQUEST_ID
node clients/cli.ts show $j.job_id
node clients/cli.ts sessions $j.job_id
node clients/cli.ts events $j.job_id 0
node clients/cli.ts operations $j.job_id
node clients/cli.ts artifacts $j.job_id
```

Use `artifact JOB ARTIFACT` to verify and return an item up to 256 KiB, `message JOB TEXT` to steer, `decide JOB DECISION retry REVISION` for a pending retry, or `cancel JOB`. A timeout has unknown outcome. Retry the identical body with the identical request ID. Use a fresh ID for each distinct mutation. `enroll` returns a one-use secret, so keep its output private.

## T3 Code and OpenBot

[Official T3 ACP instructions](https://github.com/pingdotgg/t3code/blob/main/docs/user/providers-acp.md) describe **Settings → Providers → Add provider → Show more → Local ACP command**. Use `node clients/config.ts` on the machine running the client server. Copy the executable and literal argument separately. Use the same command in a compatible [OpenBot custom ACP provider](https://github.com/nightly-labs/openbot/blob/main/docs/architecture/providers.md). The generated entries are form values. OpenBot's [PolyForm Noncommercial 1.0.0 license](https://github.com/nightly-labs/openbot/blob/main/LICENSE) needs review for your intended use. Neither application is redistributed.

The ACP adapter implements stable v1 via the installed SDK's agent(), onRequest() and ndJsonStream(). It requires text prompts and ignores client cwd, tools and supplied MCP servers for execution. Runner binding comes from TEAM_TARGET and TEAM_WORKSPACE. List sessions and open `job_<job_id>` to access an existing job. Reloading the original ACP session uses a persisted SQLite link scoped to the control origin. Never create a new thread to retry an uncertain submission.

## VS Code and AHP

Run `node clients/ahp.ts` with a distinct randomly generated `TEAM_AHP_TOKEN` of at least 24 characters. The [ahpd host](https://github.com/ahpio/ahpd/blob/main/docs/sdk/AGENT.md) serves AHP 1.1.0 on loopback port 4313 (TEAM_AHP_PORT). Configure a [VS Code Agent Host](https://code.visualstudio.com/docs/agents/concepts/agent-host) build that accepts a custom WebSocket host and the separate connection token. Use the generated endpoint with provider qml and a private transport if forwarded. Prefer the Authorization bearer header. Use only ephemeral connection tokens in clients limited to query authentication. Never put the owner token in a URL. If the installed build lacks a custom-host surface or compatible protocol, record the version and gap.

List sessions, open the CLI-created job by title and verify its job ID in the snapshot. The host retains chat identifiers, passes every command to the control plane and exposes no file/terminal/worktree ports. The direct Pi SDK runtime owns generation. Host chat completion means the job service responded. The job may still be executing.

### Shared AHP and ACP commands

First text in a fresh session submits a goal. Subsequent text steers the bound job. Use `/status`, `/events 0` (advance by the last returned sequence), `/artifact ID`, `/decision ID retry REVISION` or `/cancel`. Explicit cancellation is needed after the forwarding turn finishes. Acknowledgement does not establish process termination. Reopened histories show a current snapshot, with durable event history retrieved separately. Closing a client leaves the coordinator and runner running.

## Antigravity

Start `node clients/mcp.ts` with separate `TEAM_MCP_TOKEN` of at least 24 random characters. Follow [the MCP configuration instructions](https://antigravity.google/docs/mcp/). Merge only the generated antigravity.mcpServers entry into personal settings and supply the MCP credential privately. Use loopback port 4312 (TEAM_MCP_PORT) or an authenticated TLS reverse proxy, with non-browser POST requests. The stateless Streamable HTTP server rejects Origin-bearing requests. For trusted stdio clients use `node clients/mcp.ts --stdio`.

Use submit_job with goal and a distinct request_id, then get_job, list_jobs, get_job_events, get_job_artifacts (optional artifact_id), send_job_message, resolve_job_decision and cancel_job. All mutations require a request_id. Any outer IDE model may have its own charges and data transmission policy. Disable such models where local-only operation is required. MCP provides access to all jobs under this private owner. No server administration or runner enrollment tools are exposed.

## Evidence

Run `node --test clients/protocol.test.ts` with installed, locked dependencies. This uses a temporary loopback API fixture, a real CLI subprocess, an AHP WebSocket peer, ACP v1 stdio subprocesses and in-process peers and an MCP HTTP peer. See [dependency identities](../docs/build/DEPENDENCIES.json). For W16 repeat B01–B06 on actual installed clients, recording OS, application versions, job/session/target/workspace/worktree, preset, catalog, model policy, event cursors and cancellation receipt. Compare each with CLI output. Repeat after terminating just the UI. A client without a verified launch, reopen and control flow remains NOT_RUN.

With a recent known job, run `node clients/probe.ts JOB_ID` to verify the CLI and protocol peers against the running service. It launches private temporary bridges and inspects a job on the first AHP page, without starting new work.

## Installed bridges

Install locked dependencies from an immutable checkout. Use a private TEAM_CLIENT_DIR per deployment and identity. Set TEAM_URL, TEAM_TARGET, TEAM_WORKSPACE and TEAM_JOB_TOKEN for the installer. Remove OWNER_TOKEN from the bridge shell. Provide separate optional TEAM_AHP_TOKEN and TEAM_MCP_TOKEN or let installation generate them. Existing services use loopback ports 4313 and 4312. Use the OS trust store for the private HTTPS certificate.

```powershell
node clients/install.ts install
node clients/install.ts status
node clients/install.ts services
```

The installer writes a stable agent-team.mjs launcher, a non-secret adapter manifest and a private credentials file restricted by file mode or Windows ACL. Services use systemd user units or Windows logon tasks. Use the command and literal arguments printed by install for T3 and OpenBot ACP. Supply the distinct AHP and MCP tokens to local clients through private settings. Keep the release directory until all clients have migrated. Re-run install from the next release to update the manifest. Stop services first using `node clients/install.ts stop`. The rollback command restores the previous manifest while retaining current credentials. Restart with services. Uninstall after stopping, revoke the central credential and remove the adapters from the IDE configuration. The uninstall command removes credentials and launcher files but retains session aliases.

To verify versions, supply a trusted local JSON mapping of openbot, t3, antigravity and vscode to their installed executable paths. Use `node clients/install.ts diagnose CLIENTS.json JOB_ID` on a recent job. This reads --version and exercises temporary protocol peers. Record native app interactions separately following the deployment runbook. Do not pass repository-provided executable mappings.

## Editor profiles and cross-client handoff

After installation, clear TEAM_JOB_TOKEN from the editor environment. Run `node clients/install.ts profile NAME` with a name from the table. Merge just the named entry into the intended user configuration. Keep existing entries and back up the original. Use the argument array literally, including paths containing spaces. No HTTP service is needed for these profiles. The launcher and Node executable must be on the machine running the editor's tool host.

| NAME | Destination |
| --- | --- |
| t3 | [T3 Code](https://github.com/pingdotgg/t3code/blob/main/docs/user/providers-acp.md) Local ACP command. Set the executable and one argument per row. |
| openbot | Custom local ACP provider form |
| vscode | [VS Code](https://code.visualstudio.com/docs/agents/reference/mcp-configuration) user MCP configuration via **MCP: Open User Configuration** for hosts using `servers` |
| copilot | Optional VS Code Copilot harness using `mcpServers` in user mcp-config.json |
| cursor | [Cursor](https://cursor.com/docs/context/mcp) user MCP configuration using `mcpServers` |
| orca | [Orca](https://github.com/stablyai/orca) terminal running [OpenCode](https://opencode.ai/docs/mcp-servers). Merge into the underlying CLI's user opencode.json. Restart that CLI and inspect its MCP list. |
| terminal | Read-only jobs command for any trusted terminal, including Orca |
| generic | MCP client with `mcpServers` syntax |
| stdio | Raw command and arguments for any MCP stdio form |

The Orca profile selects OpenCode as one concrete CLI. It does not require an Orca API or use Orca's generated worktree as an implicit target. For other embedded CLIs use their stdio configuration format or run the terminal command. The stdio client can access project jobs, artifacts and mutations. Only enable it in trusted applications. For local-only use, disable remote editor inference and telemetry before opening project data. If the editor cannot meet this condition use its terminal with the installed CLI alone.

Run this read-only check in PowerShell using a recent job on the first page.

```powershell
$entry = node clients/install.ts profile terminal | ConvertFrom-Json
$launch = $entry.args[0]
& $entry.command $launch cli jobs
& $entry.command $launch cli show $jobId
& $entry.command $launch probe $jobId
```

Load `job_<jobId>` in T3. Call `get_job` with the original job_id in another editor. Compare session_id, target_id, workspace_id, worktree_id, catalog_digest and model_policy_id with CLI output before steering. Send one `send_job_message` with a fresh request_id. Close that editor and call `get_job_events` after the previous sequence from a second editor. Verify exactly one steering event, the same identity and no second submission. Use `get_job_artifacts` to compare evidence, then cancel the disposable job and verify its terminal state. Reopening a job never requires submit_job. Record the actual app and embedded CLI versions separately. The diagnose mapping also accepts cursor, orca and opencode.

The protocol suite starts four independent MCP SDK 1.32.2 stdio clients against the installed launcher using generated Cursor, VS Code, generic and Orca/OpenCode arguments. It exercises steering and reconnection to a single CLI-created job with a temporary API fixture. The read-only probe also verifies MCP stdio against the chosen service. Neither check launches native editors. Remove only the added entry and restart the tool host before uninstalling.

## Plain-language IDE mode
During installation set TEAM_CHAT_VIEW=th (or en) in the installer environment before running node clients/install.ts install. The installed ACP and AHP bridges show short progress summaries and a link to the same job. Without this setting the legacy machine-readable JSON contract remains available. Use a dedicated human-facing installation for plain language. MCP stays structured and relies on the host to render tool results. Configure each project with its own protected bridge home and a recognizable display name. The exact chat phrases shown in docs/NO_CODE_TH.md are read-only. Any other free text can start work or send instructions.
