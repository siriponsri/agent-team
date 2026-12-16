#!/usr/bin/env python3
"""Exercise completion metadata guards with temporary SYNTHETIC_DEMO records.

This is not an application, model, target or product acceptance test.
"""
from pathlib import Path
import argparse
import copy
import hashlib
import json
import tempfile
import check_completion_ledger as checker


def main():
    ap = argparse.ArgumentParser(description=__doc__)
    ap.add_argument('--write-report', action='store_true')
    args = ap.parse_args()
    root = Path(__file__).resolve().parents[1]
    results = []
    with tempfile.TemporaryDirectory(prefix='qml-completion-metadata-') as td:
        base = Path(td)
        (base / 'fixture').mkdir()
        driver = base / 'fixture/driver.txt'
        driver.write_text('SYNTHETIC_DEMO: metadata fixture, not application implementation.\n')
        entries = [{'path': 'fixture/driver.txt', 'sha256': checker.sha(driver), 'bytes': driver.stat().st_size}]
        tree = hashlib.sha256(checker.canonical(entries)).hexdigest()
        (base / 'source-manifest.json').write_text(json.dumps({'files': entries}))
        data = json.loads((root / 'templates/COMPLETION_LEDGER.json').read_text())
        data.update(record_kind='SYNTHETIC_DEMO', release_id='synthetic-checker-case', claimed_state='DEPLOYMENT_READY')
        data['source'] = {'manifest_path': 'source-manifest.json', 'tree_sha256': tree, 'git_commit': None}
        for key in ['open_work_items', 'pending_t3_development', 'unresolved_material_questions', 'new_paper_requests']:
            data[key] = []
        data['evidence'] = []
        for ident, kind in [('software', 'SOFTWARE'), ('review', 'REVIEW'), ('packaging', 'PACKAGING'), ('config', 'CONFIG'), ('target', 'TARGET')]:
            p = base / ('fixture/' + ident + '.txt')
            p.write_text('SYNTHETIC_DEMO ' + kind + ': no actual product test executed.\n')
            data['evidence'].append({'id': ident, 'kind': kind, 'path': p.relative_to(base).as_posix(),
                'sha256': checker.sha(p), 'source_tree_sha256': tree, 'result': 'PASS',
                'command': ['synthetic-metadata-fixture'], 'environment': 'SYNTHETIC_DEMO',
                'fixture': kind != 'TARGET', 'site_id': 'synthetic-site-not-real' if kind == 'TARGET' else None,
                'recorded_at': '2026-12-15T00:00:00Z'})
        # The target-shaped record is synthetic at the enclosing ledger level. It
        # tests metadata logic only and cannot pass a production checker call.
        for gate in data['gates']:
            data['gates'][gate] = {'status': 'NOT_RUN', 'evidence_ids': []} if gate.startswith('TG') else {
                'status': 'PASS', 'evidence_ids': ['software' if gate in ['WG2', 'WG3'] else 'review']}
        data['weight_policy'] = {'real_payload_location': 'QML_ONLY', 'local_real_payload_count': 0,
                                 'scan': {'status': 'PASS', 'evidence_ids': ['packaging']}}
        for a in data['audit_findings']:
            a.update(status='CLOSED_VERIFIED', closure_paths=['fixture/driver.txt'],
                     evidence_ids=['review'], reason='Synthetic metadata disposition only')
        data['target_probes'] = []
        for row in data['requirements']:
            row['implementation'] = {'status': 'COMPLETE', 'paths': ['fixture/driver.txt']}
            row['work_verification'] = {'status': 'PASS', 'evidence_ids': ['software']}
            row['target_probe_ids'] = []
            for scope in row['target_scopes']:
                scope.update(applicable=True, reason='Synthetic metadata test binding', decision_evidence_ids=[])
                pid = row['id'] + '-' + scope['category']
                row['target_probe_ids'].append(pid)
                data['target_probes'].append({'id': pid, 'requirement_ids': [row['id']], 'category': scope['category'],
                    'deferral_reason': 'QML_RUNTIME', 'driver_path': 'fixture/driver.txt',
                    'inputs': [{'name': 'synthetic_site', 'source': 'SITE_VALUE', 'required': True}],
                    'expected_artifacts': ['synthetic-receipt.json'], 'pass_rule': 'Synthetic shape test only',
                    'status': 'NOT_RUN', 'evidence_ids': [], 'deferral_evidence_ids': []})
            row['current_result'] = 'NOT_RUN'

        def case(name, mutate=None, gate='DEPLOYMENT_READY', expected_valid=False, allow_synthetic=True):
            d = copy.deepcopy(data)
            if mutate:
                mutate(d)
            try:
                errors = checker.validate(d, base, base, root, gate, allow_synthetic)
                ok = (not errors) == expected_valid
                detail = 'accepted expected synthetic metadata' if expected_valid and not errors else (
                    errors[0].replace(str(base), '<temporary-fixture>')[:700] if errors else 'invalid declaration was unexpectedly accepted')
            except Exception as ex:
                ok = False
                detail = 'UNSTRUCTURED_ERROR ' + type(ex).__name__ + ': ' + str(ex)
            results.append({'case': name, 'result': 'PASS' if ok else 'FAIL', 'detail': detail})

        case('positive synthetic deployment metadata', expected_valid=True)
        case('synthetic record rejected by production mode', allow_synthetic=False)
        case('unexecuted template rejected', lambda d: d.update(record_kind='UNEXECUTED_TEMPLATE'))
        case('missing requirement rejected', lambda d: d['requirements'].pop())
        case('duplicate requirement rejected', lambda d: d['requirements'].__setitem__(1, copy.deepcopy(d['requirements'][0])))
        case('open audit rejected', lambda d: d['audit_findings'][0].update(status='OPEN'))
        case('required Work test blocked', lambda d: d['requirements'][0]['work_verification'].update(status='BLOCKED'))
        case('T3 development backlog rejected', lambda d: d['pending_t3_development'].append('Write a missing QA collector'))
        case('local weights rejected', lambda d: d['weight_policy'].update(local_real_payload_count=1))
        case('stale source identity rejected', lambda d: d['source'].update(tree_sha256='0' * 64))
        case('wrong evidence checksum rejected', lambda d: d['evidence'][0].update(sha256='0' * 64))
        case('undefined evidence rejected', lambda d: d['requirements'][0]['work_verification'].update(evidence_ids=['undefined-proof']))
        case('omitted target scope rejected', lambda d: next(r for r in d['requirements'] if r['target_scopes'])['target_scopes'].pop())
        case('missing target driver rejected', lambda d: d['target_probes'][0].update(driver_path='absent-driver.py'))
        case('unconditional target waiver rejected', lambda d: next(s for r in d['requirements'] for s in r['target_scopes'] if '_IF_' not in s['category'] and not s['category'].startswith('OPTIONAL_')).update(applicable=False, decision_evidence_ids=['config']))
        case('higher unverified claim rejected', lambda d: d.update(claimed_state='QML_OPERATIONAL_ACCEPTED'))
        def false_pass(d):
            d['claimed_state'] = 'IMPLEMENTATION_COMPLETE'
            row = next(r for r in d['requirements'] if not r['target_scopes'])
            row.update(current_result='PASS')
            row['work_verification'].update(evidence_ids=[])
        case('early gate cannot accept unsupported requirement PASS', false_pass, gate='IMPLEMENTATION_COMPLETE')
        case('unrequired higher PASS still needs evidence', lambda d: d['gates']['TG1'].update(status='PASS', evidence_ids=['undefined-proof']))
        case('software proof cannot certify target', lambda d: d['target_probes'][0].update(status='PASS', evidence_ids=['software']))
        case('target fixture rejected', lambda d: next(e for e in d['evidence'] if e['kind'] == 'TARGET').update(fixture=True))
        def operational(d):
            d['claimed_state'] = 'QML_OPERATIONAL_ACCEPTED'
            for key in ['TG1', 'TG2', 'TG3']:
                d['gates'][key] = {'status': 'PASS', 'evidence_ids': ['target']}
            for row in d['requirements']:
                row['current_result'] = 'PASS'
            for probe in d['target_probes']:
                probe.update(status='PASS', evidence_ids=['target'])
        case('positive synthetic operational metadata', operational, gate='QML_OPERATIONAL_ACCEPTED', expected_valid=True)
        def disabled_optional(d):
            operational(d)
            row = next(r for r in d['requirements'] if any('_IF_' in s['category'] or s['category'].startswith('OPTIONAL_') for s in r['target_scopes']))
            scope = next(s for s in row['target_scopes'] if '_IF_' in s['category'] or s['category'].startswith('OPTIONAL_'))
            scope.update(applicable=False, reason='Feature disabled in synthetic configuration', decision_evidence_ids=['config'])
            for probe in d['target_probes']:
                if row['id'] in probe['requirement_ids'] and probe['category'] == scope['category']:
                    probe.update(status='NOT_RUN', evidence_ids=[])
        case('disabled optional target does not block operational metadata', disabled_optional, gate='QML_OPERATIONAL_ACCEPTED', expected_valid=True)
        case('path traversal rejected', lambda d: d['evidence'][0].update(path='../outside.txt'))
        try:
            (base / 'loop-a').symlink_to('loop-b')
            (base / 'loop-b').symlink_to('loop-a')
            case('symlink loop yields structured rejection', lambda d: d['evidence'][0].update(path='loop-a'))
        except OSError:
            results.append({'case': 'symlink loop yields structured rejection', 'result': 'NOT_RUN', 'detail': 'Host does not permit creating the fixture symlinks'})
        (base / 'malformed-source-manifest.json').write_text('{"files":42}')
        case('malformed source manifest yields structured rejection', lambda d: d['source'].update(manifest_path='malformed-source-manifest.json'))
    report = {'date': '2026-12-15', 'scope': 'Completion metadata checker only; SYNTHETIC_DEMO temporary source/evidence; no product test',
              'result': 'FAIL' if any(r['result'] == 'FAIL' for r in results) else 'PASS',
              'cases': results, 'product_acceptance_results_changed': False}
    if args.write_report:
        (root / 'gate_examples/COMPLETION_CHECKER_REPORT.json').write_text(json.dumps(report, ensure_ascii=False, indent=2) + '\n')
    print(json.dumps(report, ensure_ascii=False, indent=2))
    return 1 if report['result'] == 'FAIL' else 0


if __name__ == '__main__':
    raise SystemExit(main())
