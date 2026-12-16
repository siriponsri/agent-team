#!/usr/bin/env python3
"""Check release declarations and referenced bytes, never execute product tests.

A passing metadata check is necessary bookkeeping, not independent proof of code,
test adequacy, log truth, model quality, safety or target operation.
"""
from pathlib import Path
import argparse
import hashlib
import json
import sys

GATES = {
    'IMPLEMENTATION_COMPLETE': ['WG0', 'WG1'],
    'SOFTWARE_ACCEPTED': ['WG0', 'WG1', 'WG2'],
    'DEPLOYMENT_READY': ['WG0', 'WG1', 'WG2', 'WG3', 'WG4'],
    'QML_OPERATIONAL_ACCEPTED': ['WG0', 'WG1', 'WG2', 'WG3', 'WG4', 'TG1', 'TG2', 'TG3'],
}


def sha(path):
    h = hashlib.sha256()
    with path.open('rb') as f:
        for block in iter(lambda: f.read(1024 * 1024), b''):
            h.update(block)
    return h.hexdigest()


def canonical(value):
    return json.dumps(value, ensure_ascii=False, sort_keys=True, separators=(',', ':')).encode('utf-8')


def inside(root, relative):
    if not isinstance(relative, str) or not relative or '\\' in relative:
        raise ValueError('Require a nonempty POSIX relative path')
    p = Path(relative)
    if p.is_absolute() or '..' in p.parts:
        raise ValueError('Absolute/traversing path is not allowed')
    result = (root / p).resolve()
    if not result.is_relative_to(root.resolve()):
        raise ValueError('Path escapes root, including through a symlink')
    if not result.is_file():
        raise ValueError('Referenced file does not exist')
    return result


