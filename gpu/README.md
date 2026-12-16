[GPU resource policy, operation and evidence](../docs/GPU_QUALIFICATION.md)

### Disposable application evidence

Run as a non-root user from the repository root after frozen installation and web build, with Git and Chromium installed.

```sh
out="$(mktemp -d)"
CHROMIUM_PATH=/usr/bin/chromium node gpu/journey.ts "$out" > "$out/index.json"
```

This tests application behavior with synthetic inference. The standalone index cannot authorize runtime activation. The site trial releases trial GPU residency before application verification. Its systemd worker uses the release-specific Playwright Chromium executable passed via CHROMIUM_PATH by teamctl, Git, Node 24 and the staged frozen dependency tree including the embedded PostgreSQL binary. It uses an ephemeral dynamic user, private networking, 4 GiB memory limit and two CPUs. Verify their availability and QA headroom before running. The worker builds the web bundle in its private copy. The staged mirror under /var/lib stays below a private parent. A read-only bind makes the copy accessible to the worker. Allow temporary space for the dependency tree under /var/lib and /run and verify the transient runtime directory permits execution of embedded PostgreSQL. Leave mount policy unchanged on shared systems. The coding probe runs software fixtures independently of the advanced research lab. The research-code case in the six coding tasks exercises a shared code refactor only. Inspect attempt-*.json in the protected evidence directory on failure. A STARTED record without a completion remains unresolved. Investigate before another attempt. No model weights or site credentials are inputs to the application worker.

Site approval and activation require the application receipt tree as well as direct model/task and resource measurements. The profile fingerprint includes site binding, image and template. Receipt digests and a local attempt journal detect accidental substitution. Administrative control of the evidence store and source remains the trust boundary. The QML systemd environment, live GPU and model outcomes require separate target execution.
