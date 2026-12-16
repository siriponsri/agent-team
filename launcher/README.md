# Agent Team Launcher

For coding in T3 Code, install the separate canonical job bridge described in `clients/README.md` using its job credential. After installation, use **Copy coding profile** in the window or run `install.exe --cli coding-profile` to obtain its T3 Local ACP command and arguments; select **AI Operations** as the display name. Node must be available on PATH. The status key below cannot submit jobs. The launcher `acp` profile is for read-only status only.

Per-user Windows installer and local read-only bridge for AI Operations. It is built only with the built-in .NET Framework `csc.exe` and a PowerShell script, uses only Framework libraries, and never bundles Node, Python or external packages.

The launcher is intentionally narrow. It stores a trusted HTTPS portal origin or the dedicated SSH loopback endpoint and a personal portal API key, then exposes only two read-only routes:

- `team_status` and ACP `/status` read `GET /api/v1/me`
- `modelvoyage` and ACP `/status` read `GET /api/v1/voyage`

There is no coding agent, no model access, no job submission, no file editing and no tool forwarding.

## Layout

```text
launcher/
  build.ps1                  PowerShell build script
  .gitignore                 excludes out/
  src/
    Program.cs               GUI / CLI / acp / mcp dispatch
    Json.cs                  strict JSON parser and writer
    Store.cs                 origin policy, per-user store, DPAPI, ACL, launcher copy
    ApiClient.cs             bounded HTTPS GET client
    StatusText.cs            human-readable read-only summaries
    Stdio.cs                 bounded newline reader and JSON-RPC loop
    McpServer.cs             local MCP stdio server
    AcpAgent.cs              local ACP v1 stdio agent
    Profiles.cs              T3 Code and VS Code fragments
    VsCodeCli.cs             explicit VS Code CLI --add-mcp invocation
    Cli.cs                   --cli commands
    Gui.cs                   WinForms setup window
  tests/
    verify.mjs               synthetic end-to-end checks (node: built-ins only)
  out/                       build output, not tracked (gitignored)
```

## Build

```powershell
powershell -NoProfile -ExecutionPolicy Bypass -File launcher\build.ps1
powershell -NoProfile -ExecutionPolicy Bypass -File launcher\build.ps1 -Test
```

- `build.ps1` compiles `out\install.exe`.
- `build.ps1 -Test` also compiles `out\test\test-host.exe` with `/define:MODELVOYAGE_TEST`. That test-only binary permits `http://127.0.0.1:<port>` origins and a test-only fake VS Code CLI hook so synthetic checks never need a trusted certificate or touch real user configuration. Production `install.exe` is compiled without that define and accepts HTTPS origins only.
- `out/` is excluded by `launcher/.gitignore`.

## Install and CLI

Double-click `install.exe` for the GUI, or use the command-line mode:

```powershell
install.exe --cli                 # interactive setup (same as setup/install)
install.exe --cli status
install.exe --cli test            # calls both read-only routes; consumes daily quota
install.exe --cli profiles        # JSON values for T3 Code and VS Code
install.exe --cli vscode-add      # explicitly runs: code --add-mcp <json>
install.exe --cli remove
install.exe --help
install.exe --version
```

Setup prompts for the portal origin and the personal API key. Redirected input is supported for non-interactive use; on a real console the API key prompt is masked. The key is never accepted as a command-line argument and is never printed. Setup checks `GET /api/v1/me` before saving anything and prints only account fields.

Installed state lives under `%LOCALAPPDATA%\ModelVoyage` by default:

- `mv.exe` - the current executable copied as the stable per-user launcher
- `config.json` - schema, normalized origin, install time and launcher version
- `secret.dpapi` - the personal API key encrypted with Windows DPAPI, `CurrentUser` scope, with application entropy

`MODELVOYAGE_HOME` may point to an absolute directory for disposable testing or portable use. The data directory and the two data files are restricted to the current Windows user. Writes are atomic (temporary file plus replace). The API key exists in memory only while a request is in flight.

## Client setup

Shapes match `clients/profiles.ts`. The server name is `modelVoyage`. No client configuration is edited silently.

### T3 Code (manual provider form)

The GUI shows and copies each value separately. `--cli profiles` returns the same values under `t3`:

- Executable: `%LOCALAPPDATA%\ModelVoyage\mv.exe`
- Argument: `acp`

Use **Settings, Providers, Add provider, Show more, Local ACP command** and copy the executable and the single argument exactly. The launcher does not write T3 Code user files or a provider database.

### VS Code (MCP user configuration)

`vscode` fragment:

```json
{"servers":{"modelVoyage":{"type":"stdio","command":"C:\\Users\\<user>\\AppData\\Local\\ModelVoyage\\mv.exe","args":["mcp","--stdio"]}}}
```

`vscode-add` and the GUI button only run when explicitly selected. If `code` is found, the launcher runs `code --add-mcp` with `vscodeAddMcp`:

```json
{"name":"modelVoyage","type":"stdio","command":"...\\mv.exe","args":["mcp","--stdio"]}
```

If `code` is not found, nothing is changed and the JSON fragment is printed for manual use with **MCP: Open User Configuration**.


## Local adapters

### MCP stdio: `mv.exe mcp --stdio`

