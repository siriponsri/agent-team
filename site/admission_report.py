"""Read-only readiness blocker summary for the DR admission inputs.

This tool only inspects an explicitly supplied DR policy file and an explicitly
supplied QA projection/signal file.  It never reads the default fleet paths,
never talks to a host or service, and never grants or reports admission.
The JSON output contains only fixed keys and fixed blocker codes.
"""

import argparse
import errno
import hashlib
import json
import math
import os
import stat
import sys
import time
from pathlib import Path

MAX_INPUT_BYTES = 262144
MAX_SAFE_INT = 2**53 - 1
SCOPE_KEYS = ("source", "kind", "model", "build", "revision", "uuid")

POLICY_CODES = {
    "POLICY_MISSING",
    "POLICY_PERMISSION",
    "POLICY_NOT_REGULAR",
    "POLICY_TOO_LARGE",
    "POLICY_INVALID_JSON",
    "POLICY_DUPLICATE_FIELD",
    "POLICY_INVALID_NUMBER",
    "POLICY_INVALID_SHAPE",
    "POLICY_MAINTENANCE_HOLD",
    "POLICY_MAX_PSI_INVALID",
    "POLICY_PROBE_INVALID",
    "POLICY_WINDOW_INVALID",
    "POLICY_MIN_SAMPLES_INVALID",
    "POLICY_MAX_AGE_INVALID",
    "POLICY_MAX_QA_INVALID",
    "POLICY_SCOPE_INVALID",
    "POLICY_INGRESS_INVALID",
    "POLICY_RESERVE_MISSING",
    "POLICY_IDLE_NOT_ALLOWED",
}

PROJECTION_CODES = {
    "PROJECTION_MISSING",
    "PROJECTION_PERMISSION",
    "PROJECTION_NOT_REGULAR",
    "PROJECTION_TOO_LARGE",
    "PROJECTION_INVALID_JSON",
    "PROJECTION_DUPLICATE_FIELD",
    "PROJECTION_INVALID_NUMBER",
    "PROJECTION_INVALID_SHAPE",
    "PROJECTION_SCHEMA_INVALID",
    "PROJECTION_WINDOW_INVALID",
    "PROJECTION_EVIDENCE_UNKNOWN",
    "PROJECTION_DRAIN_HOLD",
    "PROJECTION_SCOPE_MISMATCH",
    "PROJECTION_POLICY_MISMATCH",
    "PROJECTION_STALE",
    "PROJECTION_FUTURE_TIMESTAMP",
    "PROJECTION_QUEUE_ACTIVE",
    "PROJECTION_UNRESOLVED_WORK",
    "PROJECTION_ERRORS_PRESENT",
    "PROJECTION_OOM_PRESENT",
    "PROJECTION_ERROR_RATE_NONZERO",
    "PROJECTION_EVIDENCE_INCONSISTENT",
    "PROJECTION_SAMPLES_INSUFFICIENT",
    "PROJECTION_LATENCY_INVALID",
    "PROJECTION_LATENCY_EXCEEDED",
    "PROJECTION_IDLE_EVIDENCE_INVALID",
    "PROJECTION_RESERVE_MISSING",
}

CODES = POLICY_CODES | PROJECTION_CODES


class _ReadProblem(Exception):
    def __init__(self, code):
        super().__init__(code)
        self.code = code


class _DuplicateField(Exception):
    pass


class _NonFiniteNumber(Exception):
    pass


def _add(blockers, code):
    if code not in CODES:
        raise AssertionError("unknown blocker code")
    blockers.add(code)


def _is_safe_int(value, nonnegative=False):
    if type(value) is not int or not -(2**53) <= value <= MAX_SAFE_INT:
        return False
    return not nonnegative or value >= 0


def _is_number(value):
    if type(value) is int:
        return True
    return type(value) is float and math.isfinite(value)


def _positive_number(value):
    return _is_number(value) and value > 0


