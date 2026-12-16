# Project manifest schemas

JSON Schema Draft 2020-12 contracts for the proposed extension. Schema version 1 is a wire/data format version, not a reduced product edition. These are not Pi/ACP/AHP/MCP native configuration files and are not an implemented server.

Examples are SYNTHETIC_DEMO, unexecuted, disabled/staged/draft. Hash-shaped example references intentionally point to the single labelled fixture artifact; they are not real model/release/dataset digests. A production manifest must resolve every semantic reference and recompute each actual digest.

Schema validation is necessary, not sufficient. The implementation must additionally validate authorization, allowed paths, budgets, digest identity, model allowlist membership, graph reachability/cycles/effect bounds, timestamp freshness, source trust and transactional state transitions. `common.schema.json` documents shared field shapes. `INVALID_CASES.json` provides negative contract examples.