def validate(data, source_root, evidence_root, kit_root, gate, allow_synthetic=False):
    from jsonschema import Draft202012Validator, FormatChecker
    errors = []
    schema = json.loads((kit_root / 'contracts/COMPLETION_LEDGER.schema.json').read_text())
    for e in Draft202012Validator(schema, format_checker=FormatChecker()).iter_errors(data):
        message = ('array item count violates ' + e.validator + '=' + str(e.validator_value)) if e.validator in {'minItems', 'maxItems'} else e.message[:600]
        errors.append('SCHEMA ' + '/'.join(map(str, e.absolute_path)) + ': ' + message)
    if errors:
        return errors

    def check(ok, message):
        if not ok:
            errors.append(message)

    check(data['record_kind'] == 'RELEASE_EVIDENCE' or
          (allow_synthetic and data['record_kind'] == 'SYNTHETIC_DEMO'),
          'An unexecuted template or unapproved synthetic record is not release evidence')
    check(bool(data['release_id']), 'Release identity missing')
    check(data['claimed_state'] == gate, 'Claimed state must equal the requested gate; a lower check cannot certify a higher claim')
    for key in ['open_work_items', 'pending_t3_development', 'unresolved_material_questions', 'new_paper_requests']:
        check(not data[key], key + ' must be empty at a completion gate')

    registry = json.loads((kit_root / 'acceptance/REQUIREMENTS.json').read_text())['requirements']
    expected_ids = {r['id'] for r in registry}
    rows = {r['id']: r for r in data['requirements']}
    check(len(rows) == len(data['requirements']) == 115 and set(rows) == expected_ids,
          'Requirement coverage must equal all 115 unique canonical IDs')
    ownership = {r['id']: r for r in json.loads((kit_root / 'acceptance/ACCEPTANCE_OWNERSHIP_MATRIX.json').read_text())['rows']}
    check(set(ownership) == expected_ids, 'Ownership matrix coverage differs from canonical requirements')

    source_entries = []
    try:
        manifest = json.loads(inside(source_root, data['source']['manifest_path']).read_text())
        source_entries = manifest['files']
        if not isinstance(source_entries, list) or not source_entries:
            raise ValueError('Source manifest files must be a nonempty list')
        if not all(isinstance(f, dict) and isinstance(f.get('path'), str) and
                   isinstance(f.get('sha256'), str) and isinstance(f.get('bytes'), int)
                   and not isinstance(f.get('bytes'), bool) and f['bytes'] >= 0 for f in source_entries):
            raise ValueError('Source entries require path/hash strings and nonnegative integer bytes')
        paths = [f['path'] for f in source_entries]
        check(len(paths) == len(set(paths)) and paths == sorted(paths), 'Source manifest paths must be unique and sorted')
        for f in source_entries:
            check(set(f) == {'path', 'sha256', 'bytes'}, 'Source entry has unexpected/missing fields')
            p = inside(source_root, f['path'])
            check(p.stat().st_size == f['bytes'] and sha(p) == f['sha256'], 'Source file mismatch: ' + f['path'])
        check(hashlib.sha256(canonical(source_entries)).hexdigest() == data['source']['tree_sha256'],
              'Source tree identity differs from canonical source manifest entries')
    except (OSError, ValueError, KeyError, TypeError, RuntimeError) as e:
        errors.append('Source manifest invalid: ' + str(e))
    source_paths = {f['path'] for f in source_entries if isinstance(f, dict) and isinstance(f.get('path'), str)} if isinstance(source_entries, list) else set()

    evidence = {e['id']: e for e in data['evidence']}
    check(len(evidence) == len(data['evidence']), 'Duplicate evidence IDs')
    for e in data['evidence']:
        try:
            check(sha(inside(evidence_root, e['path'])) == e['sha256'], 'Evidence bytes mismatch: ' + e['id'])
        except (OSError, ValueError, RuntimeError) as ex:
            errors.append('Evidence path invalid: ' + e['id'] + ': ' + str(ex))
        check(e['source_tree_sha256'] == data['source']['tree_sha256'], 'Stale source evidence: ' + e['id'])
        if e['kind'] == 'TARGET':
            check(not e['fixture'] and bool(e['site_id']), 'Target evidence needs a real site and must not be fixture: ' + e['id'])

    def proof(refs, label, allowed_kinds=None):
        check(bool(refs), label + ': evidence references missing')
        for ref in refs:
            e = evidence.get(ref)
            check(e is not None, label + ': missing evidence ' + ref)
            if e:
                check(e['result'] == 'PASS', label + ': evidence is not PASS: ' + ref)
                if allowed_kinds:
                    check(e['kind'] in allowed_kinds, label + ': wrong evidence kind: ' + ref)

    def references(value, location='ledger'):
        if isinstance(value, dict):
            for key, val in value.items():
                if key == 'evidence_ids' or key.endswith('_evidence_ids'):
                    for ref in val:
                        check(ref in evidence, location + ': undefined evidence reference ' + ref)
                else:
                    references(val, location + '/' + key)
        elif isinstance(value, list):
            for i, val in enumerate(value):
                references(val, location + '/' + str(i))
    references(data)
    for g, state in data['gates'].items():
        if g in GATES[gate]:
            check(state['status'] == 'PASS', 'Required gate not passed: ' + g)
        if state['status'] == 'PASS':
            proof(state['evidence_ids'], g, {'TARGET'} if g.startswith('TG') else {'SOFTWARE', 'PACKAGING', 'REVIEW', 'CONFIG', 'ENVIRONMENT'})

    audit_ids = set()
    for name in ['SOURCE_COMPLETENESS_FINDINGS.json', 'DEPLOYMENT_FINDINGS.json', 'CONTRACT_AUDIT_FINDINGS.json']:
        audit_ids |= {x['id'] for x in json.loads((kit_root / 'docs/audit' / name).read_text())['findings']}
    findings = {a['id']: a for a in data['audit_findings']}
    check(len(findings) == len(data['audit_findings']) and set(findings) == audit_ids,
          'Audit disposition coverage must include each of the 38 source/deployment/contract findings')
    for a in data['audit_findings']:
        check(a['status'] in {'CLOSED_VERIFIED', 'NOT_APPLICABLE_WITH_EVIDENCE'}, 'Unclosed audit finding: ' + a['id'])
        check(bool(a['reason']), 'Audit closure reason missing: ' + a['id'])
        proof(a['evidence_ids'], a['id'], {'SOFTWARE', 'REVIEW', 'CONFIG', 'PACKAGING'})
        for p in a['closure_paths']:
            check(p in source_paths, a['id'] + ': closure path absent from current source manifest: ' + p)
        if a['status'] == 'CLOSED_VERIFIED':
            check(bool(a['closure_paths']), a['id'] + ': closure implementation/document paths missing')

    probes = {p['id']: p for p in data['target_probes']}
    check(len(probes) == len(data['target_probes']), 'Duplicate target probe IDs')
    def active_for(p, rid):
        return any(s['category'] == p['category'] and s['applicable'] is True
                   for s in rows.get(rid, {}).get('target_scopes', []))
    for p in data['target_probes']:
        check(bool(p['requirement_ids']) and set(p['requirement_ids']) <= expected_ids,
              'Probe requirement binding invalid: ' + p['id'])
        check(p['driver_path'] in source_paths, 'Target driver is not delivered source: ' + p['id'])
        check(bool(p['expected_artifacts']), 'Probe artifact contract missing: ' + p['id'])
        for rid in p['requirement_ids']:
            check(p['id'] in rows.get(rid, {}).get('target_probe_ids', []), 'Probe lacks reciprocal requirement binding: ' + p['id'])
            check(p['category'] in ownership.get(rid, {}).get('target_scope_categories', []), 'Probe category not assigned to requirement: ' + p['id'])
        if p['deferral_reason'] == 'BUILD_ENGINE_UNAVAILABLE':
            proof(p['deferral_evidence_ids'], p['id'] + ' engine-unavailable attestation', {'ENVIRONMENT'})
        if p['status'] == 'PASS':
            proof(p['evidence_ids'], p['id'], {'TARGET'})
        if gate == 'QML_OPERATIONAL_ACCEPTED' and any(active_for(p, rid) for rid in p['requirement_ids']):
            check(p['status'] == 'PASS', 'Target probe not passed: ' + p['id'])

    require_software = gate != 'IMPLEMENTATION_COMPLETE'
    require_target_plan = gate in {'DEPLOYMENT_READY', 'QML_OPERATIONAL_ACCEPTED'}
    for rid, row in rows.items():
        check(row['implementation']['status'] == 'COMPLETE', rid + ': implementation incomplete')
        check(bool(row['implementation']['paths']), rid + ': implementation path mapping missing')
        for p in row['implementation']['paths']:
            check(p in source_paths, rid + ': implementation path absent from source manifest: ' + p)
        if require_software:
            check(row['work_verification']['status'] == 'PASS', rid + ': Work software proof not passed')
        if row['work_verification']['status'] == 'PASS':
            proof(row['work_verification']['evidence_ids'], rid + ' software', {'SOFTWARE'})
        categories = set(ownership.get(rid, {}).get('target_scope_categories', []))
        decisions = {s['category']: s for s in row['target_scopes']}
        check(len(decisions) == len(row['target_scopes']) and set(decisions) == categories,
              rid + ': target scopes differ from ownership matrix')
        for pid in row['target_probe_ids']:
            check(pid in probes and rid in probes[pid]['requirement_ids'], rid + ': missing/misbound target probe ' + pid)
        for category, s in decisions.items():
            if require_target_plan or row['current_result'] == 'PASS':
                check(s['applicable'] is not None and bool(s['reason']), rid + ': unresolved target scope ' + category)
            if s['applicable'] is False:
                check('_IF_' in category or category.startswith('OPTIONAL_'), rid + ': unconditional target scope cannot be waived: ' + category)
                proof(s['decision_evidence_ids'], rid + ': disabled conditional scope', {'CONFIG', 'REVIEW'})
            if s['applicable'] is True and require_target_plan:
                matches = [probes[pid] for pid in row['target_probe_ids'] if pid in probes and probes[pid]['category'] == category]
                check(bool(matches), rid + ': applicable target scope lacks executable probe: ' + category)
        applicable_decided = all(s['applicable'] is not None for s in row['target_scopes'])
        applicable_categories = {s['category'] for s in row['target_scopes'] if s['applicable'] is True}
        covered_categories = {probes[pid]['category'] for pid in row['target_probe_ids'] if pid in probes}
        targets_passed = (applicable_decided and applicable_categories <= covered_categories and
                          all(pid in probes and (not active_for(probes[pid], rid) or probes[pid]['status'] == 'PASS') for pid in row['target_probe_ids']))
        if row['current_result'] == 'PASS' or gate == 'QML_OPERATIONAL_ACCEPTED':
            check(row['work_verification']['status'] == 'PASS' and targets_passed,
                  rid + ': full requirement PASS lacks all current software/target proof')
        if gate == 'QML_OPERATIONAL_ACCEPTED':
            check(row['current_result'] == 'PASS', rid + ': current overall result is not PASS')

    if gate in {'DEPLOYMENT_READY', 'QML_OPERATIONAL_ACCEPTED'}:
        check(data['weight_policy']['local_real_payload_count'] == 0, 'Real local weight payload count must be measured zero')
        check(data['weight_policy']['scan']['status'] == 'PASS', 'Weight-free package scan has not passed')
    if data['weight_policy']['scan']['status'] == 'PASS':
        proof(data['weight_policy']['scan']['evidence_ids'], 'Weight-free scan', {'PACKAGING'})
    return errors