def _read_input(path, prefix, blockers):
    try:
        st = os.lstat(path)
    except FileNotFoundError:
        _add(blockers, prefix + "_MISSING")
        return None
    except PermissionError:
        _add(blockers, prefix + "_PERMISSION")
        return None
    except OSError as exc:
        if exc.errno in (errno.ENOENT, errno.ENOTDIR):
            _add(blockers, prefix + "_MISSING")
        elif exc.errno in (errno.EACCES, errno.EPERM):
            _add(blockers, prefix + "_PERMISSION")
        else:
            _add(blockers, prefix + "_PERMISSION")
        return None

    if stat.S_ISLNK(st.st_mode):
        _add(blockers, prefix + "_PERMISSION")
        return None
    if not stat.S_ISREG(st.st_mode):
        _add(blockers, prefix + "_NOT_REGULAR")
        return None
    if os.name == "posix":
        if st.st_mode & 0o022 or not (st.st_mode & 0o444):
            _add(blockers, prefix + "_PERMISSION")
            return None

    flags = os.O_RDONLY | getattr(os, "O_BINARY", 0) | getattr(os, "O_NOFOLLOW", 0)
    try:
        fd = os.open(os.fspath(path), flags)
    except FileNotFoundError:
        _add(blockers, prefix + "_MISSING")
        return None
    except PermissionError:
        _add(blockers, prefix + "_PERMISSION")
        return None
    except OSError as exc:
        if exc.errno in (errno.ENOENT, errno.ENOTDIR):
            _add(blockers, prefix + "_MISSING")
        elif exc.errno == errno.EISDIR:
            _add(blockers, prefix + "_NOT_REGULAR")
        else:
            _add(blockers, prefix + "_PERMISSION")
        return None

    try:
        opened = os.fstat(fd)
        if not stat.S_ISREG(opened.st_mode):
            _add(blockers, prefix + "_NOT_REGULAR")
            return None
        if (opened.st_dev, opened.st_ino) != (st.st_dev, st.st_ino):
            _add(blockers, prefix + "_PERMISSION")
            return None
        chunks = []
        total = 0
        while total <= MAX_INPUT_BYTES:
            piece = os.read(fd, min(65536, MAX_INPUT_BYTES + 1 - total))
            if not piece:
                break
            chunks.append(piece)
            total += len(piece)
    except PermissionError:
        _add(blockers, prefix + "_PERMISSION")
        return None
    except OSError:
        _add(blockers, prefix + "_PERMISSION")
        return None
    finally:
        os.close(fd)

    raw = b"".join(chunks)
    if len(raw) > MAX_INPUT_BYTES:
        _add(blockers, prefix + "_TOO_LARGE")
        return None
    return raw


def _duplicate_hook(pairs):
    result = {}
    for key, value in pairs:
        if key in result:
            raise _DuplicateField()
        result[key] = value
    return result


def _bad_constant(_text):
    raise _NonFiniteNumber()


def _parse_float(text):
    try:
        value = float(text)
    except (OverflowError, ValueError):
        raise _NonFiniteNumber()
    if not math.isfinite(value):
        raise _NonFiniteNumber()
    return value


def _parse_json(raw, prefix, blockers):
    try:
        text = raw.decode("utf-8")
    except UnicodeDecodeError:
        _add(blockers, prefix + "_INVALID_JSON")
        return None
    try:
        value = json.loads(
            text,
            object_pairs_hook=_duplicate_hook,
            parse_constant=_bad_constant,
            parse_float=_parse_float,
        )
    except _DuplicateField:
        _add(blockers, prefix + "_DUPLICATE_FIELD")
        return None
    except _NonFiniteNumber:
        _add(blockers, prefix + "_INVALID_NUMBER")
        return None
    except (json.JSONDecodeError, ValueError, RecursionError):
        _add(blockers, prefix + "_INVALID_JSON")
        return None
    if not isinstance(value, dict):
        _add(blockers, prefix + "_INVALID_SHAPE")
        return None
    return value


def _valid_scope(value):
    if not isinstance(value, dict) or set(value) != set(SCOPE_KEYS):
        return False
    return all(
        isinstance(value[key], str) and bool(value[key].strip()) for key in SCOPE_KEYS
    )


def _reserve_value_ok(value):
    if _positive_number(value):
        return True
    if isinstance(value, dict):
        return bool(value) and all(_reserve_value_ok(item) for item in value.values())
    if isinstance(value, list):
        if not value:
            return False
        for item in value:
            if _positive_number(item):
                continue
            if (
                isinstance(item, dict)
                and _positive_number(item.get("reserve"))
                and (
                    "peak" not in item
                    or _positive_number(item.get("peak"))
                )
            ):
                continue
            return False
        return True
    return False


def _check_optional_reserves(mapping, prefix, blockers):
    if not isinstance(mapping, dict):
        return
    for key in ("ramReserve", "deviceReserves", "reserves"):
        if key in mapping and not _reserve_value_ok(mapping[key]):
            _add(blockers, prefix + "_RESERVE_MISSING")


