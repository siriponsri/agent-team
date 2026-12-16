# Pi session host

The controller owns one Pi SDK session per task role, keyed by the canonical task session ID and role. The AHP and other clients attach to the job ledger. They never start another coding loop. `runPi` restores the SDK transcript from a private directory under `TEAM_HOME/pi`, rejects ambiguous transcripts and model changes, records the SDK session ID, and forwards lifecycle, message, tool and usage metadata to the controller. `inspectPi` reads the persisted identity and entry count. The SDK owns the transcript. The controller owns job transitions, permissions, operation identity, evidence and reconciliation.

## Verified APIs

- [Official v1.10.0 SDK example](https://github.com/earendil-works/pi/blob/v1.10.0/packages/coding-agent/examples/sdk/12-full-control.ts), GitHub blob c80f80915f1153c89490b4a8c964d2c1fc5b625a. Context7 library `/earendil-works/pi` and the pinned npm distribution supplied the public API examples and declarations.
- `@earendil-works/pi-coding-agent` 1.10.0, MIT, upstream engine floor Node 22.19.0. Uses public createAgentSession, ModelRuntime.registerProvider, SessionManager.create/open, SettingsManager.inMemory and DefaultResourceLoader with exactly one trusted inline extension. Upstream [provider options](https://github.com/earendil-works/pi/blob/v1.10.0/packages/coding-agent/docs/custom-provider.md). TypeBox 1.4.9 supplies extension tool schemas.
- The extension in extension.ts registers role-specific tools and enforces an additional grant and call budget. Tool wire names map dots to underscores for OpenAI tool names. Built-in tools, extension discovery, prompts, skills and host context files are disabled. The active tool set must exactly match the session grant. No model-provided shell shortcut or slash command enters an interactive console. Operator code can add trusted inline factories only through a reviewed release. Catalog imports never evaluate host JavaScript.
- Model input is text by default. A vision-enabled runtime can receive a bounded PNG from browser.inspect through the runner. Real projector and tokenizer qualification remain separate. Zero SDK cost coefficients are placeholders for local inference bookkeeping and must never be used as observed cost.

## Routing

The host opens a temporary loopback bridge with a random per-turn credential. It checks model identity and forwards only chat-completion requests. Redirects are rejected. Local endpoints use literal loopback with path /v1 or the explicitly configured private Docker service `PI_LOCAL_URL=http://inference:8080/v1`. Set `PI_LOCAL_KEY` only if the local service requires a bearer credential. The Docker route requires per-generation admission. A busy sample can be retried twice, with 1.6 seconds between checks. A drain or other rejection prevents forwarding. Versioned per-task budgets are saved before dispatch. Each generation reserves one configured context window against the total token allowance, independently of provider usage reporting. Runner operations remain independently accountable if the SDK aborts.

The low-level external adapter requires an explicit external flag, exact HTTPS `PI_EXTERNAL_URL` ending in /v1 and `PI_EXTERNAL_KEY`. The public local-only job path never sets the flag. It cannot fall back to an external model. Preserve network-level egress restrictions and keep host credentials outside TEAM_HOME. Disable unneeded proxy environment variables in the service. Documentation connectors have their own external data policies.

## Reproduce

Run `node --test pi/*.test.ts` after installing the locked dependencies. The tests invoke the actual SDK with a loopback OpenAI-compatible SSE fixture, exercise tool dispatch and role isolation, re-open disk transcripts, block changed model IDs, redirect attempts and QA drain, and abort an outstanding stream. The tests do not qualify a model. The reusable `serve(expected)` in loopback.ts is an explicit **SYNTHETIC_DEMO** test peer for disposable workspaces. It requests AGENTS.md and a create-only pi-demo.txt patch. Never configure it as a real inference profile.

With the explicit second argument `serve(expected,true)`, the peer writes ui.mjs and api.mjs in separate executor sessions. It deliberately returns 41 for the first backend result. On a subsequent repair turn, it re-reads the backend digest and requests a change to 42 without recreating the UI file. A pre-existing independent test must check the assembled code. Scripted behavior is for exercising orchestration and verification.

## Durable continuation

Set PI_BUDGET_JSON before the first task invocation. An example showing the defaults follows.

```json
{"version":1,"segmentTools":40,"segmentTurns":24,"totalTools":256,"totalTurns":192,"totalTokenReserve":8000000,"deadlineMs":86400000,"repeatLimit":5}
```

The task directory binds session ID and role. The initial policy and deadline survive reopen. Each generation and each tool call is charged before invoking an effect. Segment transitions project the existing Pi transcript onto a smaller request while retaining system instructions, current goal, the most recent assistant/tool pair and digest references to omitted history and evidence. Full original transcripts stay on disk. A byte-based estimate (three bytes per configured input token) triggers projection. This is not a tokenizer guarantee. A pinned context that still does not fit stops with evidence. Nonprogress and deadline exhaustion require an explicit decision. Recovery of actual operation effects remains under the controller ledger and independent runner journal.

For tool values above 8192 bytes the extension returns valid JSON with UTF-8 chunks, full SHA-256, byte count, session-local page ID, next cursor and EOF. Use evidence_page until EOF, concatenate the content, verify its hash, parse the result and follow its source cursor. Runner artifact_read has a separate grant and encoding. A model cannot address another role's private pages. Keep the entire task directory and its private pages while retaining the job. The adapter refuses in-place model changes. A deliberate migration requires a new session ID and retained predecessor identity.

## Crash recovery and model segments

The coordinator freezes the per-task budget at job creation and derives aggregate turn, tool and reserved-token ceilings from the finite task graph. The graph caps repair rounds. PI_MAX_RESTARTS defaults to four and bounds automatic interruptions. The coordinator reuses the same attempt scope after a crash, checking all receipts for terminal outcomes first. A deliberate retry increments the attempt. Do not use a new attempt to resolve an uncertain outcome.

Every effect writes an intent before dispatch, with the tool, a digest of normalized arguments, an immutable arguments page and a monotonic ordinal. Reconciliation uses the same coordinator slot and runner operation ID. An existing receipt returns its original result. Completed effects are referenced in the next prompt as data, never authority. The persisted final response prevents a crash after SDK completion from starting another turn. A blocked or absent effect receipt cannot justify a new operation. Cancellation seals the scoped budget. Interrupted writes to private checkpoint files use a temporary file, flush and rename. This covers process failure. Power-loss durability still depends on storage and filesystem guarantees.

Only the trusted host may call runPi with a transition from an independently approved routing decision. Supply a new session_id, scope and transition containing fromSession, fromModel and decision_sha256. This fences the old budget, carries forward expenditure and deadline, preserves the predecessor files and binds a separate transcript. A decision digest records lineage. The caller must verify authorization and applicable model policy before invoking the adapter. No automatic external fallback is provided.

Run `node --test pi/*.test.ts ops/continuation.test.ts`. The combined test uses actual Pi, a disposable Git workspace, runner SQLite receipts, a scripted SSE peer and three forced process exits. It verifies replay of a dropped patch receipt, reopening an already completed response, and continued bounded generation. The peer simulates model output and the test transport uses loopback HTTP. It does not measure accelerator latency or model quality.
