# ModelVoyage read-only build

This optional export reuses the existing resource chart, server details, model inventory and theme. It is a separate build of the same dashboard. It has no control-plane session, job listing, discovery, deployment or scheduling privileges. Never proxy the owner console to provide this view.

Run from this directory with Python 3.11+, Node 24, the repository dependencies and Playwright Chromium installed. Use a fresh directory for each build. The generator checks the source digest because it extracts reviewed sections of Voyage.tsx. Recheck section boundaries and permissions when refreshing the pin.

```sh
python build.py
node verify.mjs
```

Both commands honor MV_OUTPUT. Only the static output is suitable for a separately authorized deployment. Keep test screenshots, sources, credentials and private observability records outside the output. Local tests intercept all browser requests and use synthetic data. The demo is opt-in and marked throughout. The default document contains no readings.

## Data boundary

GET /status.json must return application/json. The bundle starts with an empty servers array. A separate approved publisher is needed for real readings. Never send raw inventory to the browser. Browser filtering cannot protect a downloaded file. Use stable server and device order for successive readings. Only export reviewed numerical fields with anonymous positions. Do not include hostnames, GPU UUIDs, paths, prompts, credentials, case records or raw logs. No live publisher or tunnel is installed here.

Each server has an ISO UTC timestamp at, optional cpu percentage, ram and ramTotal in MiB, gpus (util percentage and vram and vramTotal in MiB), and models (status loaded, available, offline or error, optional queue, requests, errors and tokensPerSec). Unknown numbers are omitted. Missing, invalid, future or stale snapshots are unavailable. New readings are checked every ten seconds. A loaded model does not imply active requests.

## Release

Keep the site private. Check access controls on the main address, all previews and any custom domains before sharing. Treat deployment, access control, authorized publisher and live inference as separate acceptance checks. This directory does not establish any of them.