def _check_policy(policy, digest, blockers):
    context = {
        "digest": digest,
        "scope": None,
        "source": None,
        "allow_idle": None,
        "max_qa": None,
        "min_samples": None,
        "max_age": None,
        "window": None,
    }
    if not isinstance(policy, dict):
        return context

    _check_optional_reserves(policy, "POLICY", blockers)
    probe = policy.get("probe")
    _check_optional_reserves(probe, "POLICY", blockers)

    if type(policy.get("maintenanceHold")) is not bool or policy.get("maintenanceHold") is not False:
        _add(blockers, "POLICY_MAINTENANCE_HOLD")

    max_psi = policy.get("maxPsi")
    if not _is_number(max_psi) or not (0 <= max_psi <= 100):
        _add(blockers, "POLICY_MAX_PSI_INVALID")

    if not isinstance(probe, dict):
        _add(blockers, "POLICY_PROBE_INVALID")
        _add(blockers, "POLICY_SCOPE_INVALID")
        _add(blockers, "POLICY_WINDOW_INVALID")
        _add(blockers, "POLICY_MIN_SAMPLES_INVALID")
        _add(blockers, "POLICY_MAX_AGE_INVALID")
        _add(blockers, "POLICY_MAX_QA_INVALID")
    else:
        allow_idle = probe.get("allowVerifiedIdle")
        if type(allow_idle) is not bool:
            _add(blockers, "POLICY_PROBE_INVALID")
            allow_idle = None
        context["allow_idle"] = allow_idle

        window = probe.get("windowMs")
        if not _is_safe_int(window) or window != 300000:
            _add(blockers, "POLICY_WINDOW_INVALID")
        else:
            context["window"] = window

        min_samples = probe.get("minSamples")
        if not _is_safe_int(min_samples, nonnegative=True) or min_samples < 20:
            _add(blockers, "POLICY_MIN_SAMPLES_INVALID")
        else:
            context["min_samples"] = min_samples

        max_age = probe.get("maxAgeMs")
        if not _is_safe_int(max_age, nonnegative=True) or max_age <= 0:
            _add(blockers, "POLICY_MAX_AGE_INVALID")
        else:
            context["max_age"] = max_age

        max_qa = probe.get("maxQAms")
        if not _positive_number(max_qa):
            _add(blockers, "POLICY_MAX_QA_INVALID")
        else:
            context["max_qa"] = max_qa

        scope = probe.get("scope")
        if not _valid_scope(scope):
            _add(blockers, "POLICY_SCOPE_INVALID")
        else:
            context["scope"] = scope
            context["source"] = scope["source"]

    ingress = policy.get("ingress")
    ingress_ok = isinstance(ingress, dict)
    if ingress_ok:
        if ingress.get("exclusive") is not True:
            ingress_ok = False
        for key in ("service", "unit"):
            if not isinstance(ingress.get(key), str) or not ingress[key].strip():
                ingress_ok = False
        instance = ingress.get("instance")
        if not (
            isinstance(instance, list)
            and len(instance) == 3
            and all(_is_safe_int(part, nonnegative=True) for part in instance)
        ):
            ingress_ok = False
    if not ingress_ok:
        _add(blockers, "POLICY_INGRESS_INVALID")

    return context


