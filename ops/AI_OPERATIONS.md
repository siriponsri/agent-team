# AI Operations

Agent Team remains the coding service. The existing voyage routes and service identifiers remain stable for installed clients. Monitoring never authorizes inference.

## Private dashboard

The read-only loopback origin serves the compiled live view and GET /api/v1/voyage. Without servers.json the single-feed behavior remains unchanged. To enable a registry, install an operator-owned servers.json next to voyage_origin.py. The reader must have read-only access to the registry.

```json
[
  {"id":"qml","name":"QML","environment":"Shared","enabled":true},
  {"id":"training","name":"Training","environment":"Production","enabled":false}
]
```

Only enable a source after approval, authenticated delivery and review of its publisher. The reserved qml ID reads feed/voyage.json. Other entries read feed/<id>.snapshot.json. IDs are lowercase ASCII names, without paths. Each file must contain exactly one matching server with a current sample and at most 30 history entries. Use atomic replacement. Each publisher must be trusted to supply sanitized telemetry only. Never put credentials, prompts, raw event logs or clinical data in these files. Use operator-controlled delivery, never an arbitrary URL from the browser.

Missing, invalid, stale and disabled sources appear separately with no sample. If no current source remains, or if the combined payload exceeds 256 KiB, the origin responds 503. Age limit is 20 seconds, including file modification time. Do not refresh old data by touching a file.

## Control plane

The separate authenticated server registration API supports an optional environment on create and edit. Send null on edit to clear. Existing pairings are preserved. Only the control plane accepts scoped heartbeats. The private projection never accepts a write or returns a pairing credential.
