"""Deployment metadata checkpoint. Never exports model objects, QA inputs, credentials or live telemetry."""

import argparse
import hashlib
import json
from pathlib import Path
import os
import tarfile
import re

ROOT = Path("/data/agent-team")
ONE = {"install.json", "active.json", "inflight.json", "state/residents.json"}
DIR = {"requests", "deploy", "config", "service", "evidence"}


def ensure(ok):
    if not ok:
        raise ValueError("Unsafe or corrupt checkpoint")


def allowed(name):
    p = Path(name)
    return (
        p.as_posix() == name
        and ".." not in p.parts
        and len(p.parts) > 0
        and (
            name in ONE
            or (
                p.parts[0] in DIR
                and (
                    p.suffix in {".json", ".jsonl", ".conf", ".id"}
                    or (p.parts[0] == "deploy" and len(p.parts) == 3 and p.name == "cancel")
                    or (
                        p.parts[0] == "requests"
                        and len(p.parts) == 2
                        and len(p.name) == 64
                    )
                )
            )
        )
    )


def checksum(path):
    with path.open("rb") as stream:
        return hashlib.file_digest(stream, "sha256").hexdigest()


def verify_deployment(root):
    from teamctl import hashof, read
    ensure((root / "install.json").is_file())
    for journal in (root / "deploy").glob("*/journal.json"):
        folder = journal.parent
        plan = read(folder / "plan.json")
        state = read(journal)
        ensure(plan and hashof(plan) == folder.name and plan["binding"] == state["binding"])
        actions = plan["actions"]
        known = {cmd + ":" + step for cmd, steps in actions.items() for step in steps}
        receipts = state["receipts"]
        ensure(set(receipts) <= known)
        for cmd in state["completed"]:
            ensure(cmd in actions and all(cmd + ":" + step in receipts for step in actions[cmd]))
        for name, receipt in receipts.items():
            file = folder / (name.replace(":", "-") + ".json")
            ensure(file.parent.resolve() == folder and read(file) == receipt)
            ensure(hashof(receipt["data"]) == receipt["sha256"])
    active = read(root / "active.json")
    if active is not None:
        ensure(isinstance(active, dict) and re.fullmatch(r"[a-f0-9]{64}", active.get("plan", "")))
        state = read(root / "deploy" / active["plan"] / "journal.json")
        ensure(state and "activate" in state["completed"] and "rollback" not in state["completed"])
        ensure(state["receipts"]["activate:commit"]["data"] == active)
        ensure(all(active[k] == state["binding"][k] for k in ("release", "profile")))
    pending = read(root / "inflight.json")
    if pending is not None:
        ensure(isinstance(pending, str) and re.fullmatch(r"[a-f0-9]{64}", pending))
        ensure((root / "deploy" / pending / "journal.json").is_file())


def export(root, path):
    verify_deployment(root)
    with tarfile.open(path, "x:gz") as out:
        for p in [root / key for key in ONE] + [
            f for d in DIR for f in (root / d).rglob("*")
        ]:
            name = p.relative_to(root).as_posix()
            if p.is_file() and allowed(name):
                ensure(p.resolve() == p and p.stat().st_nlink == 1)
                out.add(p, arcname=name, recursive=False)
    return checksum(path)


def restore(path, digest, dest):
    ensure(not dest.exists() and dest.resolve() == dest and checksum(path) == digest)
    dest.mkdir(mode=0o700)
    (dest / "RECOVERY_HOLD").write_text(
        "Restore only. Reconcile all host, GPU, deployment and process identities before admission."
    )
    with tarfile.open(path, "r:gz") as backup:
        for member in backup:
            ensure(member.isfile() and allowed(member.name))
            p = dest / member.name
            p.parent.mkdir(parents=True, exist_ok=True)
            with p.open("xb") as f:
                source = backup.extractfile(member)
                while chunk := source.read(1024 * 1024):
                    f.write(chunk)
            if p.suffix == ".json":
                json.loads(p.read_bytes())
    verify_deployment(dest)
    return {
        "state": "RECOVERY_HOLD",
        "sha256": digest,
        "weights": "excluded",
        "secrets": "excluded",
    }


if __name__ == "__main__":
    os.umask(0o077)
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("archive", type=Path)
    parser.add_argument("--restore", type=Path)
    parser.add_argument("--sha256")
    args = parser.parse_args()
    if args.restore:
        print(json.dumps(restore(args.archive, args.sha256, args.restore)))
    else:
        ensure(os.geteuid() == 0 and (ROOT / "install.json").exists())
        import fcntl

        with (ROOT / "deployment.lock").open("a") as lock:
            fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
            print(json.dumps({"sha256": export(ROOT, args.archive)}))