def _check_projection(projection, policy, now, blockers):
    if not isinstance(projection, dict):
        return

    _check_optional_reserves(projection, "PROJECTION", blockers)

    if projection.get("schema") != "dr-qa/v1":
        _add(blockers, "PROJECTION_SCHEMA_INVALID")

    if not _is_safe_int(projection.get("windowMs")) or projection.get("windowMs") != 300000:
        _add(blockers, "PROJECTION_WINDOW_INVALID")

    status = projection.get("status")
    if status not in ("healthy", "verified-idle"):
        _add(blockers, "PROJECTION_EVIDENCE_UNKNOWN")
        status = None
    idle = status == "verified-idle"

    drain = projection.get("drain")
    if type(drain) is not bool:
        _add(blockers, "PROJECTION_EVIDENCE_UNKNOWN")
    elif drain is True:
        _add(blockers, "PROJECTION_DRAIN_HOLD")

    policy_scope = policy.get("scope")
    if not isinstance(policy_scope, dict) or not _valid_scope(policy_scope):
        policy_scope = None

    scope = projection.get("scope")
    if not isinstance(scope, dict):
        _add(blockers, "PROJECTION_SCOPE_MISMATCH")
    elif policy_scope is not None:
        if scope != policy_scope:
            _add(blockers, "PROJECTION_SCOPE_MISMATCH")
    elif not _valid_scope(scope):
        _add(blockers, "PROJECTION_SCOPE_MISMATCH")

    if policy_scope is not None:
        for key in SCOPE_KEYS:
            if key in projection and projection[key] != policy_scope[key]:
                _add(blockers, "PROJECTION_SCOPE_MISMATCH")

    policy_source = policy.get("source")
    if "source" not in projection:
        _add(blockers, "PROJECTION_EVIDENCE_UNKNOWN")
    else:
        source = projection.get("source")
        if not isinstance(source, str) or not source.strip():
            _add(blockers, "PROJECTION_EVIDENCE_UNKNOWN")
        elif policy_source is not None and source != policy_source:
            _add(blockers, "PROJECTION_SCOPE_MISMATCH")

    policy_digest = projection.get("policyDigest")
    digest_text_ok = (
        isinstance(policy_digest, str)
        and len(policy_digest) == 64
        and all(ch in "0123456789abcdef" for ch in policy_digest)
    )
    if not digest_text_ok:
        _add(blockers, "PROJECTION_EVIDENCE_UNKNOWN")
    if isinstance(policy_digest, str) and policy.get("digest") is not None:
        if policy_digest != policy["digest"]:
            _add(blockers, "PROJECTION_POLICY_MISMATCH")

    at = projection.get("at")
    at_ok = _is_safe_int(at, nonnegative=True)
    if not at_ok:
        _add(blockers, "PROJECTION_EVIDENCE_UNKNOWN")
    else:
        max_age = policy.get("max_age")
        if not _is_safe_int(max_age, nonnegative=True) or max_age <= 0:
            max_age = 10000
        threshold = min(3000 if idle else 10000, max_age)
        if at > now:
            _add(blockers, "PROJECTION_FUTURE_TIMESTAMP")
        elif now - at > threshold:
            _add(blockers, "PROJECTION_STALE")

    counts = {}
    for key in ("samples", "errors", "oom", "queue", "active"):
        if key not in projection:
            _add(blockers, "PROJECTION_EVIDENCE_UNKNOWN")
            counts[key] = None
            continue
        value = projection.get(key)
        if not _is_safe_int(value, nonnegative=True):
            _add(blockers, "PROJECTION_EVIDENCE_UNKNOWN")
            counts[key] = None
            continue
        counts[key] = value

    if counts["queue"] is not None and counts["queue"] > 0:
        _add(blockers, "PROJECTION_QUEUE_ACTIVE")
    if counts["active"] is not None and counts["active"] > 0:
        _add(blockers, "PROJECTION_QUEUE_ACTIVE")
    if counts["errors"] is not None and counts["errors"] > 0:
        _add(blockers, "PROJECTION_ERRORS_PRESENT")
    if counts["oom"] is not None and counts["oom"] > 0:
        _add(blockers, "PROJECTION_OOM_PRESENT")

    optional_counts = {}
    for key in ("requests", "successfulSamples", "queued", "ready", "running", "unresolved"):
        if key not in projection:
            optional_counts[key] = None
            if idle:
                _add(blockers, "PROJECTION_EVIDENCE_UNKNOWN")
            continue
        value = projection.get(key)
        if not _is_safe_int(value, nonnegative=True):
            _add(blockers, "PROJECTION_EVIDENCE_UNKNOWN")
            optional_counts[key] = None
            continue
        optional_counts[key] = value
        if value > 0:
            if key == "unresolved":
                _add(blockers, "PROJECTION_UNRESOLVED_WORK")
            elif key in ("queued", "ready", "running"):
                _add(blockers, "PROJECTION_QUEUE_ACTIVE")
            elif idle:
                _add(blockers, "PROJECTION_IDLE_EVIDENCE_INVALID")

    if idle:
        if counts["samples"] is not None and counts["samples"] != 0:
            _add(blockers, "PROJECTION_IDLE_EVIDENCE_INVALID")
        for key in ("healthy", "complete", "verifiedIdle"):
            if key not in projection:
                _add(blockers, "PROJECTION_EVIDENCE_UNKNOWN")
                continue
            value = projection.get(key)
            if type(value) is not bool:
                _add(blockers, "PROJECTION_EVIDENCE_UNKNOWN")
            elif value is not True:
                _add(blockers, "PROJECTION_IDLE_EVIDENCE_INVALID")
        if "p95" not in projection:
            _add(blockers, "PROJECTION_EVIDENCE_UNKNOWN")
        elif projection.get("p95") is not None:
            _add(blockers, "PROJECTION_IDLE_EVIDENCE_INVALID")
        if "errorRatePct" not in projection:
            _add(blockers, "PROJECTION_EVIDENCE_UNKNOWN")
        elif projection.get("errorRatePct") is not None:
            _add(blockers, "PROJECTION_IDLE_EVIDENCE_INVALID")
        if policy.get("allow_idle") is not True:
            _add(blockers, "POLICY_IDLE_NOT_ALLOWED")
    else:
        for key in ("healthy", "complete", "verifiedIdle"):
            if key not in projection:
                continue
            value = projection.get(key)
            if type(value) is not bool:
                _add(blockers, "PROJECTION_EVIDENCE_UNKNOWN")
            elif key == "verifiedIdle":
                if value is not False:
                    _add(blockers, "PROJECTION_EVIDENCE_UNKNOWN")
            elif value is not True:
                _add(blockers, "PROJECTION_EVIDENCE_UNKNOWN")

        min_samples = policy.get("min_samples")
        floor = max(20, min_samples) if _is_safe_int(min_samples, nonnegative=True) else 20
        if counts["samples"] is not None and counts["samples"] < floor:
            _add(blockers, "PROJECTION_SAMPLES_INSUFFICIENT")

        if "p95" not in projection:
            _add(blockers, "PROJECTION_EVIDENCE_UNKNOWN")
        else:
            p95 = projection.get("p95")
            if not _is_number(p95):
                _add(blockers, "PROJECTION_EVIDENCE_UNKNOWN")
            elif p95 <= 0:
                _add(blockers, "PROJECTION_LATENCY_INVALID")
            else:
                max_qa = policy.get("max_qa")
                if _positive_number(max_qa) and p95 > max_qa:
                    _add(blockers, "PROJECTION_LATENCY_EXCEEDED")

        if "errorRatePct" in projection:
            rate = projection.get("errorRatePct")
            if not _is_number(rate):
                _add(blockers, "PROJECTION_EVIDENCE_UNKNOWN")
            elif rate != 0:
                _add(blockers, "PROJECTION_ERROR_RATE_NONZERO")

        requests = optional_counts["requests"]
        successes = optional_counts["successfulSamples"]
        if successes is not None and counts["samples"] is not None:
            if successes != counts["samples"]:
                _add(blockers, "PROJECTION_EVIDENCE_INCONSISTENT")
        if requests is not None and successes is not None:
            errors = counts["errors"] if counts["errors"] is not None else 0
            if requests != successes + errors:
                _add(blockers, "PROJECTION_EVIDENCE_INCONSISTENT")
        elif requests is not None and counts["samples"] is not None:
            errors = counts["errors"] if counts["errors"] is not None else 0
            if requests != counts["samples"] + errors:
                _add(blockers, "PROJECTION_EVIDENCE_INCONSISTENT")