def main():
    ap = argparse.ArgumentParser(description=__doc__)
    ap.add_argument('ledger', type=Path)
    ap.add_argument('--source-root', type=Path, required=True)
    ap.add_argument('--evidence-root', type=Path, required=True)
    ap.add_argument('--gate', choices=GATES, default='DEPLOYMENT_READY')
    ap.add_argument('--allow-synthetic', action='store_true', help='For validator tests only; never certifies a real release')
    args = ap.parse_args()
    root = Path(__file__).resolve().parents[1]
    try:
        data = json.loads(args.ledger.read_text())
        errors = validate(data, args.source_root, args.evidence_root, root, args.gate, args.allow_synthetic)
    except (OSError, ValueError, KeyError, TypeError, RuntimeError, ImportError) as e:
        errors = ['Ledger validation could not complete: ' + str(e)]
    print(json.dumps({'scope': 'metadata, coverage and referenced bytes only; not execution or independent acceptance',
                      'requested_gate': args.gate, 'synthetic_mode': args.allow_synthetic,
                      'result': 'FAIL' if errors else ('SYNTHETIC_METADATA_PASS' if args.allow_synthetic else 'METADATA_PASS'),
                      'errors': errors}, ensure_ascii=False, indent=2))
    return 1 if errors else 0


if __name__ == '__main__':
    sys.exit(main())
