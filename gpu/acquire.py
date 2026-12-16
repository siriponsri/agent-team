"""QML acquisition. Real network transport is available only after host binding."""

from http.client import IncompleteRead

import argparse
import contextlib
import hashlib
import json
import os
import re
import signal
import stat
import subprocess
import sys
import tempfile
import time
import urllib.request as http
import urllib.error as err
from pathlib import Path
from urllib.parse import urlsplit

HERE = Path(__file__).resolve().parent
ROOT = Path("/data/agent-team/models")
ENGINE = "1e9833634c24256df310081363d95835989b54fe"


def require(ok, code):
    if not ok:
        raise ValueError(code)


def sha(b):
    return hashlib.sha256(b).hexdigest()


def encode(v):
    return json.dumps(v, separators=(",", ":"), ensure_ascii=False).encode()


def read(p):
    return json.loads(p.read_bytes())


def digest(p):
    with p.open("rb") as f:
        return hashlib.file_digest(f, "sha256").hexdigest()


def validate(files, vision):
    require(files and sum(f["vision"] for f in files) == int(vision), "PROJECTOR")
    seen = set()
    groups = {}
    for f in files:
        path = f["path"]
        require(
            re.fullmatch(
                r"(?:[A-Za-z0-9_-]+/)*[A-Za-z0-9_-][A-Za-z0-9_.-]*\.gguf", path
            )
            and path not in seen,
            "UNSAFE_PATH",
        )
        seen.add(path)
        require(
            re.fullmatch("[0-9a-f]{64}", f["sha256"])
            and type(f["bytes"]) is int
            and f["bytes"] > 0,
            "INVALID_PIN",
        )
        m = re.fullmatch(r"(.+)-(\d{5})-of-(\d{5})\.gguf", path)
        if m:
            groups.setdefault((m[1], int(m[3])), []).append(int(m[2]))
    require(
        any(not f["vision"] for f in files)
        and all(sorted(v) == list(range(1, k[1] + 1)) for k, v in groups.items()),
        "MISSING_SHARD",
    )


def plan(model, vision=False):
    row = next((r for r in read(HERE / "models.lock.json") if r["id"] == model), None)
    require(
        row and row["license"] == row["baseLicense"] == "apache-2.0",
        "LICENSE_OR_MODEL_NOT_ELIGIBLE",
    )
    for k in ("revision", "baseRevision"):
        require(re.fullmatch("[0-9a-f]{40}", row[k]), "REVISION")
    for k in ("base", "repo"):
        require(re.fullmatch("[A-Za-z0-9_-]+/[A-Za-z0-9_.-]+", row[k]), "REPOSITORY")
    files = [f for f in row["files"] if vision or not f["vision"]]
    validate(files, vision)
    return dict(
        model=model,
        vision=vision,
        manifest=sha(encode(dict(row=row, vision=vision))),
        bytes=sum(f["bytes"] for f in files),
        files=files,
        repo=row["repo"],
        revision=row["revision"],
        base=row["base"],
        baseRevision=row["baseRevision"],
        license=row["license"],
        engine=ENGINE,
    )


def manifest(source):
    require(re.fullmatch("[0-9a-f]{64}", source), "TREE_DIGEST")
    rows = read(HERE / "selection.json")["eligible"]
    artifacts = []
    for i, p in enumerate(rows):
        if p["vision"]:
            continue
        expected = plan(p["model"])
        require(
            all(p[k] == v for k, v in expected.items()) and p["metadata_verified"],
            "SELECTION_DRIFT",
        )
        for f in p["files"]:
            artifacts.append(
                dict(
                    artifact_id=p["model"],
                    role="PRIMARY" if not i else "FALLBACK",
                    repo=p["repo"],
                    immutable_revision=p["revision"],
                    filename=f["path"],
                    resolved_url="https://huggingface.co/"
                    + p["repo"]
                    + "/resolve/"
                    + p["revision"]
                    + "/"
                    + f["path"],
                    bytes=f["bytes"],
                    sha256=f["sha256"],
                    metadata_evidence_ref="gpu/selection.json#/eligible/" + str(i),
                    license_review_ref="gpu/ACQUISITION.md",
                    runtime_family="llama.cpp@" + ENGINE,
                    parser_family=p["parser"],
                    dependent_artifact_ids=[],
                )
            )
    return dict(
        schema_version=1,
        record_kind="RESOLVED_METADATA_PLAN",
        site_id="qml",
        source_tree_sha256=source,
        state="METADATA_RESOLVED",
        payload_policy="QML_ONLY",
        selected_model_profiles=[a["artifact_id"] for a in artifacts],
        artifacts=artifacts,
        expected_total_bytes=sum(a["bytes"] for a in artifacts),
        weights_downloaded_in_work=False,
        runtime_qualified_in_work=False,
        notes=[
            "Selected text-only primary and fallback. Byte, operator, task and QA qualification remain QML-only."
        ],
    )


