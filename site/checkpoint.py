"""Quiescent recovery bundle. Run only on a trusted offline host."""
import argparse
import fcntl
import json
import os
from pathlib import Path
import subprocess
import tempfile
import recovery


def run(mode, bundle, root, homes):
    def node(temp):
        subprocess.run(["node", Path(__file__).with_suffix(".ts"), mode,
                        bundle, temp, *homes], check=True)
    if mode == "save":
        recovery.ensure(root.resolve() == root and (root / "install.json").is_file()
                        and not (root / "RECOVERY_HOLD").exists())
        with (root / "deployment.lock").open("a") as lock, tempfile.TemporaryDirectory(
                dir=bundle.parent) as work:
            fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
            recovery.export(root, Path(work) / "site.tar.gz")
            node(work)
        return "COMMITTED"
    recovery.ensure(mode == "restore" and not homes and root.resolve() == root)
    root.mkdir(mode=0o700)
    (root / "RECOVERY_HOLD").write_text("Isolated restore. Do not activate.")
    node(root)
    file = root / "site.tar.gz"
    recovery.restore(file, recovery.checksum(file), root / "site")
    file.unlink()
    (root / "VERIFIED").write_text("Cross-store reconciliation succeeded. Hold remains.")
    return "RECOVERY_HOLD"


if __name__ == "__main__":
    os.umask(0o077)
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("mode", choices=["save", "restore"])
    parser.add_argument("bundle", type=Path)
    parser.add_argument("root", type=Path)
    parser.add_argument("homes", type=Path, nargs="*")
    args = parser.parse_args()
    print(json.dumps({"state": run(**vars(args))}))