Newline-delimited JSON-RPC 2.0. Supported requests:

- `initialize` (echoes a valid requested protocol date, else `2025-06-18`; advertises only the `tools` capability)
- `ping`
- `tools/list`: `team_status` and `modelvoyage`, both with an empty closed-object schema
- `tools/call`: only those two names, only empty arguments. Success returns the portal JSON text; failures return `isError: true` with a safe message.
- Notifications such as `notifications/initialized` produce no response. Unknown methods are `-32601`; unknown tools and non-empty arguments are `-32602`.

### ACP v1 stdio: `mv.exe acp`

- `initialize`: protocol version `1`, agent name `modelvoyage`, `loadSession: false`, `sessionCapabilities.list: {}`
- `session/new`: requires an absolute `cwd`; returns an in-memory session ID
- `session/list`: lists current in-memory sessions, optionally filtered by exact `cwd`
- `session/prompt`: emits `session/update` notifications with `agent_message_chunk` text and returns `stopReason: "end_turn"`
  - `/status`, `status`, `team status`, `team_status`, `modelvoyage`, `/modelvoyage`, `modelvoyage status`, `model voyage`, `สถานะ`, `ตรวจสอบสถานะ` fetch the two read-only routes and format a bounded plain-text summary
  - Any other text, or non-text content, receives a fixed read-only refusal and makes no network request
- `session/cancel` is ignored (no long-running work is started)
- Other methods return `-32601`; unknown sessions return `-32602`

Sessions are intentionally in-memory per adapter process. There is no persisted chat history and no attempt to resume ACP sessions after restart.

## Security behavior

- **Origin validation**: absolute URL, no userinfo, path, query or fragment, length cap, normalized to lower-case `scheme://host[:port]`. Use HTTPS. The dedicated private SSH forward at `http://127.0.0.1:18446` is the sole production exception. Verify your SSH forward before entering a personal key. Only the synthetic test host accepts other loopback HTTP ports.
- **TLS**: `ServicePointManager.SecurityProtocol = Tls12`, OS certificate chain and hostname validation kept on; no certificate callback override. `AllowAutoRedirect = false`; HTTP 3xx is rejected and `Location` is never followed.
- **No ambient proxy**: `HttpWebRequest.Proxy = null` so credentials are not sent through a system proxy. Direct network access to the portal origin is required.
- **Read-only fixed routes**: the path is chosen by the tool name, never by input. Only `GET` with `Authorization: Bearer <key>` is sent.
- **Caps and fail-closed parsing**: 10 s timeout, `/api/v1/me` capped at 64 KiB, `/api/v1/voyage` capped at 512 KiB (checked from `Content-Length` and while streaming), strict `application/json` media type, `identity`/absent content encoding, strict UTF-8, strict JSON object root, duplicate-key rejection, nesting limit 64. Stdio lines are capped at 1 MiB and invalid/oversized lines fail closed.
- **Secrets**: DPAPI `CurrentUser` with application entropy; user-only directory and file ACLs; atomic writes; launcher output, summaries and error messages never contain the key or request headers. Request bodies are not logged.
- **No silent edits**: the launcher writes only `%LOCALAPPDATA%\ModelVoyage` (or `MODELVOYAGE_HOME`). VS Code is changed only by the explicit `vscode-add` command or GUI button via the official CLI.

## Verification

Synthetic checks use a local in-process portal on `127.0.0.1` with a disposable `MODELVOYAGE_HOME`, a synthetic key, synthetic account and synthetic fleet payload. No real portal, user data, secret, model or user client configuration is touched.

```powershell
powershell -NoProfile -ExecutionPolicy Bypass -File launcher\build.ps1 -Test
node launcher\tests\verify.mjs
```

Covered checks:

- production binary rejects an HTTP setup origin before any network call or file write
- setup copies `mv.exe`, stores normalized origin and DPAPI blob, directory ACL contains only the current user, and no plaintext key appears in config, DPAPI blob, launcher, stdout or stderr
- `status`, `test`, `profiles`, explicit fake `vscode-add` argument passing, unavailable VS Code CLI message and manual fragment, `remove`
- MCP initialize/initialized/tools list/tools call for both routes, exact route and GET/Bearer verification, argument/tool/method rejection, errors for redirect, Content-Length oversize, chunked oversize, bad JSON, wrong content type, encoding, HTTP 401/403/429/500, clean EOF and unconfigured state
- ACP initialize, session/new, session/list, `/status` summary with both routes, refusal for coding/model prompts with zero network calls, non-text refusal, unknown session and unsupported method
- production adapter rejects a tampered loopback HTTP config without contacting it, and fails closed when an `https://` config points at a non-TLS endpoint

### Known gaps and not-run items

- No live portal, real API key, real T3 Code/VS Code installation or native client UI was exercised in this task. Those remain integration/acceptance work for the deployer.
- Production HTTPS success against a publicly trusted certificate was not run in the disposable environment; only the identical client code via the loopback test build and production rejection/TLS failure paths were exercised.
- A previous WinForms window opened successfully (906x653 outer size at 96 DPI), but no pixel screenshot was captured. Visual inspection of the current window at 100%, 125% and 150% scaling remains a manual QA step.
- T3 Code has no automatic provider registration here; the task calls for manual provider form values, which are shown and copyable.