def metadata(p):
    for key, rev in [("repo", "revision"), ("base", "baseRevision")]:
        url = (
            "https://huggingface.co/api/models/"
            + p[key]
            + "/revision/"
            + p[rev]
            + "?blobs=true"
        )
        with http.build_opener(NoRedirect()).open(url, timeout=30) as r:
            require(r.headers.get_content_type() == "application/json", "METADATA_TYPE")
            d = json.loads(r.read(4000000))
        require(
            d["sha"] == p[rev]
            and d["id"] == p[key]
            and d["cardData"]["license"] == p["license"],
            "UPSTREAM_DRIFT",
        )
        if key == "repo":
            require(
                any(
                    x["manifest"] == p["manifest"]
                    and x["architecture"] == d["gguf"]["architecture"]
                    for x in read(HERE / "selection.json")["eligible"]
                ),
                "ENGINE_ARCH",
            )
            for f in p["files"]:
                x = next((s for s in d["siblings"] if s["rfilename"] == f["path"]), {})
                require(
                    x.get("size") == f["bytes"]
                    and x.get("lfs", {}).get("sha256") == f["sha256"],
                    "UPSTREAM_PIN",
                )
    return dict(
        manifest=p["manifest"],
        metadata_verified=True,
        bytes_verified=False,
        runtime_qualified=False,
        task_qualified=False,
    )


class NoRedirect(http.HTTPRedirectHandler):
    def redirect_request(self, *a):
        raise ValueError("METADATA_REDIRECT")


class SafeRedirect(http.HTTPRedirectHandler):
    def redirect_request(self, req, fp, code, msg, headers, newurl):
        u = urlsplit(newurl)
        require(
            u.scheme == "https"
            and u.port in (None, 443)
            and not u.username
            and u.hostname
            and (
                u.hostname == "huggingface.co"
                or u.hostname.endswith((".hf.co", ".huggingface.co"))
            ),
            "REDIRECT_DENIED",
        )
        return super().redirect_request(req, fp, code, msg, headers, newurl)


def enrollment(a, p):
    require(sys.platform == "linux" and os.geteuid() == 0, "QML_ONLY")
    install = ROOT.parent / "install.json"
    for path in (Path("/data"), ROOT.parent, install):
        s = path.lstat()
        require(
            s.st_uid == 0 and not s.st_mode & 0o022 and not path.is_symlink(),
            "UNTRUSTED_INSTALL",
        )
    v = read(install)

    def output(*args):
        return subprocess.check_output(args, text=True).strip()

    require(
        v["site_id"] == "qml" and v["admin_uid"] == 0 and v["models_root"] == str(ROOT),
        "SITE",
    )
    require(
        v["machine_sha256"] == sha(Path("/etc/machine-id").read_bytes().strip())
        and v["ssh_fingerprint"]
        == output(
            "/usr/bin/ssh-keygen", "-lf", "/etc/ssh/ssh_host_ed25519_key.pub"
        ).split()[1],
        "IDENTITY",
    )
    require(
        v["mount_uuid"]
        and v["mount_uuid"]
        == output("/usr/bin/findmnt", "-n", "-o", "UUID", "-T", "/data")
        and output("/usr/bin/findmnt", "-n", "-o", "TARGET", "-T", "/data") == "/data",
        "MOUNT",
    )
    for key in ("plan", "release"):
        require(
            re.fullmatch("[a-f0-9]{64}", v[key]) and getattr(a, key) == v[key],
            "STALE_PLAN",
        )
    require(
        p["model"] in v["models"]
        and (not p["vision"] or p["model"] in v.get("vision_models", []))
        and v["reserve_bytes"] >= 0,
        "MODEL_SCOPE",
    )
    return v


