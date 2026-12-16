# ModelVoyage private telemetry origin

This build serves the existing Voyage component in read-only mode. The companion static fixture export remains under tools/voyage-reader. The live origin has no job, receipt, enrollment, owner or inference routes. It must never be used as a GPU admission signal.

## Build and stage

From a dependency-installed repository run `node node_modules/vite/bin/vite.js build web --config web/vite.projection.ts`. Copy only web/live-dist/live.html and web/live-dist/assets into a private www directory. Stage ops/voyage.py, ops/voyage_projection.py and ops/voyage_origin.py alongside www. Create a private feed directory and inventory.json beside www. Use a dedicated unprivileged Linux account. It needs read access to hardware counters, the data mount and the monitored process start times, plus write access to feed. No Docker socket, database credentials, signing keys or model access is needed.

The inventory has a boot field from the current kernel boot ID and pins keyed by decimal PID. Each pin has name and start, the string value of field 22 of that process's Linux stat. Validate identity against the approved service inventory first. Recheck pins after every restart. Unmatched processes share the Unattributed label. Process residence does not establish service health or current requests.

Run both Python programs with the staging directory as their working directory using a service supervisor. The sampler reads counters every five seconds plus collection time. The origin listens only on loopback port 18444. The UI polls every ten seconds. The API rejects future timestamps on the snapshot file and files older than twenty seconds. A stale UI clears the live sample. Missing metrics stay absent.

## Before sharing

Use an authenticated private tunnel to this origin only. Require a team allowlist on the entire hostname before routing traffic. Disable caching for all paths. Never forward the controller, database or model listeners. Verify an unauthenticated browser cannot read either the page or the API. Verify an authorized member sees advancing timestamps. Confirm access survives logout and reboot before announcing availability. Withdraw only the dashboard route if checks fail.

Run `python ops/test_voyage_projection.py` locally for process attribution, stale snapshots and route isolation.

Run `python ops/verify_voyage_origin.py` on the origin host or through a trusted local SSH tunnel to the origin. It reads loopback only, checks the page and referenced assets, requires private no-store responses, verifies fresh advancing server samples, and checks that jobs and inventory routes are unavailable. It does not test external access policies, resource admission or inference. Run `python ops/test_verify_voyage_origin.py` for isolated fixture tests.