def build_report(policy_path, projection_path, now_ms=None):
    blockers = set()
    if now_ms is None:
        now_ms = time.time_ns() // 1_000_000
    if not _is_safe_int(now_ms, nonnegative=True):
        raise ValueError("now_ms must be a non-negative safe integer")

    policy_raw = _read_input(policy_path, "POLICY", blockers)
    projection_raw = _read_input(projection_path, "PROJECTION", blockers)

    policy_obj = None
    digest = None
    if policy_raw is not None:
        digest = hashlib.sha256(policy_raw).hexdigest()
        policy_obj = _parse_json(policy_raw, "POLICY", blockers)

    policy_context = _check_policy(policy_obj, digest, blockers) if policy_obj is not None else {
        "digest": digest,
        "scope": None,
        "source": None,
        "allow_idle": None,
        "max_qa": None,
        "min_samples": None,
        "max_age": None,
        "window": None,
    }

    projection_obj = None
    if projection_raw is not None:
        projection_obj = _parse_json(projection_raw, "PROJECTION", blockers)

    if projection_obj is not None:
        _check_projection(projection_obj, policy_context, now_ms, blockers)

    return {
        "report": "READINESS_BLOCKERS",
        "admission": "NOT_EVALUATED",
        "authority": False,
        "blocked": bool(blockers),
        "blockers": sorted(blockers),
    }


def main(argv=None):
    parser = argparse.ArgumentParser(
        description="Read-only DR admission readiness blocker summary; never grants admission."
    )
    parser.add_argument("--policy", required=True, type=Path)
    parser.add_argument("--projection", required=True, type=Path)
    parser.add_argument("--now-ms", type=int, default=None)
    args = parser.parse_args(argv)
    try:
        report = build_report(args.policy, args.projection, args.now_ms)
    except ValueError:
        parser.error("--now-ms must be a non-negative safe integer")
    print(json.dumps(report, sort_keys=True, separators=(",", ":")))
    return 1 if report["blockers"] else 0


if __name__ == "__main__":
    sys.exit(main())
