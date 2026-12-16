# Release records and their limits

These contracts govern the Work-to-T3 boundary. They accompany the product manifest schemas in `schemas/`; they do not replace the application API, policy engine or actual test harness.

## Files

| Contract | Purpose |
|---|---|
| `OWNER_AUTHORIZATION.json` | Records the current actor-specific owner grant; is not a credential or signed authorization token |
| `COMPLETION_LEDGER.schema.json` | Shape of release gates, all 115 requirement mappings, all 38 audit dispositions, current evidence and finite target probes |
| `SITE_CONFIG.schema.json` | Declarative target values; unknown/null values must be resolved by operational preflight |
| `MODEL_ACQUISITION_PLAN.schema.json` | Selected immutable artifact metadata; contains no model bytes |

The supplied operational templates are intentionally incomplete. A well-formed JSON object or schema validation does not authorize apply, qualify a model or complete a release.

## Completion ledger workflow

Work copies `templates/COMPLETION_LEDGER.json` into its source delivery, fills real implementation paths and exact current proof, then runs `tools/check_completion_ledger.py` against the release source/evidence directories. Run the relevant software gates before `DEPLOYMENT_READY`. T3 appends target evidence from the same source identity and checks `QML_OPERATIONAL_ACCEPTED` after actual target operations. Corrected source requires a new identity and affected proof; do not keep stale PASS attached to new code.

The checker verifies schema, coverage, hashes, declared ownership, referenced files, closed audit dispositions, required stage proof and target driver bindings. It cannot determine whether a test is adequate or a log was fabricated. Human/independent code and evidence review remains necessary. A single reused synthetic evidence file can exercise the checker, but cannot certify 115 real behaviors.

`--allow-synthetic` exists only for the supplied validator self-checks. It reports `SYNTHETIC_METADATA_PASS`, never a release result. The unexecuted template must fail every release gate.

## Source identity

Create a source manifest with a `files` array of exact `{path, sha256, bytes}` entries, sorted by POSIX relative `path`. Paths are unique and refer to actual source, locks, tests, migrations, operational assets and configuration templates delivered in the release. Include every file required to rebuild and operate the product. Exclude the source manifest itself, generated evidence, generated package archives, mutable runtime data, credentials and weights. Record exclusions and review completeness independently.

`source.tree_sha256` is SHA-256 of UTF-8 JSON serialization of that sorted array with sorted object keys, compact separators and non-ASCII characters emitted directly. It is not the ZIP digest. The ZIP receives a separate final transport checksum after evidence is included. This avoids self-referential hashes. A Git commit may also be recorded; a commit ID alone does not prove the delivered working tree was clean.

Every evidence record binds this source identity and its own file bytes. Actual target evidence carries a site identity and cannot be labelled a fixture. Target profiles/models/runtime/configuration also need their own receipt identities in the application proof bundle; the metadata checker is not a replacement for those richer receipts.

## Target scope

The ownership matrix supplies the required target categories. Work binds each applicable category to delivered driver files, expected inputs, expected artifacts and an explicit pass rule before handoff. Only conditional categories containing `_IF_` or beginning `OPTIONAL_` may be disabled, with configuration/review proof and a reason. A required client or runner cannot be removed by marking its scope optional.

Paid training/external providers remain inactive without their separate authority. Training interfaces, exports, validators and adapters still need complete Work-owned software and fixture proof. Optional real training is target evidence only when enabled and authorized.

The build-engine exception is narrow: Work ships complete recipes/context/locks and runnable tests; a missing build engine is captured by an environment record. T3 runs the delivered test on QML. Missing CPU/persistence/browser/control software proof is not this exception.

## Useful commands

```bash
python tools/check_completion_ledger.py templates/COMPLETION_LEDGER.json --source-root . --evidence-root . --gate DEPLOYMENT_READY
# Expected: FAIL because this is an unexecuted preparation package.

python tools/verify_completion_checker.py
# Tests only the metadata checker, using labelled synthetic data.
```

Work must not reinterpret these metadata checks as product tests. Implementation closure requires current source plus meaningful executed behavior tests and evidence review.
