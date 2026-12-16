"""Disposable teamctl backend. Uses real local services. No production driver invocation."""
import json
import os
from pathlib import Path
import shutil
import socket
import subprocess
import sys
import tempfile
import time
from urllib.request import build_opener, ProxyHandler, Request
from urllib.parse import urlsplit
from urllib.error import URLError
import uuid

import teamctl as t
import recovery

http = build_opener(ProxyHandler({}))
source = t.SOURCE


class Local:
    def __init__(self, work, database):
        self.work = work
        self.root = work / "deployment"
        self.file = self.root / "secrets/service.env"
        self.base = {"PATH": os.environ["PATH"], "HOME": str(work)}
        self.config = dict(self.base, DATABASE_URL=database, TEAM_MODE="fixture",
                           TEAM_HOME=str(work / "team"), HOST="127.0.0.1")
        with socket.socket() as sock:
            sock.bind(("127.0.0.1", 0))
            self.config["PORT"] = str(sock.getsockname()[1])
        self.origin = "http://127.0.0.1:" + self.config["PORT"]
        self.control = self.runner = self.target = None
        self.release = "A"
        self.started = []
        self.repo = work / "repo"
        self.repo.mkdir()
        self.node_or_git(["git", "init", "-q", str(self.repo)])
        (self.repo / "unrelated.txt").write_text("owner")
        self.node_or_git(["git", "-C", str(self.repo), "add", "."])
        self.node_or_git(["git", "-C", str(self.repo), "-c", "user.name=fixture",
                          "-c", "user.email=test@example.invalid", "commit", "-qm", "fixture"])

    def node_or_git(self, argv):
        ret = subprocess.run(argv, cwd=source, env=self.config, capture_output=True, timeout=30)
        t.need(ret.returncode == 0, "LOCAL_COMMAND_FAILED_" + argv[0])

    def binding(self):
        return dict(release=self.release, host="loopback", profile="SYNTHETIC_DEMO")

    def proposal(self):
        return {"gpu": "NOT_RUN", "backend": "temporary PostgreSQL"}

    def current(self):
        return t.read(self.root / "active.json")

    def pointer(self, command, plan, digest):
        if command == "rollback":
            return plan["previous"]
        return dict(release=self.release, plan=digest, profile="SYNTHETIC_DEMO")

    def preflight(self, step, plan, digest):
        t.need(self.binding() == plan["binding"], "STALE_BINDING")

    def reconcile(self, step, plan, digest):
        return False

    def health_info(self):
        return self.request("health/ready")

    def request(self, route, payload=None):
        headers = {"Authorization": "Bearer " + self.config["OWNER_TOKEN"],
                   "Content-Type": "application/json", "Idempotency-Key": str(uuid.uuid4())}
        req = Request(self.origin + "/api/v1/" + route, headers=headers,
                      data=None if payload is None else json.dumps(payload).encode())
        with http.open(req, timeout=3) as response:
            return json.load(response)

    def wait(self, proc, predicate):
        end = time.monotonic() + 18
        while time.monotonic() < end:
            t.need(proc.poll() is None, "CHILD_EXITED_" + str(proc.args[-1]))
            try:
                if predicate():
                    return
            except (URLError, ConnectionError):
                pass
            time.sleep(0.1)
        raise TimeoutError("process did not become ready")

    def stop(self):
        for p in [self.runner, self.control]:
            if p and p.poll() is None:
                p.terminate()
                try:
                    p.wait(timeout=8)
                except subprocess.TimeoutExpired:
                    p.kill()
                    p.wait()

    def start(self, release):
        directory = self.work / release
        t.need(self.control is None or self.control.poll() is not None, "ALREADY_RUNNING")
        env = {k: v for k, v in self.config.items() if k != "BACKUP_KEY_HEX"}
        with (self.work / "service.log").open("ab") as log:
            self.control = subprocess.Popen(["node", "control/server.ts"], cwd=directory,
                                            env=env, stdout=log, stderr=log)
            self.wait(self.control, lambda: self.health_info()["ready"])
            runner_env = dict(self.base, TEAM_URL=self.origin, RUNNER_ROOT=str(self.repo),
                              RUNNER_HOME=str(self.work / "runner"), RUNNER_PROFILE="read-only")
            if not self.target:
                enrollment = self.request("runner-enrollments", {})
                self.target = enrollment["target_id"]
                runner_env["ENROLLMENT_SECRET"] = enrollment["secret"]
            self.runner = subprocess.Popen(["node", "runner/index.ts"], cwd=directory,
                                           env=runner_env, stdout=log, stderr=log)
            self.wait(self.runner, lambda: self.request("targets/" + self.target)["online"])
            self.started.append(release)

    def perform(self, step, plan, digest, command):
        pointer = self.pointer(command, plan, digest)
        if step == "bind":
            t.write(self.root / "install.json", pointer)
        elif step == "credentials":
            t.service_credentials(self.file, self.origin, bool(plan["previous"]))
            values = dict(line.split("=", 1) for line in self.file.read_text().splitlines())
            self.config.update({k: values[k] for k in ("OWNER_TOKEN", "TEAM_JOB_TOKEN", "BACKUP_KEY_HEX")})
        elif step == "stage":
            dest = self.work / self.release
            dest.mkdir()
            for folder in ("control", "catalog", "pi", "gpu", "runner", "ops", "migrations", "config", "docs/research"):
                shutil.copytree(source / folder, dest / folder,
                                ignore=shutil.ignore_patterns("node_modules", "__pycache__", "dist"))
            shutil.copyfile(source / "package.json", dest / "package.json")
            (dest / "node_modules").symlink_to(source / "node_modules")
        elif step == "quiesce":
            self.stop()
        elif step == "backup" and plan["previous"]:
            self.node_or_git(["node", "ops/backup.ts", str(self.work / "before-upgrade.enc")])
        elif step == "migrate":
            for cmd in ("up", "verify"):
                self.node_or_git(["node", "ops/migrate.ts", cmd])
        elif step == "services":
            self.start(self.release)
        elif step in ("health", "smoke"):
            return self.health_info()
        elif step == "revert":
            self.node_or_git(["node", "ops/migrate.ts", "verify"])
            self.start(pointer["release"])
            t.write(self.root / "install.json", pointer)
        elif step == "commit":
            t.write(self.root / "active.json", pointer)
            return pointer
        else:
            return {"scope": "NOT_RUN", "step": step}
        return {"scope": "disposable", "step": step}


