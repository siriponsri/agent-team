# Agent Team

Agent Team connects a private control service to independent workspace runners. The client bridges use ACP, AHP and MCP. AI Operations is part of the web client.

## สถานะการใช้งาน

ชุดนี้เป็นซอร์สสำหรับพัฒนาและตรวจสอบ ผู้ดูแลต้องติดตั้งบริการภายใน จับคู่เครื่องทำงาน และตรวจรับโมเดลจริงก่อนเปิดให้ทีมส่งงาน รายชื่อโมเดลในโครงการเป็นรายการสำหรับตรวจสอบ ยังไม่ได้เปิดใช้งาน

## Build

Use Node.js 24.24 and pnpm 11.25.0. Run these commands from the checkout.

~~~sh
pnpm install --frozen-lockfile --ignore-scripts
pnpm typecheck
pnpm exec vite build web
~~~

Read [Runner setup](runner/README.md) and [Client setup](clients/README.md). Use a disposable Git repository for initial testing. Use a separate private runner home and restrict each credential to its intended role. Keep model files and caches on the authorized inference host.

## Deployment boundaries

This source export omits private host records, operator decisions, release ledgers, telemetry, credentials, archived reports and weights. The public catalog contains only disabled model identifiers. Release and host qualification commands require separately supplied private inputs. Archived release signatures do not apply to this checkout.

Start with [the policy template](gpu/dr-policy.example.json). Both managed and adopted paths require a protected /etc/agent-team/dr-policy.json. Keep maintenanceHold true until the authorized operator verifies the live feed, recovery and resource policy. Never grant resources from a dashboard or an idle sample.

For adoption, provision a root-owned fleet configuration, a dedicated read-only loopback credential, and measured limits outside this repository. Run the telemetry exporter in site/metrics.py and the consumer with the following arguments only after site review.

~~~sh
node gpu/adopt-qa.ts /etc/agent-team/fleet.json /etc/agent-team/dr-policy.json
~~~

The ingress record must match the service, unit and process instance from the exporter. Verify that only the broker can submit requests and that the server has a single generation slot before attesting exclusivity. A policy change requires a new qualification receipt. An unresolved dispatch requires reconciliation before retry. No fallback provider is enabled by this procedure.

### Verified idle for adopted services

Leave probe.allowVerifiedIdle disabled unless the authenticated observer explicitly supports the idle contract. A complete scoped five-minute window must prove the worker absent and the ledger clear, including unresolved work. Require verifiedIdle, healthy and complete set to true, no drain, zero requests, successes, errors and OOMs, empty queues and null latency and error rate. No traffic alone cannot qualify. Keep the DR device free of compute processes with at least 11264 MiB available. Never map the adopted model to that device. Normal latency gates remain in effect outside verified idle. Recheck before dispatch and reconcile ambiguous requests. Dashboard availability is not authorization.