def mkdir(path, anchor):
    for item in path.relative_to(anchor).parts:
        anchor = anchor / item
        anchor.mkdir(mode=0o700, exist_ok=True)
        s = anchor.lstat()
        require(
            stat.S_ISDIR(s.st_mode)
            and s.st_uid == os.geteuid()
            and not s.st_mode & 0o022
            and s.st_dev == anchor.parent.stat().st_dev
            and not anchor.is_mount(),
            "UNSAFE_DIRECTORY",
        )
        if sys.platform == "linux":
            with open("/proc/self/mountinfo") as mounts:
                require(
                    all(x.split()[4] != str(anchor) for x in mounts), "NESTED_MOUNT"
                )


def regular(p):
    if not os.path.lexists(p):
        return False
    s = p.lstat()
    require(
        stat.S_ISREG(s.st_mode)
        and s.st_nlink == 1
        and s.st_uid == os.geteuid()
        and not s.st_mode & 0o022,
        "UNSAFE_FILE",
    )
    return True


def syncdir(d):
    fd = os.open(d, os.O_RDONLY)
    try:
        os.fsync(fd)
    finally:
        os.close(fd)


def save(p, data):
    fd, tmp = tempfile.mkstemp(dir=p.parent)
    try:
        with os.fdopen(fd, "wb") as f:
            f.write(encode(data))
            f.flush()
            os.fsync(fd)
        os.replace(tmp, p)
        syncdir(p.parent)
    finally:
        Path(tmp).unlink(missing_ok=True)


@contextlib.contextmanager
def lock(p):
    import fcntl

    regular(p)
    with p.open("a") as f:
        fcntl.flock(f, fcntl.LOCK_EX | fcntl.LOCK_NB)
        yield


def stream(f, path, state, opener, progress):
    for attempt in range(4):
        n = path.stat().st_size if regular(path) else 0
        prior = read(state) if regular(state) else {}
        tag = prior.get("etag")
        if n == f["bytes"] and digest(path) == f["sha256"]:
            return
        if not (
            0 < n < f["bytes"]
            and prior.get("sha256") == f["sha256"]
            and tag
            and re.fullmatch(r'"[^"]+"', tag)
        ):
            path.unlink(missing_ok=True)
            n = 0
        try:
            with opener(f, {"Range": f"bytes={n}-", "If-Range": tag} if n else {}) as r:
                etag = r.headers.get("ETag")
                if r.status == 206:
                    if (
                        not n
                        or tag != etag
                        or r.headers.get("Content-Range")
                        != f"bytes {n}-{f['bytes'] - 1}/{f['bytes']}"
                    ):
                        path.unlink(missing_ok=True)
                        continue
                elif r.status == 200:
                    path.unlink(missing_ok=True)
                    n = 0
                else:
                    raise ValueError("HTTP_STATUS")
                require(
                    int(r.headers.get("Content-Length", f["bytes"] - n))
                    == f["bytes"] - n,
                    "LENGTH",
                )
                save(state, dict(sha256=f["sha256"], etag=etag))
                with path.open("ab" if n else "xb") as out:
                    last = time.monotonic()
                    while chunk := r.read(1024**2):
                        n += len(chunk)
                        require(n <= f["bytes"], "OVERFLOW")
                        out.write(chunk)
                        if time.monotonic() - last > 10:
                            progress(n)
                            last = time.monotonic()
                    out.flush()
                    os.fsync(out.fileno())
                if n == f["bytes"]:
                    if digest(path) != f["sha256"]:
                        path.unlink()
                        raise ValueError("BAD_HASH")
                    return
        except err.HTTPError as e:
            e.close()
            if e.code == 416:
                path.unlink(missing_ok=True)
            elif e.code not in (429, 500, 502, 503, 504):
                raise ValueError("HTTP_" + str(e.code)) from None
        except (err.URLError, ConnectionError, TimeoutError, IncompleteRead):
            pass
        time.sleep(0.2 * (2**attempt))
    raise ValueError("RETRIES_EXHAUSTED")


