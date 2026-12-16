"""Stdlib fixture tests for the read-only admission readiness report."""

import contextlib
import copy
import hashlib
import io
import json
import os
import stat
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

import admission_report as ar

NOW = 1_700_000_000_000
SCOPE = {
    "source": "SRC-SENTINEL-DO-NOT-LEAK",
    "kind": "KIND-SENTINEL-DO-NOT-LEAK",
    "model": "MODEL-SENTINEL-DO-NOT-LEAK",
    "build": "BUILD-SENTINEL-DO-NOT-LEAK",
    "revision": "REV-SENTINEL-DO-NOT-LEAK",
    "uuid": "GPU-SENTINEL-DO-NOT-LEAK",
}


def make_policy(**changes):
    policy = {
        "maintenanceHold": False,
        "revision": None,
        "maxPsi": 1.5,
        "ingress": {
            "exclusive": True,
            "service": "SERVICE-SENTINEL-DO-NOT-LEAK",
            "unit": "UNIT-SENTINEL-DO-NOT-LEAK",
            "instance": [101, 202, 303],
        },
        "probe": {
            "allowVerifiedIdle": False,
            "url": None,
            "tokenFile": None,
            "windowMs": 300000,
            "minSamples": 20,
            "maxAgeMs": 10000,
            "maxQAms": 300,
            "scope": dict(SCOPE),
        },
    }
    probe_changes = changes.pop("probe", None)
    if probe_changes:
        policy["probe"].update(probe_changes)
    policy.update(changes)
    return policy


def healthy_projection(digest, **changes):
    value = {
        "schema": "dr-qa/v1",
        "status": "healthy",
        "at": NOW - 1000,
        "windowMs": 300000,
        "samples": 20,
        "p95": 100,
        "errors": 0,
        "oom": 0,
        "drain": False,
        "source": SCOPE["source"],
        "scope": dict(SCOPE),
        "policyDigest": digest,
        "queue": 0,
        "active": 0,
        "pid": 999999,
        "instance": [1, 2, 3],
    }
    value.update(changes)
    return value


def idle_projection(digest, **changes):
    value = {
        "schema": "dr-qa/v1",
        "status": "verified-idle",
        "at": NOW - 1000,
        "windowMs": 300000,
        "samples": 0,
        "requests": 0,
        "successfulSamples": 0,
        "errors": 0,
        "oom": 0,
        "errorRatePct": None,
        "p95": None,
        "queued": 0,
        "ready": 0,
        "running": 0,
        "unresolved": 0,
        "healthy": True,
        "complete": True,
        "verifiedIdle": True,
        "drain": False,
        "source": SCOPE["source"],
        "scope": dict(SCOPE),
        "policyDigest": digest,
        "queue": 0,
        "active": 0,
    }
    value.update(changes)
    return value


class Fixture:
    def __init__(self, root, policy=None, projection=None, raw_policy=None, raw_projection=None):
        self.root = Path(root)
        self.policy_path = self.root / "policy.json"
        self.projection_path = self.root / "projection.json"
        if raw_policy is None:
            raw_policy = json.dumps(
                make_policy() if policy is None else policy,
                sort_keys=True,
                separators=(",", ":"),
            ).encode("utf-8")
        self.policy_bytes = raw_policy
        self.digest = hashlib.sha256(raw_policy).hexdigest()
        self.policy_path.write_bytes(raw_policy)
        if os.name == "posix":
            self.policy_path.chmod(0o600)
        if raw_projection is None:
            value = healthy_projection(self.digest) if projection is None else projection
            raw_projection = json.dumps(
                value, sort_keys=True, separators=(",", ":")
            ).encode("utf-8")
        self.projection_bytes = raw_projection
        self.projection_path.write_bytes(raw_projection)
        if os.name == "posix":
            self.projection_path.chmod(0o600)

    def report(self, now_ms=NOW):
        return ar.build_report(self.policy_path, self.projection_path, now_ms)


