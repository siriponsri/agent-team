# Release validation

Run from the extracted source root with Python 3.11+ and jsonschema. `python tools/verify_completion_checker.py` checks synthetic metadata cases. `python tools/check_completion_ledger.py COMPLETION_LEDGER.json --source-root . --evidence-root . --gate DEPLOYMENT_READY` must return zero before installation. A zero exit only validates declarations, mappings and hashes. Match actual evidence to the full requirements and authorize the exact outer archive by its separate SHA-256.