def acquire(root, p, opener, key, reserve, identity):
    files = p["files"]
    validate(files, p["vision"])
    d = p["manifest"]
    require(re.fullmatch("[0-9a-f]{64}", d), "MANIFEST")
    require(re.fullmatch("[a-zA-Z0-9_.:-]{1,256}", key), "KEY")
    objects = root / "objects"
    meta = root / "manifests"
    partial = root / ".partial"
    locks = root / ".locks"
    for directory in (objects, meta, partial, locks):
        mkdir(directory, root)
    binding = dict(key=sha(key.encode()), manifest=d, inputs=sha(encode(p)), **identity)
    journal = meta / (binding["key"] + ".request.json")
    receipt = meta / (d + ".json")

    def report(status, **data):
        save(
            meta / (binding["key"] + ".progress.json"),
            dict(**binding, status=status, time=time.time(), **data),
        )

    with lock(locks / "store"), lock(locks / d):
        if regular(journal):
            require(read(journal) == binding, "IDEMPOTENCY_CONFLICT")
        else:
            save(journal, binding)
        final = objects / d
        stage = partial / d
        report("STARTED")
        try:
            exists = os.path.lexists(final)
            directory = final if exists else stage
            if exists:
                require(final.is_dir() and not final.is_symlink(), "UNSAFE_FINAL")
            mkdir(directory, root)
            needed = 0
            for f in files:
                path = directory / f["path"]
                if exists:
                    require(
                        path.parent.resolve() == path.parent
                        and path.parent.stat().st_dev == root.stat().st_dev,
                        "ESCAPE",
                    )
                    if (
                        not regular(path)
                        or path.stat().st_size != f["bytes"]
                        or digest(path) != f["sha256"]
                    ):
                        receipt.unlink(missing_ok=True)
                        quarantine = root / ".quarantine"
                        mkdir(quarantine, root)
                        final.rename(quarantine / (d + "-" + str(time.time_ns())))
                        syncdir(objects)
                        raise ValueError("QUARANTINED")
                else:
                    mkdir(path.parent, root)
                    if (
                        not regular(path)
                        or path.stat().st_size != f["bytes"]
                        or digest(path) != f["sha256"]
                    ):
                        needed += f["bytes"]
            fs = os.statvfs(root)
            capacity = dict(
                free_bytes=fs.f_bavail * fs.f_frsize,
                free_inodes=fs.f_favail,
                reserve=reserve,
                additional=needed,
            )
            require(
                capacity["free_bytes"] >= reserve + needed + 1048576
                and fs.f_favail > len(files) * 2 + 10,
                "QUOTA",
            )
            if not exists:
                for f in files:
                    with lock(locks / f["sha256"]):
                        path = stage / f["path"]
                        state = partial / (f["sha256"] + ".resume.json")
                        stream(
                            f,
                            path,
                            state,
                            opener,
                            lambda n: report("TRANSFERRING", bytes=n, file=f["sha256"]),
                        )
                        require(
                            path.stat().st_size == f["bytes"]
                            and digest(path) == f["sha256"],
                            "FINAL_HASH",
                        )
                        path.chmod(0o444)
                        syncdir(path.parent)
                        state.unlink(missing_ok=True)
                require(
                    {
                        x.relative_to(stage).as_posix()
                        for x in stage.rglob("*")
                        if not x.is_dir()
                    }
                    == {f["path"] for f in files},
                    "EXTRA_FILES",
                )
                for x in stage.rglob("*"):
                    require(not x.is_symlink(), "SYMLINK")
                    if x.is_dir():
                        x.chmod(0o755)
                stage.chmod(0o755)
                syncdir(stage)
                stage.rename(final)
                syncdir(objects)
                syncdir(partial)
            result = dict(
                **binding,
                capacity=capacity,
                bytes_verified=True,
                files=files,
                reused=exists,
                runtime_qualified=False,
                task_qualified=False,
            )
            save(receipt, result)
            report("COMPLETE")
            return result
        except BaseException as e:
            report("STOPPED", reason=type(e).__name__)
            raise