def rehearse(d):
    from unittest.mock import patch
    before = t.produce(d)
    assert not d.root.exists()
    def stage(plan, cmd, resume=False):
        key = t.hashof(plan)[:18] + cmd.replace(" ", "-")
        return t.execute(d, cmd, plan, t.hashof(plan), key, resume)

    for cmd in list(t.STAGES)[:-1]:
        assert stage(before, cmd)["state"] == "completed"
        assert stage(before, cmd)["state"] == "replayed"
    secret_hash = t.hashof(d.file.read_bytes())
    server = d.request("voyage/server", {"name": "SYNTHETIC_DEMO"})["id"]
    model = d.request("voyage/model", {"name":"Check", "match":"fixture", "serverId":server})["id"]
    def verify():
        state = d.request("voyage")
        assert state["servers"][0]["id"] == server and state["models"][0]["id"] == model
        assert d.request("targets/" + d.target)["online"]
        assert (d.repo / "unrelated.txt").read_text() == "owner"
        assert t.hashof(d.file.read_bytes()) == secret_hash
    verify()
    d.control.kill()
    d.control.wait()
    d.stop()
    d.start("A")
    verify()
    d.release = "B"
    upgrade = t.produce(d)
    assert stage(upgrade, "site prepare")["state"] == "completed"
    original = t.write
    def crash(path, data, *args):
        original(path, data, *args)
        if path.name == "site apply-services.json":
            raise InterruptedError("after service start receipt")
    try:
        with patch.object(t, "write", crash):
            stage(upgrade, "site apply")
    except InterruptedError:
        pass
    else:
        raise AssertionError("fault not injected")
    pid = d.control.pid
    assert stage(upgrade, "site apply", True)["state"] == "completed"
    assert d.control.pid == pid and (d.work / "before-upgrade.enc").stat().st_size > 0
    for cmd in ("models sync", "qualify", "activate"):
        stage(upgrade, cmd)
    assert d.current()["release"] == "B"
    verify()
    assert stage(upgrade, "rollback")["state"] == "completed"
    assert stage(upgrade, "rollback")["state"] == "replayed"
    verify()
    assert d.current() == upgrade["previous"] and d.started == ["A", "A", "B", "A"]
    d.stop()
    private = [s.split("=", 1)[1].encode() for s in d.file.read_text().splitlines() if "PUBLIC_ORIGIN" not in s]
    for file in list(d.root.rglob("*.json")) + [d.work / "service.log"]:
        data = file.read_bytes()
        assert all(k not in data for k in private)
    recovery.verify_deployment(d.root)
    # Capture the actual rollback journal, inventory database, catalog and paired runner.
    import checkpoint
    bundle = d.work / "sealed"
    archive_env = {k: d.config[k] for k in ("DATABASE_URL", "TEAM_HOME", "BACKUP_KEY_HEX")}
    with patch.dict(os.environ, archive_env):
        assert checkpoint.run("save", bundle, d.root, [d.work / "runner"]) == "COMMITTED"
        for target in ("interrupted", "restored"):
            dest = d.work / target
            os.environ.update(DATABASE_URL=d.config["DATABASE_URL"].rsplit("/", 1)[0] + "/" + target,
                              TEAM_HOME=str(dest / "team"))
            if target == "interrupted":
                with patch.object(recovery, "restore", side_effect=InterruptedError("after database commit")):
                    try:
                        checkpoint.run("restore", bundle, dest, [])
                    except InterruptedError:
                        pass
                    else:
                        raise AssertionError("fault not injected")
                assert not (dest / "VERIFIED").exists()
            else:
                assert checkpoint.run("restore", bundle, dest, []) == "RECOVERY_HOLD"
                assert t.read(dest / "site/active.json") == d.current()
                assert (dest / "runner-0/journal.bound").read_bytes() == (d.work / "runner/journal.bound").read_bytes()
                assert (dest / "team/catalog/active.json").read_bytes() == (d.work / "team/catalog/active.json").read_bytes()
            assert (dest / "RECOVERY_HOLD").is_file()
    print("Coordinated restore: active plan, journal, catalog, runner identity, injected interruption after database commit.")
    print("Loopback teamctl: two staged copies of same build A, restart, B, rollback A; PostgreSQL, independent runner, inventory and secrets verified. GPU, containers, systemd, TLS NOT_RUN.")


if __name__ == "__main__":
    os.umask(0o077)
    db = os.environ["DATABASE_URL"]
    assert urlsplit(db).hostname == "127.0.0.1" and urlsplit(db).path == "/lifecycle"
    assert os.environ["TEAM_LIFECYCLE_FIXTURE"] == "1" and __debug__
    with tempfile.TemporaryDirectory() as work:
        driver = Local(Path(work), db)
        try:
            rehearse(driver)
        finally:
            driver.stop()