class BaseCase(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        self.root = Path(self.tmp.name)

    def fixture(self, policy=None, projection=None, **kwargs):
        return Fixture(self.root, policy=policy, projection=projection, **kwargs)

    def assertBlocks(self, report, code):
        self.assertIn(code, report["blockers"])
        self.assertTrue(report["blocked"])

    def assertClean(self, report):
        self.assertEqual(report["blockers"], [])
        self.assertFalse(report["blocked"])


class ValidInputs(BaseCase):
    def test_healthy_full_signal_has_no_blockers(self):
        f = self.fixture()
        report = f.report()
        self.assertClean(report)
        self.assertEqual(report["admission"], "NOT_EVALUATED")
        self.assertFalse(report["authority"])

    def test_healthy_reduced_adopted_projection_is_supported(self):
        policy = json.dumps(make_policy(), sort_keys=True, separators=(",", ":")).encode()
        digest = hashlib.sha256(policy).hexdigest()
        signal = healthy_projection(digest)
        for key in (
            "healthy",
            "complete",
            "verifiedIdle",
            "requests",
            "successfulSamples",
            "errorRatePct",
            "queued",
            "ready",
            "running",
            "unresolved",
        ):
            signal.pop(key, None)
        f = self.fixture(raw_policy=policy, projection=signal)
        self.assertClean(f.report())

    def test_verified_idle_allowed(self):
        policy = make_policy(probe={"allowVerifiedIdle": True})
        raw = json.dumps(policy, sort_keys=True, separators=(",", ":")).encode()
        digest = hashlib.sha256(raw).hexdigest()
        f = self.fixture(
            raw_policy=raw,
            projection=idle_projection(digest),
        )
        self.assertClean(f.report())

    def test_verified_idle_not_allowed(self):
        raw = json.dumps(make_policy(), sort_keys=True, separators=(",", ":")).encode()
        digest = hashlib.sha256(raw).hexdigest()
        f = self.fixture(raw_policy=raw, projection=idle_projection(digest))
        self.assertBlocks(f.report(), "POLICY_IDLE_NOT_ALLOWED")

    def test_optional_valid_reserves_do_not_block(self):
        policy = make_policy(ramReserve=512, deviceReserves={"GPU-a": 256})
        raw = json.dumps(policy, sort_keys=True, separators=(",", ":")).encode()
        digest = hashlib.sha256(raw).hexdigest()
        projection = healthy_projection(
            digest,
            reserves={"ram": 512, "devices": [{"reserve": 256, "peak": 1000}]},
        )
        f = self.fixture(raw_policy=raw, projection=projection)
        self.assertClean(f.report())

    def test_cli_json_output_contract_and_no_data_leak(self):
        f = self.fixture()
        output = io.StringIO()
        with contextlib.redirect_stdout(output):
            code = ar.main(
                [
                    "--policy",
                    str(f.policy_path),
                    "--projection",
                    str(f.projection_path),
                    "--now-ms",
                    str(NOW),
                ]
            )
        text = output.getvalue()
        self.assertEqual(code, 0)
        payload = json.loads(text)
        self.assertEqual(
            set(payload),
            {"report", "admission", "authority", "blocked", "blockers"},
        )
        self.assertEqual(payload["report"], "READINESS_BLOCKERS")
        self.assertEqual(payload["admission"], "NOT_EVALUATED")
        self.assertIs(payload["authority"], False)
        self.assertEqual(payload["blockers"], [])
        self.assertNotIn("PASS", text)
        for leaked in [
            str(f.policy_path),
            str(f.projection_path),
            str(self.root),
            *SCOPE.values(),
            "SERVICE-SENTINEL-DO-NOT-LEAK",
            "UNIT-SENTINEL-DO-NOT-LEAK",
        ]:
            self.assertNotIn(leaked, text)

    def test_cli_blocked_exit_and_fixed_codes_only(self):
        f = self.fixture(projection=healthy_projection("0" * 64))
        output = io.StringIO()
        with contextlib.redirect_stdout(output):
            code = ar.main(
                [
                    "--policy",
                    str(f.policy_path),
                    "--projection",
                    str(f.projection_path),
                    "--now-ms",
                    str(NOW),
                ]
            )
        self.assertEqual(code, 1)
        payload = json.loads(output.getvalue())
        self.assertTrue(payload["blocked"])
        self.assertTrue(payload["blockers"])
        self.assertTrue(set(payload["blockers"]) <= ar.CODES)
        self.assertNotIn("PASS", output.getvalue())
        for leaked in [str(f.policy_path), str(self.root), *SCOPE.values()]:
            self.assertNotIn(leaked, output.getvalue())

    def test_cli_requires_both_paths(self):
        for argv in ([], ["--policy", "x"], ["--projection", "x"]):
            with self.subTest(argv=argv):
                err = io.StringIO()
                with contextlib.redirect_stderr(err):
                    with self.assertRaises(SystemExit) as raised:
                        ar.main(argv)
                self.assertEqual(raised.exception.code, 2)

    def test_cli_rejects_bad_now_ms(self):
        f = self.fixture()
        err = io.StringIO()
        with contextlib.redirect_stderr(err):
            with self.assertRaises(SystemExit) as raised:
                ar.main(
                    [
                        "--policy",
                        str(f.policy_path),
                        "--projection",
                        str(f.projection_path),
                        "--now-ms",
                        "-1",
                    ]
                )
        self.assertEqual(raised.exception.code, 2)


class InputErrors(BaseCase):
    def test_missing_files(self):
        f = self.fixture()
        missing = self.root / "absent.json"
        report = ar.build_report(missing, f.projection_path, NOW)
        self.assertBlocks(report, "POLICY_MISSING")
        report = ar.build_report(f.policy_path, missing, NOW)
        self.assertBlocks(report, "PROJECTION_MISSING")
        report = ar.build_report(missing, missing, NOW)
        self.assertBlocks(report, "POLICY_MISSING")
        self.assertBlocks(report, "PROJECTION_MISSING")

    def test_directory_not_regular(self):
        f = self.fixture()
        report = ar.build_report(self.root, f.projection_path, NOW)
        self.assertBlocks(report, "POLICY_NOT_REGULAR")
        report = ar.build_report(f.policy_path, self.root, NOW)
        self.assertBlocks(report, "PROJECTION_NOT_REGULAR")

    def test_input_too_large(self):
        f = self.fixture()
        big = b"{" + b" " * ar.MAX_INPUT_BYTES
        f.policy_path.write_bytes(big)
        report = f.report()
        self.assertBlocks(report, "POLICY_TOO_LARGE")
        self.assertNotIn("POLICY_INVALID_JSON", report["blockers"])

    def test_invalid_json_and_encoding(self):
        f = self.fixture(raw_policy=b"{bad")
        self.assertBlocks(f.report(), "POLICY_INVALID_JSON")
        f = self.fixture(raw_projection=b"{bad")
        self.assertBlocks(f.report(), "PROJECTION_INVALID_JSON")
        f = self.fixture(raw_policy=b"\xff\xfe")
        self.assertBlocks(f.report(), "POLICY_INVALID_JSON")
        f = self.fixture(raw_projection=b"\xff\xfe")
        self.assertBlocks(f.report(), "PROJECTION_INVALID_JSON")

    def test_non_object_json_shape(self):
        f = self.fixture(raw_policy=b"[]")
        self.assertBlocks(f.report(), "POLICY_INVALID_SHAPE")
        f = self.fixture(raw_projection=b"null")
        self.assertBlocks(f.report(), "PROJECTION_INVALID_SHAPE")

    def test_duplicate_fields_top_and_nested(self):
        f = self.fixture()
        raw = f.policy_path.read_bytes().replace(
            b'"maintenanceHold":false',
            b'"maintenanceHold":false,"maintenanceHold":false',
            1,
        )
        self.assertIn(b'"maintenanceHold":false', f.policy_path.read_bytes())
        f.policy_path.write_bytes(raw)
        self.assertBlocks(f.report(), "POLICY_DUPLICATE_FIELD")

        f = self.fixture()
        raw = f.policy_path.read_bytes()
        # Rebuild without sort_keys to place two nested keys in the same object.
        policy_text = (
            '{"maintenanceHold":false,"maxPsi":1,'
            '"maintenanceHold":false}'
        )
        f.policy_path.write_text(policy_text)
        self.assertBlocks(f.report(), "POLICY_DUPLICATE_FIELD")

        f = self.fixture()
        proj = f.projection_path.read_text().replace('"queue":0', '"queue":0,"queue":0', 1)
        f.projection_path.write_text(proj)
        self.assertBlocks(f.report(), "PROJECTION_DUPLICATE_FIELD")

    def test_nested_duplicate_fields(self):
        f = self.fixture()
        policy = f.policy_path.read_text()
        probe = json.dumps(make_policy()["probe"], sort_keys=True, separators=(",", ":"))
        duplicate_probe = probe[:-1] + ',"windowMs":300000}'
        policy = policy.replace(probe, duplicate_probe, 1)
        self.assertIn('"windowMs":300000,"windowMs":300000', policy)
        f.policy_path.write_text(policy)
        self.assertBlocks(f.report(), "POLICY_DUPLICATE_FIELD")

    def test_nonfinite_numbers_and_overflow_exponent(self):
        for token in (b"NaN", b"Infinity", b"-Infinity", b"1e999"):
            with self.subTest(token=token):
                f = self.fixture()
                text = f.projection_path.read_bytes().replace(b'"p95":100', b'"p95":' + token, 1)
                f.projection_path.write_bytes(text)
                self.assertBlocks(f.report(), "PROJECTION_INVALID_NUMBER")
                f = self.fixture()
                text = f.policy_path.read_bytes().replace(b'"maxPsi":1.5', b'"maxPsi":' + token, 1)
                f.policy_path.write_bytes(text)
                self.assertBlocks(f.report(), "POLICY_INVALID_NUMBER")

    def test_permission_error_on_open(self):
        f = self.fixture()
        real_open = os.open

        def deny(path, flags, *args, **kwargs):
            if os.fspath(path) == str(f.policy_path):
                raise PermissionError()
            return real_open(path, flags, *args, **kwargs)

        with patch.object(ar.os, "open", side_effect=deny):
            report = f.report()
        self.assertBlocks(report, "POLICY_PERMISSION")
        self.assertNotIn("PROJECTION_PERMISSION", report["blockers"])

    def test_permission_error_on_lstat(self):
        f = self.fixture()
        real_lstat = os.lstat

        def deny(path, *args, **kwargs):
            if os.fspath(path) == str(f.projection_path):
                raise PermissionError()
            return real_lstat(path, *args, **kwargs)

        with patch.object(ar.os, "lstat", side_effect=deny):
            report = f.report()
        self.assertBlocks(report, "PROJECTION_PERMISSION")

    def test_symlink_is_permission_block(self):
        f = self.fixture()
        target = f.policy_path
        link = self.root / "policy-link.json"
        try:
            os.symlink(target, link)
        except (OSError, NotImplementedError):
            self.skipTest("symlinks not available")
        report = ar.build_report(link, f.projection_path, NOW)
        self.assertBlocks(report, "POLICY_PERMISSION")

    @unittest.skipUnless(os.name == "posix", "POSIX mode bits only")
    def test_world_or_group_writable_mode_is_permission_block(self):
        f = self.fixture()
        os.chmod(f.policy_path, 0o666)
        self.assertBlocks(f.report(), "POLICY_PERMISSION")
        os.chmod(f.projection_path, 0o666)
        self.assertBlocks(f.report(), "PROJECTION_PERMISSION")

    def test_unknown_reader_exception_is_fixed_permission_code(self):
        f = self.fixture()
        with patch.object(ar.os, "lstat", side_effect=OSError(5, "raw-secret-error")):
            report = f.report()
        self.assertBlocks(report, "POLICY_PERMISSION")
        self.assertBlocks(report, "PROJECTION_PERMISSION")
        self.assertNotIn("raw-secret-error", json.dumps(report))


class PolicyValidation(BaseCase):
    def test_maintenance_hold_strict_false_only(self):
        for value in (True, None, 0, "false", 1, [], {}):
            with self.subTest(value=value):
                policy = make_policy(maintenanceHold=value)
                self.assertBlocks(self.fixture(policy=policy).report(), "POLICY_MAINTENANCE_HOLD")
        policy = make_policy()
        del policy["maintenanceHold"]
        self.assertBlocks(self.fixture(policy=policy).report(), "POLICY_MAINTENANCE_HOLD")

    def test_max_psi_bounds_and_type(self):
        for value in (None, -1, 101, True, "1", float("nan")):
            with self.subTest(value=value):
                if isinstance(value, float) and value != value:
                    continue
                policy = make_policy(maxPsi=value)
                self.assertBlocks(self.fixture(policy=policy).report(), "POLICY_MAX_PSI_INVALID")
        for value in (0, 100, 0.5):
            policy = make_policy(maxPsi=value)
            self.assertClean(self.fixture(policy=policy).report())

    def test_probe_shape_and_boolean(self):
        policy = make_policy()
        del policy["probe"]
        report = self.fixture(policy=policy).report()
        self.assertBlocks(report, "POLICY_PROBE_INVALID")
        self.assertBlocks(report, "POLICY_SCOPE_INVALID")
        self.assertBlocks(report, "POLICY_WINDOW_INVALID")
        self.assertBlocks(report, "POLICY_MIN_SAMPLES_INVALID")
        self.assertBlocks(report, "POLICY_MAX_AGE_INVALID")
        self.assertBlocks(report, "POLICY_MAX_QA_INVALID")
        for value in (0, 1, "true", None):
            with self.subTest(value=value):
                policy = make_policy(probe={"allowVerifiedIdle": value})
                self.assertBlocks(self.fixture(policy=policy).report(), "POLICY_PROBE_INVALID")

    def test_probe_numeric_contracts(self):
        cases = [
            ({"windowMs": 1}, "POLICY_WINDOW_INVALID"),
            ({"windowMs": 300000.0}, "POLICY_WINDOW_INVALID"),
            ({"minSamples": 19}, "POLICY_MIN_SAMPLES_INVALID"),
            ({"minSamples": 20.0}, "POLICY_MIN_SAMPLES_INVALID"),
            ({"minSamples": True}, "POLICY_MIN_SAMPLES_INVALID"),
            ({"maxAgeMs": 0}, "POLICY_MAX_AGE_INVALID"),
            ({"maxAgeMs": True}, "POLICY_MAX_AGE_INVALID"),
            ({"maxAgeMs": "10000"}, "POLICY_MAX_AGE_INVALID"),
            ({"maxQAms": 0}, "POLICY_MAX_QA_INVALID"),
            ({"maxQAms": -1}, "POLICY_MAX_QA_INVALID"),
            ({"maxQAms": None}, "POLICY_MAX_QA_INVALID"),
            ({"maxQAms": True}, "POLICY_MAX_QA_INVALID"),
        ]
        for probe_change, code in cases:
            with self.subTest(probe=probe_change):
                policy = make_policy(probe=probe_change)
                self.assertBlocks(self.fixture(policy=policy).report(), code)

    def test_policy_scope_and_ingress(self):
        for scope in (
            {},
            {**SCOPE, "source": ""},
            {**SCOPE, "source": "   "},
            {**SCOPE, "uuid": 1},
            {**SCOPE, "extra": "x"},
        ):
            with self.subTest(scope=scope):
                policy = make_policy(probe={"scope": scope})
                self.assertBlocks(self.fixture(policy=policy).report(), "POLICY_SCOPE_INVALID")

        for ingress in (
            None,
            [],
            {"exclusive": False, "service": "s", "unit": "u", "instance": [1, 2, 3]},
            {"exclusive": 1, "service": "s", "unit": "u", "instance": [1, 2, 3]},
            {"exclusive": True, "service": "", "unit": "u", "instance": [1, 2, 3]},
            {"exclusive": True, "service": "s", "unit": "u", "instance": [1, 2]},
            {"exclusive": True, "service": "s", "unit": "u", "instance": [1, True, 3]},
            {"exclusive": True, "service": "s", "unit": "u"},
        ):
            with self.subTest(ingress=ingress):
                policy = make_policy(ingress=ingress)
                self.assertBlocks(self.fixture(policy=policy).report(), "POLICY_INGRESS_INVALID")

    def test_policy_optional_reserves_missing(self):
        for key, value in (
            ("ramReserve", None),
            ("ramReserve", 0),
            ("ramReserve", -1),
            ("ramReserve", True),
            ("ramReserve", "512"),
            ("deviceReserves", {}),
            ("deviceReserves", {"GPU-a": 0}),
            ("deviceReserves", [{"reserve": 0, "peak": 1}]),
            ("reserves", {}),
            ("reserves", {"ram": None}),
        ):
            with self.subTest(key=key, value=value):
                policy = make_policy(**{key: value})
                self.assertBlocks(
                    self.fixture(policy=policy).report(), "POLICY_RESERVE_MISSING"
                )

    def test_probe_optional_reserves_missing(self):
        raw = json.dumps(make_policy(probe={"ramReserve": 0}), sort_keys=True, separators=(",", ":")).encode()
        self.assertBlocks(self.fixture(raw_policy=raw).report(), "POLICY_RESERVE_MISSING")


class ProjectionIdentityAndFreshness(BaseCase):
    def test_schema_window_status(self):
        for change, code in (
            ({"schema": "other"}, "PROJECTION_SCHEMA_INVALID"),
            ({"schema": None}, "PROJECTION_SCHEMA_INVALID"),
            ({"windowMs": 1}, "PROJECTION_WINDOW_INVALID"),
            ({"windowMs": 300000.0}, "PROJECTION_WINDOW_INVALID"),
            ({"status": "unknown"}, "PROJECTION_EVIDENCE_UNKNOWN"),
            ({"status": None}, "PROJECTION_EVIDENCE_UNKNOWN"),
        ):
            with self.subTest(change=change):
                raw = json.dumps(make_policy(), sort_keys=True, separators=(",", ":")).encode()
                digest = hashlib.sha256(raw).hexdigest()
                projection = healthy_projection(digest, **change)
                report = self.fixture(raw_policy=raw, projection=projection).report()
                self.assertBlocks(report, code)

    def test_scope_and_source_mismatch(self):
        raw = json.dumps(make_policy(), sort_keys=True, separators=(",", ":")).encode()
        digest = hashlib.sha256(raw).hexdigest()
        for key in SCOPE:
            with self.subTest(scope_key=key):
                scope = dict(SCOPE)
                scope[key] = "OTHER-SENTINEL"
                projection = healthy_projection(digest, scope=scope)
                report = self.fixture(raw_policy=raw, projection=projection).report()
                self.assertBlocks(report, "PROJECTION_SCOPE_MISMATCH")

        projection = healthy_projection(digest, source="OTHER-SOURCE-SENTINEL")
        report = self.fixture(raw_policy=raw, projection=projection).report()
        self.assertBlocks(report, "PROJECTION_SCOPE_MISMATCH")

        projection = healthy_projection(digest, uuid="OTHER-TOP-LEVEL-SENTINEL")
        report = self.fixture(raw_policy=raw, projection=projection).report()
        self.assertBlocks(report, "PROJECTION_SCOPE_MISMATCH")

        projection = healthy_projection(digest)
        del projection["scope"]
        report = self.fixture(raw_policy=raw, projection=projection).report()
        self.assertBlocks(report, "PROJECTION_SCOPE_MISMATCH")

        projection = healthy_projection(digest, scope="not-an-object")
        report = self.fixture(raw_policy=raw, projection=projection).report()
        self.assertBlocks(report, "PROJECTION_SCOPE_MISMATCH")

        projection = healthy_projection(digest)
        del projection["source"]
        report = self.fixture(raw_policy=raw, projection=projection).report()
        self.assertBlocks(report, "PROJECTION_EVIDENCE_UNKNOWN")

        projection = healthy_projection(digest, source=17)
        report = self.fixture(raw_policy=raw, projection=projection).report()
        self.assertBlocks(report, "PROJECTION_EVIDENCE_UNKNOWN")

    def test_policy_digest_mismatch_and_malformed(self):
        raw = json.dumps(make_policy(), sort_keys=True, separators=(",", ":")).encode()
        digest = hashlib.sha256(raw).hexdigest()
        for bad in ("0" * 64, digest.upper(), "", None, 17, "abc", digest + " "):
            with self.subTest(digest=bad):
                projection = healthy_projection(digest, policyDigest=bad)
                report = self.fixture(raw_policy=raw, projection=projection).report()
                valid_text = (
                    isinstance(bad, str)
                    and len(bad) == 64
                    and all(c in "0123456789abcdef" for c in bad)
                )
                if valid_text:
                    self.assertNotIn("PROJECTION_EVIDENCE_UNKNOWN", report["blockers"])
                else:
                    self.assertBlocks(report, "PROJECTION_EVIDENCE_UNKNOWN")
                if isinstance(bad, str) and bad != digest:
                    self.assertIn("PROJECTION_POLICY_MISMATCH", report["blockers"])

    def test_missing_policy_does_not_fabricate_digest_match(self):
        f = self.fixture()
        missing = self.root / "absent.json"
        report = ar.build_report(missing, f.projection_path, NOW)
        self.assertBlocks(report, "POLICY_MISSING")
        self.assertNotIn("PROJECTION_POLICY_MISMATCH", report["blockers"])

    def test_freshness_boundaries_and_future(self):
        raw = json.dumps(make_policy(), sort_keys=True, separators=(",", ":")).encode()
        digest = hashlib.sha256(raw).hexdigest()
        # Healthy exact 10000ms is allowed; +1ms is stale; future is distinct.
        for age, expected in ((10000, []), (10001, ["PROJECTION_STALE"])):
            projection = healthy_projection(digest, at=NOW - age)
            report = self.fixture(raw_policy=raw, projection=projection).report()
            if expected:
                for code in expected:
                    self.assertBlocks(report, code)
            else:
                self.assertClean(report)

        projection = healthy_projection(digest, at=NOW + 1)
        self.assertBlocks(
            self.fixture(raw_policy=raw, projection=projection).report(),
            "PROJECTION_FUTURE_TIMESTAMP",
        )

        for bad_at in (True, 1.5, "100", None, -1):
            with self.subTest(at=bad_at):
                projection = healthy_projection(digest, at=bad_at)
                self.assertBlocks(
                    self.fixture(raw_policy=raw, projection=projection).report(),
                    "PROJECTION_EVIDENCE_UNKNOWN",
                )

    def test_policy_max_age_and_idle_three_second_boundary(self):
        raw = json.dumps(make_policy(probe={"maxAgeMs": 5000}), sort_keys=True, separators=(",", ":")).encode()
        digest = hashlib.sha256(raw).hexdigest()
        projection = healthy_projection(digest, at=NOW - 5001)
        self.assertBlocks(
            self.fixture(raw_policy=raw, projection=projection).report(),
            "PROJECTION_STALE",
        )
        projection = healthy_projection(digest, at=NOW - 5000)
        self.assertClean(self.fixture(raw_policy=raw, projection=projection).report())

        idle_policy = make_policy(probe={"allowVerifiedIdle": True, "maxAgeMs": 10000})
        raw = json.dumps(idle_policy, sort_keys=True, separators=(",", ":")).encode()
        digest = hashlib.sha256(raw).hexdigest()
        for age, stale in ((3000, False), (3001, True)):
            projection = idle_projection(digest, at=NOW - age)
            report = self.fixture(raw_policy=raw, projection=projection).report()
            if stale:
                self.assertBlocks(report, "PROJECTION_STALE")
            else:
                self.assertClean(report)

        small_policy = make_policy(probe={"allowVerifiedIdle": True, "maxAgeMs": 1000})
        raw = json.dumps(small_policy, sort_keys=True, separators=(",", ":")).encode()
        digest = hashlib.sha256(raw).hexdigest()
        projection = idle_projection(digest, at=NOW - 1001)
        self.assertBlocks(
            self.fixture(raw_policy=raw, projection=projection).report(),
            "PROJECTION_STALE",
        )


class ProjectionEvidence(BaseCase):
    def report_for(self, projection=None, **policy_changes):
        policy = make_policy(**policy_changes)
        raw = json.dumps(policy, sort_keys=True, separators=(",", ":")).encode()
        digest = hashlib.sha256(raw).hexdigest()
        value = healthy_projection(digest) if projection is None else projection(digest)
        return self.fixture(raw_policy=raw, projection=value).report()

    def test_hold_drain_and_queue_activity(self):
        self.assertBlocks(self.report_for(lambda d: healthy_projection(d, drain=True)), "PROJECTION_DRAIN_HOLD")
        for bad in (0, 1, "false", None):
            with self.subTest(drain=bad):
                report = self.report_for(lambda d, b=bad: healthy_projection(d, drain=b))
                self.assertBlocks(report, "PROJECTION_EVIDENCE_UNKNOWN")
        report = self.report_for(lambda d: healthy_projection(d, drain=None))
        del report  # silence lint; missing drain covered below
        projection_fn = lambda d: {k: v for k, v in healthy_projection(d).items() if k != "drain"}
        self.assertBlocks(self.report_for(projection_fn), "PROJECTION_EVIDENCE_UNKNOWN")

        for key in ("queue", "active", "queued", "ready", "running"):
            with self.subTest(key=key):
                report = self.report_for(lambda d, k=key: healthy_projection(d, **{k: 1}))
                self.assertBlocks(report, "PROJECTION_QUEUE_ACTIVE")
        report = self.report_for(lambda d: healthy_projection(d, unresolved=1))
        self.assertBlocks(report, "PROJECTION_UNRESOLVED_WORK")

        for key in ("queue", "active"):
            for bad in (-1, True, 1.0, "1", None):
                with self.subTest(key=key, bad=bad):
                    report = self.report_for(lambda d, k=key, b=bad: healthy_projection(d, **{k: b}))
                    self.assertBlocks(report, "PROJECTION_EVIDENCE_UNKNOWN")

    def test_errors_oom_and_error_rate(self):
        self.assertBlocks(self.report_for(lambda d: healthy_projection(d, errors=1)), "PROJECTION_ERRORS_PRESENT")
        self.assertBlocks(self.report_for(lambda d: healthy_projection(d, oom=1)), "PROJECTION_OOM_PRESENT")
        for key in ("errors", "oom"):
            for bad in (-1, True, 1.0, "1", None):
                with self.subTest(key=key, bad=bad):
                    report = self.report_for(lambda d, k=key, b=bad: healthy_projection(d, **{k: b}))
                    self.assertBlocks(report, "PROJECTION_EVIDENCE_UNKNOWN")
        for rate, code in (
            (1, "PROJECTION_ERROR_RATE_NONZERO"),
            (0.1, "PROJECTION_ERROR_RATE_NONZERO"),
            (None, "PROJECTION_EVIDENCE_UNKNOWN"),
            (True, "PROJECTION_EVIDENCE_UNKNOWN"),
            ("0", "PROJECTION_EVIDENCE_UNKNOWN"),
        ):
            with self.subTest(rate=rate):
                report = self.report_for(lambda d, r=rate: healthy_projection(d, errorRatePct=r))
                self.assertBlocks(report, code)

    def test_optional_evidence_consistency(self):
        for change in (
            {"requests": 21},
            {"successfulSamples": 19},
            {"requests": 20, "successfulSamples": 19},
            {"requests": 21, "successfulSamples": 20, "errors": 0},
        ):
            with self.subTest(change=change):
                report = self.report_for(
                    lambda d, c=change: healthy_projection(d, **c)
                )
                self.assertBlocks(report, "PROJECTION_EVIDENCE_INCONSISTENT")
        report = self.report_for(
            lambda d: healthy_projection(
                d, requests=21, successfulSamples=20, errors=1
            )
        )
        self.assertBlocks(report, "PROJECTION_ERRORS_PRESENT")
        self.assertNotIn("PROJECTION_EVIDENCE_INCONSISTENT", report["blockers"])

    def test_unknown_booleans_and_missing_evidence(self):
        for key, value in (
            ("healthy", False),
            ("healthy", 1),
            ("healthy", "true"),
            ("complete", False),
            ("complete", None),
            ("verifiedIdle", True),
            ("verifiedIdle", 0),
        ):
            with self.subTest(key=key, value=value):
                report = self.report_for(
                    lambda d, k=key, v=value: healthy_projection(d, **{k: v})
                )
                self.assertBlocks(report, "PROJECTION_EVIDENCE_UNKNOWN")

        required = (
            "schema",
            "status",
            "at",
            "windowMs",
            "samples",
            "p95",
            "errors",
            "oom",
            "drain",
            "source",
            "scope",
            "policyDigest",
            "queue",
            "active",
        )
        for key in required:
            with self.subTest(missing=key):
                projection_fn = lambda d, k=key: {
                    a: b for a, b in healthy_projection(d).items() if a != k
                }
                report = self.report_for(projection_fn)
                self.assertTrue(report["blockers"])

        for key in ("requests", "successfulSamples", "queued", "ready", "running", "unresolved"):
            for bad in (-1, True, 1.0, "0", None):
                with self.subTest(key=key, bad=bad):
                    report = self.report_for(
                        lambda d, k=key, b=bad: healthy_projection(d, **{k: b})
                    )
                    self.assertBlocks(report, "PROJECTION_EVIDENCE_UNKNOWN")

    def test_samples_and_latency(self):
        self.assertBlocks(self.report_for(lambda d: healthy_projection(d, samples=19)), "PROJECTION_SAMPLES_INSUFFICIENT")
        for bad in (20.0, True, "20", None):
            with self.subTest(samples=bad):
                report = self.report_for(lambda d: healthy_projection(d, samples=bad))
                self.assertBlocks(report, "PROJECTION_EVIDENCE_UNKNOWN")
        # Policy floor above 20 is honored.
        report = self.report_for(
            lambda d: healthy_projection(d, samples=24),
            probe={"minSamples": 25},
        )
        self.assertBlocks(report, "PROJECTION_SAMPLES_INSUFFICIENT")

        for p95, code in (
            (0, "PROJECTION_LATENCY_INVALID"),
            (-1, "PROJECTION_LATENCY_INVALID"),
            (301, "PROJECTION_LATENCY_EXCEEDED"),
            (None, "PROJECTION_EVIDENCE_UNKNOWN"),
            (True, "PROJECTION_EVIDENCE_UNKNOWN"),
            ("100", "PROJECTION_EVIDENCE_UNKNOWN"),
        ):
            with self.subTest(p95=p95):
                report = self.report_for(lambda d, p=p95: healthy_projection(d, p95=p))
                self.assertBlocks(report, code)
        report = self.report_for(lambda d: healthy_projection(d, p95=300))
        self.assertClean(report)

    def test_idle_evidence_missing_and_invalid_values(self):
        policy = make_policy(probe={"allowVerifiedIdle": True})
        raw = json.dumps(policy, sort_keys=True, separators=(",", ":")).encode()
        digest = hashlib.sha256(raw).hexdigest()

        def idle_report(value):
            return self.fixture(raw_policy=raw, projection=value).report()

        missing_keys = (
            "verifiedIdle",
            "complete",
            "healthy",
            "requests",
            "successfulSamples",
            "queued",
            "ready",
            "running",
            "unresolved",
            "p95",
            "errorRatePct",
        )
        for key in missing_keys:
            with self.subTest(missing=key):
                value = idle_projection(digest)
                del value[key]
                self.assertBlocks(idle_report(value), "PROJECTION_EVIDENCE_UNKNOWN")

        nonzero = (
            ("samples", 1),
            ("requests", 1),
            ("successfulSamples", 1),
            ("queued", 1),
            ("ready", 1),
            ("running", 1),
            ("unresolved", 1),
            ("p95", 100),
            ("errorRatePct", 0),
            ("verifiedIdle", False),
            ("complete", False),
            ("healthy", False),
        )
        for key, value in nonzero:
            with self.subTest(key=key, value=value):
                report = idle_report(idle_projection(digest, **{key: value}))
                self.assertTrue(report["blockers"])
                self.assertTrue(
                    {
                        "PROJECTION_IDLE_EVIDENCE_INVALID",
                        "PROJECTION_QUEUE_ACTIVE",
                        "PROJECTION_UNRESOLVED_WORK",
                    }
                    & set(report["blockers"]),
                    report["blockers"],
                )

        for key in ("verifiedIdle", "complete", "healthy"):
            with self.subTest(bool_type=key):
                report = idle_report(idle_projection(digest, **{key: 1}))
                self.assertBlocks(report, "PROJECTION_EVIDENCE_UNKNOWN")

        for key in ("queued", "ready", "running"):
            report = idle_report(idle_projection(digest, **{key: 1}))
            self.assertBlocks(report, "PROJECTION_QUEUE_ACTIVE")

        report = idle_report(idle_projection(digest, unresolved=1))
        self.assertBlocks(report, "PROJECTION_UNRESOLVED_WORK")

        report = idle_report(idle_projection(digest, errors=1))
        self.assertBlocks(report, "PROJECTION_ERRORS_PRESENT")
        report = idle_report(idle_projection(digest, oom=1))
        self.assertBlocks(report, "PROJECTION_OOM_PRESENT")

    def test_projection_optional_reserves_missing(self):
        raw = json.dumps(make_policy(), sort_keys=True, separators=(",", ":")).encode()
        digest = hashlib.sha256(raw).hexdigest()
        for key, value in (
            ("ramReserve", None),
            ("ramReserve", 0),
            ("ramReserve", True),
            ("ramReserve", "512"),
            ("deviceReserves", {}),
            ("deviceReserves", {"GPU-a": None}),
            ("deviceReserves", [{"reserve": 0, "peak": 1}]),
            ("reserves", {}),
            ("reserves", {"ram": 0}),
            ("reserves", [1, 0]),
        ):
            with self.subTest(key=key, value=value):
                projection = healthy_projection(digest, **{key: value})
                report = self.fixture(raw_policy=raw, projection=projection).report()
                self.assertBlocks(report, "PROJECTION_RESERVE_MISSING")


class FixedCodeHygiene(BaseCase):
    def test_every_emitted_code_is_fixed_and_no_raw_message(self):
        f = self.fixture(projection=healthy_projection("f" * 64, status="bad", p95="bad", at=NOW + 5))
        report = f.report()
        self.assertTrue(set(report["blockers"]) <= ar.CODES)
        text = json.dumps(report, sort_keys=True)
        self.assertNotIn("bad", text)
        self.assertNotIn("SRC-SENTINEL", text)
        self.assertNotIn("PASS", text)

    def test_new_code_is_not_silently_accepted(self):
        blockers = set()
        with self.assertRaises(AssertionError):
            ar._add(blockers, "NOT_A_FIXED_CODE")


if __name__ == "__main__":
    unittest.main(verbosity=2)