def replacement(record,p,plan,release):
    require(record["plan"]==plan and record["release"]==release and record["manifest"]==p["manifest"]
        and record["model"]==p["model"] and record["license"]==p["license"]
        and record["reservedBytes"]>=p["bytes"] and record["acceptanceTask"].strip()
        and record["reason"].strip() and record["existing"] in ("INCOMPATIBLE","UNAVAILABLE","FAILED")
        and re.fullmatch("[a-f0-9]{64}",record["inventorySha256"]), "EXISTING_REVIEW_REQUIRED")

def sync(a, p):
    site = enrollment(a, p)
    review=Path("/etc/agent-team/replacement.json")
    require(review.resolve()==review and review.stat().st_uid==0 and review.stat().st_mode&0o077==0,"REVIEW_OWNER")
    decision=read(review)
    replacement(decision,p,a.plan,a.release)
    require(digest(Path("/etc/agent-team/existing-report.json"))==decision["inventorySha256"],"EXISTING_REPORT_CHANGED")
    require(
        any(
            all(v.get(k) == val for k, val in p.items())
            and v["metadata_verified"]
            and v["architecture"] in ("qwen35", "qwen3moe")
            for v in read(HERE / "selection.json")["eligible"]
        ),
        "NOT_SELECTED",
    )
    for directory in (ROOT, ROOT.parent / "cache/huggingface", ROOT.parent / "tmp"):
        mkdir(directory, ROOT.parent)
    os.environ.update(
        HF_HOME=str(ROOT.parent / "cache/huggingface"),
        TMPDIR=str(ROOT.parent / "tmp"),
        HF_HUB_OFFLINE="1",
        TRANSFORMERS_OFFLINE="1",
    )
    client = http.build_opener(http.ProxyHandler({}), SafeRedirect())
    checked = False

    def opener(f, h):
        nonlocal checked
        shared=decision.get("reuse",{}).get(f["sha256"])
        if shared:
            source=Path(shared)
            require(source.resolve()==source and source.is_file() and
                any(source.is_relative_to(parent) for parent in ("/data/shared/models","/data/agent-team/cache"))
                and source.stat().st_size==f["bytes"] and digest(source)==f["sha256"],"INVALID_REUSE")
            stream=source.open("rb")
            stream.status=200
            stream.headers={}
            return stream
        if not checked:
            metadata(p)
            checked = True
        req = http.Request(
            "https://huggingface.co/"
            + p["repo"]
            + "/resolve/"
            + p["revision"]
            + "/"
            + f["path"],
            headers=h,
        )
        return client.open(req, timeout=90)

    return acquire(
        ROOT,
        p,
        opener,
        a.idempotency_key,
        site["reserve_bytes"],
        dict(plan=a.plan, release=a.release, site_id="qml"),
    )


if __name__ == "__main__":
    cli = argparse.ArgumentParser()
    cli.add_argument("action", choices=["plan", "metadata", "sync", "manifest"])
    cli.add_argument("--model")
    cli.add_argument("--source-tree-sha256")
    cli.add_argument("--vision", action="store_true")
    for opt in ["plan", "release", "idempotency-key"]:
        cli.add_argument("--" + opt)
    a = cli.parse_args()
    os.umask(0o077)
    signal.signal(signal.SIGTERM, lambda *_: sys.exit(143))
    try:
        if a.action == "manifest":
            print(json.dumps(manifest(a.source_tree_sha256), indent=2))
            sys.exit(0)
        p = plan(a.model, a.vision)
        result = (
            p
            if a.action == "plan"
            else metadata(p)
            if a.action == "metadata"
            else sync(a, p)
        )
        print(json.dumps(result))
    except Exception as e:
        print(
            json.dumps(
                dict(
                    result="BLOCKED",
                    reason=str(e)
                    if type(e) == ValueError and re.fullmatch("[A-Z0-9_]+", str(e))
                    else type(e).__name__,
                )
            ),
            file=sys.stderr,
        )
        sys.exit(1)
