"""Deployment command interpreter. Mutating commands execute only in a bound QML root session."""

import argparse
import hashlib
import json
import os
from pathlib import Path
import re
import subprocess
import sys
import shutil
import tempfile
import time
import uuid

SOURCE = Path(__file__).resolve().parents[1]
ROOT = Path("/data/agent-team")
STAGES = {
    "site prepare": ["bind", "prerequisites", "directories", "credentials", "stage"],
    "site apply": [
        "build",
        "quiesce",
        "backup",
        "database",
        "migrate",
        "services",
        "health",
    ],
    "models sync": ["acquire"],
    "qualify": ["trial", "proof"],
    "activate": ["gate", "residency", "route", "expose", "smoke", "commit"],
    "rollback": ["quiesce", "revert", "commit"],
}
READ = {"site inspect", "site plan", "report", "status"}
HEX = r"[a-f0-9]{64}"


class Block(Exception):
    pass


def need(ok, reason):
    if not ok:
        raise Block(reason)


def hashof(value):
    return hashlib.sha256(
        value
        if isinstance(value, bytes)
        else json.dumps(value, sort_keys=True, separators=(",", ":")).encode()
    ).hexdigest()


def read(path, default=None):
    return json.loads(path.read_bytes()) if path.exists() else default


def write(path, obj, mode=0o600):
    path.parent.mkdir(mode=0o700, parents=True, exist_ok=True)
    data = (
        obj
        if isinstance(obj, bytes)
        else (json.dumps(obj, sort_keys=True, indent=2) + "\n").encode()
    )
    with tempfile.NamedTemporaryFile(dir=path.parent, delete=False) as f:
        f.write(data)
        os.fchmod(f.fileno(), mode)
        f.flush()
        os.fsync(f.fileno())
    os.replace(f.name, path)
    fd = os.open(path.parent, os.O_RDONLY)
    try:
        os.fsync(fd)
    finally:
        os.close(fd)


def run(*args, cwd=SOURCE, optional=False, env=None, timeout=120):
    try:
        p = subprocess.run(
            args,
            cwd=cwd,
            env=env,
            stdout=subprocess.PIPE,
            stderr=subprocess.PIPE,
            timeout=timeout,
            stdin=subprocess.DEVNULL,
        )
    except FileNotFoundError:
        if optional:
            return ""
        raise Block("MISSING_" + Path(args[0]).name)
    if p.returncode:
        if optional:
            return ""
        raise Block("COMMAND_" + Path(args[0]).name + "_" + str(p.returncode))
    return p.stdout.decode(errors="replace").strip()


def seal(folder):
    manifest = folder / "PACKAGE_MANIFEST.json"
    expected = {}
    for item in read(manifest)["files"]:
        name = item["path"]
        need(
            not Path(name).is_absolute()
            and ".." not in Path(name).parts
            and name not in expected
            and "\\" not in name,
            "BAD_MANIFEST",
        )
        path = folder / name
        need(
            path.resolve().is_relative_to(folder)
            and path.is_file()
            and not path.is_symlink()
            and hashof(path.read_bytes()) == item["sha256"],
            "SOURCE_MISMATCH",
        )
        expected[name] = item["sha256"]
    need(
        {
            "site/teamctl.py",
            "gpu/site.ts",
            "gpu/acquire.py",
            "ops/migrate.ts",
            "pnpm-lock.yaml",
            "compose.qml.yaml",
            "ops/Dockerfile.control",
            "gpu/Dockerfile",
        }
        <= expected.keys(),
        "INCOMPLETE_RELEASE",
    )
    need(len({x.casefold() for x in expected}) == len(expected), "CASE_COLLISION")
    entries = read(folder / "SOURCE_MANIFEST.json")["files"]
    mandatory = {
        f
        for f in expected
        if f.endswith(
            (
                ".ts",
                ".tsx",
                ".py",
                ".sh",
                ".sql",
                ".yaml",
                ".yml",
                ".in",
                ".js",
                ".cjs",
                ".mjs",
                ".html",
                ".css",
            )
        )
        or f in {"package.json", ".dockerignore"}
        or f.startswith(("Dockerfile", "gpu/Dockerfile", "ops/Dockerfile"))
    }
    need(mandatory <= {f["path"] for f in entries}, "UNBOUND_EXECUTABLE")
    need(
        entries and all(expected.get(r["path"]) == r["sha256"] for r in entries),
        "TREE_MANIFEST",
    )
    return hashof(
        json.dumps(
            entries, sort_keys=True, ensure_ascii=False, separators=(",", ":")
        ).encode()
    )


def inspect():
    def optional(*args):
        return run(*args, optional=True, timeout=15)

    ssh = optional("ssh-keygen", "-lf", "/etc/ssh/ssh_host_ed25519_key.pub").split()
    mid = Path("/etc/machine-id")
    gpu = optional(
        "nvidia-smi",
        "--query-gpu=uuid,name,memory.total,driver_version",
        "--format=csv,noheader",
    )
    identity = dict(
        machine_sha256=hashof(mid.read_bytes().strip()) if mid.exists() else None,
        ssh_fingerprint=ssh[1] if len(ssh) > 1 else None,
        mount_uuid=optional("findmnt", "-n", "-o", "UUID", "-T", "/data"),
        mount=optional("findmnt", "-n", "-o", "TARGET", "-T", "/data"),
        os=optional("uname", "-smr"),
        gpu=sorted(gpu.splitlines()),
        topology=optional("lscpu", "-p=CPU,NODE,SOCKET"),
    )
    return dict(
        identity=identity,
        uid=os.geteuid(),
        private_addresses=optional("hostname", "-I"),
        disk=optional("df", "-B1", "/data"),
        memory=optional("free", "-b"),
        devices=optional(
            "nvidia-smi",
            "--query-gpu=uuid,memory.free,utilization.gpu",
            "--format=csv,noheader",
        ),
        ownership=optional(
            "nvidia-smi",
            "--query-compute-apps=gpu_uuid,pid,used_memory",
            "--format=csv,noheader",
        ),
        versions=[
            optional(*v)
            for v in [
                ("docker", "version", "--format", "{{.Server.Version}}"),
                ("docker", "compose", "version"),
                ("node", "-v"),
                ("pnpm", "-v"),
                ("nvidia-ctk", "--version"),
            ]
        ],
        observer=optional("systemctl", "is-active", "agent-team-gpu.service"),
        installed=read(ROOT / "install.json"),
        active=read(ROOT / "active.json"),
    )


def check_host(cfg, facts):
    h = facts["identity"]
    need(
        cfg["record_kind"] == "SITE_CONFIG"
        and cfg["site_id"] == "qml"
        and cfg["model_payload_policy"] == "QML_ONLY"
        and cfg["resource_policy"]["qa_priority"] is True
        and facts["uid"] == 0,
        "QML_ADMIN_ONLY",
    )
    need(
        h["ssh_fingerprint"]
        and cfg["ssh"]["observed_host_key_sha256"] == h["ssh_fingerprint"]
        and cfg["ssh"]["enrollment_id"] == h["machine_sha256"]
        and h["machine_sha256"]
        and h["mount"] == "/data"
        and h["mount_uuid"]
        and h["gpu"],
        "HOST_MISMATCH",
    )
    for key, path in [
        ("durable_root", ROOT),
        ("models_root", ROOT / "models"),
        ("cache_root", ROOT / "cache"),
        ("partial_root", ROOT / "models/.partial"),
    ]:
        need(cfg["paths"][key] == str(path) and path.resolve() == path, "ROOT_MISMATCH")
    if ROOT.exists():
        need(
            ROOT.stat().st_uid == 0 and not ROOT.stat().st_mode & 0o022,
            "UNTRUSTED_ROOT",
        )
        need(ROOT.stat().st_dev == ROOT.parent.stat().st_dev, "WRONG_DEVICE")


def service_credentials(path, origin, existing_database):
    """Run under the service installation owner. Never repair missing DB passwords by rotation."""
    import secrets

    names = ("POSTGRES_PASSWORD", "PG_BOOTSTRAP_PASSWORD", "OWNER_TOKEN",
             "TEAM_JOB_TOKEN", "BACKUP_KEY_HEX")
    need(path.resolve() == path, "SECRET_PATH")
    if not path.exists():
        need(not existing_database, "RESTORE_PRIOR_SECRETS")
        values = {s: secrets.token_hex(32) for s in names}
        values["PUBLIC_ORIGIN"] = origin
        write(path, "".join(f"{k}={v}\n" for k, v in values.items()).encode())
    stat = path.stat()
    need(path.is_file() and stat.st_uid == os.geteuid()
         and stat.st_nlink == 1 and stat.st_mode & 0o077 == 0, "SECRET_PERMISSIONS")
    lines = path.read_text().splitlines()
    need(all("=" in line for line in lines), "INVALID_CREDENTIALS")
    values = dict(line.split("=", 1) for line in lines)
    need(len(lines) == len(values) and all(len(values.get(k, "")) >= 32 for k in names)
         and len({values[k] for k in names}) == len(names)
         and re.fullmatch(HEX, values["BACKUP_KEY_HEX"]), "INVALID_CREDENTIALS")
    need(values.get("PUBLIC_ORIGIN") == origin, "ORIGIN_CHANGED")


def smoke_control(origin, secrets, expected_profile, get=None):
    """Use the private edge without redirects, ambient proxy or cookies."""
    if get is None:
        import http.client

        def get(path, credential):
            need(origin.startswith("https://"), "TLS_REQUIRED")
            client = http.client.HTTPSConnection(origin[8:], timeout=15)
            try:
                headers = {"Authorization": "Bearer " + credential} if credential else {}
                client.request("GET", "/api/v1/" + path, headers=headers)
                response = client.getresponse()
                return response.status, json.loads(response.read(1048576))
            finally:
                client.close()

    job = secrets["TEAM_JOB_TOKEN"]
    owner = secrets["OWNER_TOKEN"]
    need(get("jobs", None)[0] == 401, "UNAUTHENTICATED_ACCESS")
    need(get("admin/model-aliases", job)[0] == 403, "JOB_SCOPE_ESCAPE")
    status, caps = get("capabilities", job)
    need(status == 200 and caps.get("mode") == "qml"
         and caps.get("protocol") == "agent-team.runner.v1", "CODING_PROTOCOL")
    status, aliases = get("admin/model-aliases", owner)
    rows = aliases.get("items", [])
    need(status == 200 and {"main","planner","coder","reviewer"} <= {r["alias"] for r in rows}
         and all(r["profile_id"] == expected_profile for r in rows),
         "ALIAS_MISMATCH")
    status, resources = get("resources", owner)
    live = resources.get("profiles", [])
    need(status == 200 and resources.get("provider") == "pi"
         and {r["alias"] for r in live} == {r["alias"] for r in rows}
         and all(r.get("admitted") is True and r.get("digest") for r in live),
         "RESOURCE_NOT_ADMITTED")
    return dict(aliases=len(rows), profile=expected_profile, protocol=caps["protocol"],
                auth="verified", provider="pi")


def produce(driver):
    binding = driver.binding()
    return {
        "schema_version": 1,
        "created_at": int(time.time()),
        "deployment_id": str(uuid.uuid4()),
        "binding": binding,
        "previous": driver.current(),
        "proposed": driver.proposal(),
        "actions": STAGES,
        "rollback": "quiesce, verify previous schema and restore verified pointer or isolate",
    }


def execute(driver, command, plan, digest, key, resume=False):
    import fcntl

    need(digest == hashof(plan) and re.fullmatch(HEX, digest), "PLAN_MISMATCH")
    need(plan["binding"] == driver.binding(), "STALE_BINDING")
    need(re.fullmatch(r"[A-Za-z0-9_-]{1,96}", key), "INVALID_KEY")
    root = driver.root
    journal = root / "deploy" / digest / "journal.json"
    envelope = dict(
        site_id="qml",
        release_id=plan["binding"]["release"],
        plan_id=digest,
        deployment_id=plan["deployment_id"],
        command=command,
        request_id=key,
    )
    if command in ("report", "status"):
        state = read(journal, {})
        return dict(
            **envelope,
            active=driver.current(),
            journal=state,
            pending=[s for s in STAGES if s not in state.get("completed", [])],
            next_action=state.get("uncertain") or "inspect pending stages",
            live=driver.health_info(),
        )
    need(command in STAGES, "BAD_COMMAND")
    root.mkdir(mode=0o700, exist_ok=True)
    with (root / "deployment.lock").open("a") as lock:
        try:
            fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
        except BlockingIOError:
            raise Block("OPERATION_RUNNING")
        state = read(
            journal, dict(binding=plan["binding"], completed=[], receipts={}, events=[])
        )
        need(state["binding"] == plan["binding"], "JOURNAL_MISMATCH")
        request = root / "requests" / hashof(key)
        signature = hashof(envelope)
        need(read(request, signature) == signature, "IDEMPOTENCY_CONFLICT")
        for action, rec in state["receipts"].items():
            need(
                rec["sha256"] == hashof(rec["data"])
                and read(journal.parent / (action.replace(":", "-") + ".json")) == rec,
                "BAD_RECEIPT",
            )
        if "rollback" in state["completed"] and command != "rollback":
            raise Block("ROLLED_BACK")
        if command in state["completed"]:
            if (
                command in ("activate", "rollback")
                and read(root / "inflight.json") == digest
            ):
                (root / "inflight.json").unlink()
            return dict(
                **envelope,
                state="replayed",
                completed=state["completed"],
                receipts=state["receipts"],
            )
        need("rollback" not in state["completed"], "ROLLED_BACK")
        if state.get("uncertain") and getattr(driver, "resolve_evidence", None):
            proof = driver.resolve_evidence
            need(
                proof.stat().st_uid == os.geteuid()
                and not proof.stat().st_mode & 0o077
                and not proof.is_symlink(),
                "UNTRUSTED_RECOVERY",
            )
            metadata = read(proof)
            evidence = Path(metadata["receipt"])
            need(
                metadata["action"] == state["uncertain"]
                and metadata["plan"] == digest
                and metadata["status"] == "RECONCILED_IDLE"
                and evidence.is_file()
                and evidence.stat().st_size > 0
                and hashof(evidence.read_bytes()) == metadata["sha256"]
                and metadata["resolved_after"] == state["events"][-1]["at"],
                "MISSING_RECOVERY_PROOF",
            )
            need(
                not any(
                    r["state"] != "released"
                    for r in read(driver.root / "state/residents.json", [])
                ),
                "LIVE_RESIDENCY",
            )
            state["events"].append(
                dict(
                    at=time.time(),
                    action=state["uncertain"],
                    status="operator_reconciled",
                    evidence=hashof(metadata),
                )
            )
            state["uncertain"] = None
            write(journal, state)
        if command != "rollback":
            need(
                list(STAGES)[: list(STAGES).index(command)] == state["completed"],
                "PRECONDITION",
            )
            need(0 <= time.time() - plan["created_at"] <= 86400 * 7, "PLAN_EXPIRED")
        else:
            need(state["receipts"], "NO_DEPLOYMENT")
        old = plan["previous"]
        if command == "rollback" and "activate:commit" in state["receipts"]:
            old = state["receipts"]["activate:commit"]["data"]
        need(
            driver.current() == old
            or (
                (
                    state.get("uncertain") == command + ":commit"
                    or command + ":commit" in state["receipts"]
                )
                and driver.current() == driver.pointer(command, plan, digest)
            ),
            "POINTER_CHANGED",
        )
        lease = root / "inflight.json"
        need(read(lease, digest) == digest, "OTHER_PLAN_ACTIVE")
        write(lease, digest)
        write(request, signature)
        write(journal.parent / "plan.json", plan)

        def event(action, status, reason=None):
            state["events"].append(
                dict(
                    at=time.time(),
                    action=action,
                    status=status,
                    request_id=key,
                    reason=reason,
                )
            )
            write(journal, state)

        for step in STAGES[command]:
            action = command + ":" + step
            if action in state["receipts"]:
                continue
            if state.get("uncertain"):
                need(resume and state["uncertain"] == action, "RECONCILE_REQUIRED")
                receipt = read(journal.parent / (action.replace(":", "-") + ".json"))
                if receipt:
                    need(receipt["sha256"] == hashof(receipt["data"]), "BAD_RECEIPT")
                    state["receipts"][action] = receipt
                    state["uncertain"] = None
                    event(action, "reconciled")
                    continue
                need(driver.reconcile(step, plan, digest), "UNCONFIRMED_EFFECT")
            need(
                not (journal.parent / "cancel").exists() or command == "rollback",
                "CANCELLED",
            )
            driver.preflight(step, plan, digest)
            state["uncertain"] = action
            event(action, "running")
            try:
                data = driver.perform(step, plan, digest, command)
                receipt = dict(data=data, sha256=hashof(data))
                write(journal.parent / (action.replace(":", "-") + ".json"), receipt)
                state["receipts"][action] = receipt
                state["uncertain"] = None
                event(action, "completed")
            except BaseException as exc:
                reason = str(exc) if isinstance(exc, Block) else type(exc).__name__
                event(action, "outcome_unknown", reason)
                write(
                    journal.parent / ("defect-" + str(time.time_ns()) + ".json"),
                    dict(
                        **envelope,
                        action=action,
                        expected="verified action receipt",
                        observed=reason,
                        profile=plan["binding"]["profile"],
                        current_state="reconcile before replay",
                        owner="Work if source defect, T3 if site inputs",
                        retry="inspect report then --resume",
                    ),
                )
                raise
        state["completed"].append(command)
        event(command, "completed")
        if command in ("activate", "rollback"):
            lease.unlink(missing_ok=True)
        return dict(
            **envelope,
            state="completed",
            completed=state["completed"],
            receipts=state["receipts"],
        )


def validate_config(value, schema):
    if "anyOf" in schema:
        for option in schema["anyOf"]:
            try:
                validate_config(value, option)
                return
            except Block:
                pass
        raise Block("CONFIG_VARIANT")
    if "const" in schema:
        need(value == schema["const"], "CONFIG_CONSTANT")
    if "enum" in schema:
        need(value in schema["enum"], "CONFIG_ENUM")
    kind = {
        type(None): "null",
        str: "string",
        list: "array",
        dict: "object",
        int: "integer",
        bool: "boolean",
    }.get(type(value))
    types = schema.get("type", [kind])
    need(kind in (types if isinstance(types, list) else [types]), "CONFIG_TYPE")
    if kind == "object":
        need(set(schema.get("required", [])) <= value.keys(), "MISSING_FIELDS")
        for k, v in value.items():
            need(k in schema["properties"], "UNKNOWN_FIELD")
            validate_config(v, schema["properties"][k])
    if kind == "array":
        if schema.get("uniqueItems"):
            need(len(set(value)) == len(value), "CONFIG_DUPLICATES")
        for v in value:
            validate_config(v, schema["items"])
    if kind == "integer":
        need(value >= schema.get("minimum", value), "CONFIG_MINIMUM")
    if kind == "string":
        need(
            len(value) >= schema.get("minLength", 0)
            and re.fullmatch(schema.get("pattern", "[\\s\\S]*"), value),
            "CONFIG_PATTERN",
        )


class QML:
    root = ROOT

    def __init__(self, path, profile):
        self.site = path.resolve(strict=True)
        need(not (ROOT / "RECOVERY_HOLD").exists(), "RECOVERY_HOLD")
        self.cfg = read(self.site)
        validate_config(self.cfg, read(SOURCE / "site/SITE_CONFIG.schema.json"))
        need(
            self.site.stat().st_uid == 0 and not self.site.stat().st_mode & 0o022,
            "SITE_PERMISSIONS",
        )
        self.profile = profile
        self.envfile = ROOT / "secrets/service.env"
        self.release = seal(SOURCE)
        self.folder = ROOT / "releases" / self.release
        self.deploy = ROOT / "deploy"
        self.facts = inspect()
        self.origin = self.cfg["network"]["private_endpoint"]
        check_host(self.cfg, self.facts)
        need(self.cfg["release"]["source_tree_sha256"] == self.release, "WRONG_RELEASE")
        need(re.fullmatch("[a-zA-Z0-9_-]{1,80}", profile), "INVALID_PROFILE")
        self.policy = self.cfg["resource_policy"]
        self.qa = Path(self.policy["qa_probe_config"])
        self.acquisition = read(Path(self.cfg["release"]["model_acquisition_manifest"]))
        eligible = self.acquisition["selected_model_profiles"]
        self.models = [r["model"] for r in read(self.qa)["profiles"] if r["id"] == profile and r["model"] in eligible and r.get("vision") is False]
        need(len(self.models)==1, "SELECT_ONE_TEXT_PROFILE")
        need(
            self.acquisition
            == json.loads(
                run(
                    "python3",
                    "gpu/acquire.py",
                    "manifest",
                    "--source-tree-sha256",
                    self.release,
                )
            ),
            "MANIFEST_MISMATCH",
        )
        self.backup = Path(self.cfg["paths"]["backup_destination"])
        self.tls = Path(self.cfg["network"]["tls_secret_ref"])
        self.front = self.cfg["network"]["allowed_origins"]
        self.admin = ROOT / "install.json"
        self.host = self.facts["identity"]
        self.service = ROOT / "service"
        self.sid = hashof([self.host["machine_sha256"], self.host["mount_uuid"]])
        self.current_site = ROOT / "service/site.json"

    def binding(self):
        refs = [
            self.qa,
            Path(self.policy["qa_budget_manifest"]),
            Path(self.policy["unrelated_workload_ownership_inventory"]),
            Path(self.cfg["release"]["model_acquisition_manifest"]),
            self.tls / "fullchain.pem",
        ]
        return dict(
            host=self.host,
            release=self.release,
            archive_manifest=hashof((SOURCE / "PACKAGE_MANIFEST.json").read_bytes()),
            site=hashof(self.cfg),
            profile=self.profile,
            inputs=[hashof(p.read_bytes()) for p in refs],
            authorization=hashof(
                (SOURCE / "site/OWNER_AUTHORIZATION.json").read_bytes()
            ),
        )

    def current(self):
        return read(ROOT / "active.json")

    def pointer(self, command, plan, digest):
        return (
            plan["previous"]
            if command == "rollback"
            else dict(release=self.release, profile=self.profile, plan=digest)
        )

    def health_info(self):
        return {
            "active": self.current(),
            "inventory": self.facts,
            "service": run(
                "systemctl", "is-active", "agent-team-gpu.service", optional=True
            ),
        }

    def browser(self, provision=False):
        cache = Path("/opt/agent-team-playwright-" + self.release)
        need(cache.resolve() == cache, "BROWSER_PATH")
        if provision:
            cache.mkdir(mode=0o755, exist_ok=True)
        need(cache.is_dir() and cache.stat().st_uid == 0
             and not cache.stat().st_mode & 0o022, "UNTRUSTED_BROWSER_CACHE")
        env = dict(os.environ, PLAYWRIGHT_BROWSERS_PATH=str(cache))
        if provision:
            # Only browser runtime files are public. Site inputs stay under 0077.
            cache.chmod(0o755)
            previous = os.umask(0o022)
            try:
                run("node", "node_modules/playwright/cli.js", "install", "--no-shell",
                    "chromium", cwd=self.folder, timeout=1200, env=env)
            finally:
                os.umask(previous)
        binary = Path(run("node", "-p", "require('playwright').chromium.executablePath()",
                          cwd=self.folder, env=env))
        need(binary.is_file() and binary.resolve().is_relative_to(cache)
             and binary.stat().st_uid == 0 and binary.stat().st_mode & 1
             and not binary.stat().st_mode & 0o022, "BROWSER_UNAVAILABLE")
        return str(binary)

    def gpu(self, cmd, folder=None, config=None, profile=None):
        args = [] if cmd in ["plan", "observe"] else [profile or self.profile]
        data = json.loads(
            run(
                "node",
                "gpu/site.ts",
                cmd,
                str(config or self.site),
                *args,
                cwd=folder or self.folder,
                timeout=7200,
                env=dict(os.environ, CHROMIUM_PATH=self.browser()) if cmd == "trial" else None,
            )
        )
        need(data.get("ok") is True, "GPU_" + cmd.upper())
        return data

    def bundles(self):
        need(self.models and len(set(self.models)) == len(self.models), "SELECTION")
        return [
            json.loads(run("python3", "gpu/acquire.py", "plan", "--model", model))
            for model in self.models
        ]

    def proposal(self):
        self.network()
        candidates = [p for p in read(self.qa)["profiles"] if p["id"] == self.profile]
        need(len(candidates) == 1 and candidates[0]["model"] in self.models
             and candidates[0].get("vision") is False, "PROFILE_NOT_IN_TEXT_PLAN")
        self.check_disk()
        return dict(
            resources=self.gpu("plan", SOURCE),
            artifacts=self.bundles(),
            origin=self.origin,
            prerequisites=[
                "docker.io",
                "docker-compose-v2",
                "nginx-core",
                "nvidia-container-toolkit",
                "node24",
                "pnpm11",
            ],
            required_observations=[
                "live QA",
                "operator coverage",
                "resource headroom",
                "client/runner journeys",
            ],
            installed=self.facts["versions"],
            ownership=self.facts["ownership"],
        )

    def check_disk(self):
        fs = os.statvfs("/data")
        need(
            fs.f_bavail * fs.f_frsize
            >= sum(x["bytes"] for x in self.bundles()) + 10 * 1024**3
            and fs.f_favail > 10000,
            "DISK_BUDGET",
        )
        need(
            self.backup.is_dir()
            and self.backup.resolve() == self.backup
            and self.backup.stat().st_dev != Path("/data").stat().st_dev,
            "INDEPENDENT_BACKUP_REQUIRED",
        )

    def network(self):
        import ipaddress

        need(
            re.fullmatch("https://[0-9.]+:[0-9]{4,5}", self.origin)
            and self.front == [self.origin],
            "PRIVATE_HTTPS_REQUIRED",
        )
        host, port = self.origin[8:].split(":")
        ip = ipaddress.ip_address(host)
        need(
            (ip.is_private or ip in ipaddress.ip_network("100.64.0.0/10"))
            and not ip.is_unspecified
            and not ip.is_loopback
            and host in self.facts["private_addresses"].split()
            and 1024 <= int(port) <= 65535,
            "PRIVATE_BIND",
        )
        need(
            re.fullmatch(r"/[a-zA-Z0-9_./-]+", str(self.tls))
            and self.tls.resolve() == self.tls
            and (self.tls / "privkey.pem").stat().st_mode & 0o077 == 0,
            "TLS_PERMISSIONS",
        )
        return host + ":" + port

    def require_ready(self, folder):
        need(seal(folder) == self.release, "RELEASE_CHANGED")
        identity = read(folder / "COMPLETION_LEDGER.json")["source"]
        need(
            identity["manifest_path"] == "SOURCE_MANIFEST.json"
            and identity["tree_sha256"] == self.release,
            "UNBOUND_LEDGER",
        )
        run(
            sys.executable,
            "-B",
            "ops/coding_gate.py",
            "--gate",
            "DEPLOYMENT_READY",
            cwd=folder,
        )

    def preflight(self, step, plan, digest):
        need(self.binding() == plan["binding"], "CONFIG_CHANGED")
        if step in ("bind", "trial", "build", "residency"):
            need(inspect()["identity"] == self.host, "STALE_INVENTORY")
        if step in ("bind", "build"):
            self.check_disk()
        if step not in ("bind", "commit"):
            need(read(self.admin)["plan"] == digest, "INSTALLATION_CHANGED")
        if step in ("build", "trial", "residency", "expose", "smoke"):
            self.gpu("observe")
        if step in (
            "build",
            "database",
            "migrate",
            "services",
            "quiesce",
            "revert",
        ) and (
            step not in ("quiesce", "revert") or (self.service / "owned.json").exists()
        ):
            self.ownership()

    def ownership(self):
        ids = run(
            "docker",
            "ps",
            "-aq",
            "--filter",
            "label=com.docker.compose.project=agent-team-qml",
        ).split()
        for cid in ids:
            need(
                run(
                    "docker",
                    "inspect",
                    "-f",
                    '{{index .Config.Labels "agent.team.site"}}',
                    cid,
                )
                == self.sid,
                "UNOWNED_CONTAINER",
            )
        for unit in ["agent-team-gpu", "agent-team-edge", "agent-team-stack"]:
            p = Path("/etc/systemd/system/" + unit + ".service")
            if p.exists():
                need(p.read_text().startswith("# " + self.sid + "\n"), "UNOWNED_UNIT")

    def compose(self, *args, folder=None, extra=None):
        return run(
            "docker",
            "compose",
            "--env-file",
            str(self.envfile),
            "-f",
            "compose.qml.yaml",
            "-f",
            str(self.service / "owned.json"),
            *args,
            cwd=folder or self.folder,
            timeout=1800,
            env={"PATH": os.environ["PATH"], "HOME": "/root", **(extra or {})},
        )

    def owned(self, image):
        services = {
            k: {
                "labels": {"agent.team.site": self.sid},
                "restart": "on-failure:3",
                "logging": {
                    "driver": "json-file",
                    "options": {"max-size": "10m", "max-file": "4"},
                },
            }
            for k in ["control", "db"]
        }
        services["control"]["image"] = image
        write(self.service / "owned.json", {"services": services})

    def route(self, p):
        import urllib.request

        token = self.secrets()["OWNER_TOKEN"]

        def api(path, body=None, verb=None):
            request = urllib.request.Request(
                "http://127.0.0.1:4310/api/v1/" + path,
                data=json.dumps(body).encode() if body else None,
                method=verb,
                headers={
                    "Authorization": "Bearer " + token,
                    "Content-Type": "application/json",
                    "Idempotency-Key": str(uuid.uuid4()),
                },
            )
            with urllib.request.build_opener(urllib.request.ProxyHandler({})).open(
                request, timeout=15
            ) as response:
                return json.load(response)

        profile = {
            k: p[k]
            for k in [
                "profile_id",
                "model",
                "artifact_digest",
                "runtime_digest",
                "template_digest",
                "parser",
            ]
        }
        rows = api("admin/model-profiles?limit=500")["items"]
        if not any(x["profile_id"] == p["profile_id"] for x in rows):
            api("admin/model-profiles", profile)
        q = api("qualification-runs", {"profile_id": profile["profile_id"]})
        need(q["result"] == "PASS", "QUALIFICATION_BLOCKED")
        for a in api("admin/model-aliases")["items"]:
            api(
                "admin/model-aliases/" + a["alias"],
                dict(
                    expected_revision=a["revision"],
                    profile_id=p["profile_id"],
                    qualification_run_id=q["run_id"],
                ),
                "PUT",
            )
        return {"run_id": q["run_id"], "profile": p["profile_id"]}

    def secrets(self):
        return dict(x.split("=", 1) for x in self.envfile.read_text().splitlines())

    def reconcile(self, step, plan, digest):
        if step in ("trial", "build", "backup", "prerequisites", "revert", "residency"):
            return False
        if step == "migrate":
            self.compose(
                "run",
                "--rm",
                "--no-deps",
                "control",
                "node",
                "ops/migrate.ts",
                "status",
            )
        return True  # convergence operations with explicit identity checks, or read-only probes

    def units(self):
        listen = self.network()
        proxy = (
            (self.folder / "site/nginx.conf.in")
            .read_text()
            .replace("@LISTEN@", listen)
            .replace("@TLS@", str(self.tls))
        )
        write(self.service / "nginx.conf", proxy.encode())
        nginx = shutil.which("nginx") or "/usr/local/sbin/agent-team-nginx"
        run(nginx, "-e", "stderr", "-t", "-c", str(self.service / "nginx.conf"))
        for name, cmd in [
            (
                "gpu",
                shutil.which("node")
                + " gpu/site.ts supervise "
                + str(self.current_site),
            ),
            ("edge", nginx + " -e stderr -c " + str(self.service / "nginx.conf")),
        ]:
            unit = (
                "# "
                + self.sid
                + "\n[Unit]\nAfter=docker.service network-online.target\nStartLimitIntervalSec=300\nStartLimitBurst=3\n"
                "[Service]\nWorkingDirectory="
                + str(self.folder)
                + "\nExecStart="
                + cmd
                + "\nRestart=on-failure\nRestartSec=10\n"
                "TimeoutStopSec=120\nUMask=0077\nNoNewPrivileges=yes\n[Install]\nWantedBy=multi-user.target\n"
            )
            write(
                Path("/etc/systemd/system/agent-team-" + name + ".service"),
                unit.encode(),
                0o644,
            )
        stack = (
            "# "
            + self.sid
            + "\n[Unit]\nRequires=docker.service\nAfter=docker.service\nBefore=agent-team-gpu.service agent-team-edge.service\n"
            "[Service]\nType=oneshot\nRemainAfterExit=yes\nExecStart=/usr/bin/python3 "
            + str(self.folder / "site/teamctl.py")
            + " boot --profile "
            + self.profile
            + " --site "
            + str(self.current_site)
            + "\n[Install]\nWantedBy=multi-user.target\n"
        )
        write(
            Path("/etc/systemd/system/agent-team-stack.service"), stack.encode(), 0o644
        )
        run("systemctl", "daemon-reload")
        run("systemctl", "enable", "agent-team-stack.service")
        run("systemctl", "enable", "--now", "agent-team-gpu.service")

    def drain(self):
        if not (ROOT / "state/postgres/PG_VERSION").exists():
            return

        def sql(q):
            return self.compose(
                "exec", "-T", "db", "psql", "-U", "agent", "-d", "agent", "-Atqc", q
            )

        def empty():
            need(
                sql(
                    "SELECT count(*) FROM jobs WHERE state NOT IN ('failed','completed','cancelled')"
                )
                == "0",
                "ACTIVE_JOBS",
            )
            need(
                sql(
                    "SELECT count(*) FROM operations WHERE outcome IS NULL OR outcome NOT IN ('completed','cancelled','failed','not_accepted')"
                )
                == "0",
                "ACTIVE_OPERATIONS",
            )
            if sql("SELECT to_regclass('public.lab') IS NOT NULL") == "t":
                need(
                    sql(
                        "SELECT count(*) FROM lab WHERE state IN ('running','pending','unknown','reconciling')"
                    )
                    == "0",
                    "ACTIVE_LAB",
                )

        empty()
        if run("systemctl", "is-active", "agent-team-edge", optional=True) == "active":
            run("systemctl", "stop", "agent-team-edge", timeout=180)
        self.compose("stop", "control")
        empty()
        pointer = self.current()
        for row in read(ROOT / "state/residents.json", []):
            if row["state"] == "released":
                continue
            chosen = (
                pointer
                if pointer and row["p"]["id"] == pointer["profile"]
                else {"release": self.release, "profile": self.profile}
            )
            need(row["p"]["id"] == chosen["profile"], "UNEXPECTED_RESIDENT")
            self.gpu(
                "stop",
                ROOT / "releases" / chosen["release"],
                self.current_site,
                chosen["profile"],
            )
        if run("systemctl", "is-active", "agent-team-gpu", optional=True) == "active":
            run("systemctl", "stop", "agent-team-gpu", timeout=180)

    def proof(self):
        profiles = read(ROOT / "config/profiles.json")
        rows = profiles if isinstance(profiles, list) else profiles["profiles"]
        match = next(p for p in rows if p["id"] == self.profile)
        report = match["proof"]["report"]
        need(
            re.fullmatch(HEX, report)
            and hashof((ROOT / "evidence" / (report + ".json")).read_bytes()) == report,
            "REPORT_DIGEST",
        )
        out = ROOT / "config/reports"
        out.mkdir(exist_ok=True)
        out.chmod(0o755)
        write(
            out / (report + ".json"),
            (ROOT / "evidence" / (report + ".json")).read_bytes(),
            0o644,
        )
        return {"report": report, "profile": self.profile}

    def perform(self, step, plan, digest, command):

        self.image = "agent-team-control:" + digest
        ledger = self.deploy / digest
        if step == "bind":
            need(
                not (ROOT / "state/postgres/PG_VERSION").exists() or self.current(),
                "UNMANAGED_POSTGRES",
            )
            need(
                self.cfg["runtime_service_account"] == "agent-team", "ACCOUNT_REQUIRED"
            )
            if not (ledger / "previous-install.json").exists():
                write(ledger / "previous-install.json", read(self.admin))
            write(
                self.admin,
                dict(
                    site_id="qml",
                    admin_uid=0,
                    ssh_fingerprint=self.host["ssh_fingerprint"],
                    machine_sha256=self.host["machine_sha256"],
                    mount_uuid=self.host["mount_uuid"],
                    release=self.release,
                    plan=digest,
                    models=self.models,
                    reserve_bytes=10 * 1024**3,
                    models_root=str(ROOT / "models"),
                ),
            )
            return read(self.admin)
        if step == "prerequisites":
            run("bash", "site/bootstrap.sh", timeout=1800)
            return {"versions": inspect()["versions"]}
        if step == "directories":
            for rel, uid in [
                ("config", 0),
                ("models", 0),
                ("state/postgres", 999),
                ("state/control", 1000),
                ("state/monitor", 0),
                ("secrets", 0),
                ("evidence", 0),
                ("service", 0),
                ("cache", 0),
                ("releases", 0),
            ]:
                p = ROOT / rel
                need(p.resolve() == p, "SYMLINK")
                if not p.exists():
                    p.mkdir(
                        mode=0o755 if rel in ("config", "state/monitor") else 0o700,
                        parents=True,
                    )
                    os.chown(p, uid, uid)
                need(p.stat().st_uid == uid, "OWNERSHIP")
                if rel in ("state/monitor", "config"):
                    p.chmod(0o755)
        if step == "credentials":
            service_credentials(self.envfile, self.origin, (ROOT / "state/postgres/PG_VERSION").exists())
        if step == "stage":
            if self.folder.exists():
                need(self.folder.stat().st_uid == 0, "UNOWNED_RELEASE")
            if not self.folder.exists():
                with tempfile.TemporaryDirectory(dir=ROOT / "releases") as td:
                    dest = Path(td) / "src"
                    for f in read(SOURCE / "PACKAGE_MANIFEST.json")["files"] + [
                        {"path": "PACKAGE_MANIFEST.json"}
                    ]:
                        p = dest / f["path"]
                        p.parent.mkdir(parents=True, exist_ok=True)
                        shutil.copyfile(SOURCE / f["path"], p)
                        p.chmod(0o644)
                    need(seal(dest) == self.release, "STAGE_DIGEST")
                    dest.rename(self.folder)
            need(seal(self.folder) == self.release, "RELEASE_MISMATCH")
            run(
                "pnpm",
                "install",
                "--frozen-lockfile",
                "--ignore-scripts",
                cwd=self.folder,
                timeout=1200,
            )
            self.browser(provision=True)
            write(ledger / "site.json", self.cfg)
        if step == "build":
            run(
                "docker",
                "build",
                "--iidfile",
                str(ledger / "control.id"),
                "-t",
                self.image,
                "-f",
                "ops/Dockerfile.control",
                ".",
                cwd=self.folder,
                timeout=5400,
            )
            run(
                "docker",
                "build",
                "--iidfile",
                str(ledger / "engine.id"),
                "-f",
                "gpu/Dockerfile",
                "gpu",
                cwd=self.folder,
                timeout=7200,
            )
            return {
                k: (ledger / (k + ".id")).read_text().strip()
                for k in ("control", "engine")
            }
        if step == "quiesce":
            if (self.service / "owned.json").exists():
                self.drain()
                run(
                    "systemctl",
                    "disable",
                    "agent-team-stack",
                    "agent-team-edge",
                    optional=True,
                )
        if step == "backup":
            backup = self.backup / digest
            backup.mkdir(mode=0o700)
            if plan["previous"]:
                os.chown(backup, 1000, 1000)
                key = self.secrets()["BACKUP_KEY_HEX"]
                self.compose(
                    "run",
                    "--rm",
                    "--no-deps",
                    "-v",
                    str(backup) + ":/archive",
                    "-e",
                    "BACKUP_KEY_HEX",
                    "control",
                    "node",
                    "ops/backup.ts",
                    "/archive/state.enc",
                    extra={"BACKUP_KEY_HEX": key},
                )
                os.chown(backup, 0, 0)
            from recovery import export

            export(ROOT, backup / "site.tar.gz")
            result = {}
            for p in backup.iterdir():
                with p.open("rb") as f:
                    result[p.name] = hashlib.file_digest(f, "sha256").hexdigest()
            write(backup / "checksums.json", result)
            return result
        if step == "database":
            self.owned(self.image)
            need(
                run("docker", "image", "inspect", "-f", "{{.Id}}", self.image)
                == (ledger / "control.id").read_text().strip(),
                "IMAGE_MISMATCH",
            )
            self.compose("up", "-d", "--wait", "db")
        if step == "migrate":
            for op in ["up", "verify"]:
                result = self.compose(
                    "run", "--rm", "--no-deps", "control", "node", "ops/migrate.ts", op
                )
            return json.loads(result)
        if step == "services":
            write(self.current_site, self.cfg)
            write(ROOT / "config/engine.id", (ledger / "engine.id").read_bytes(), 0o644)
            self.compose("up", "-d", "--no-build", "--wait", "control")
            if not run(
                "docker", "network", "ls", "--filter", "name=^agent-team-trial$", "-q"
            ):
                run(
                    "docker",
                    "network",
                    "create",
                    "--internal",
                    "--label",
                    "agent.team.site=" + self.sid,
                    "agent-team-trial",
                )
            need(
                run(
                    "docker",
                    "network",
                    "inspect",
                    "-f",
                    '{{index .Labels "agent.team.site"}}',
                    "agent-team-trial",
                )
                == self.sid,
                "TRIAL_OWNER",
            )
            self.units()
        if step in ("health", "smoke"):
            origin = "http://127.0.0.1:4310" if step == "health" else self.origin
            result = json.loads(
                run("curl", "--noproxy", "*", "-fsS", origin + "/api/v1/health/ready")
            )
            need(result["ready"], "SERVICE_NOT_READY")
            if step == "smoke":
                self.gpu("health")
                result["control"] = smoke_control(self.origin, self.secrets(), self.profile)
            return result
        if step == "acquire":
            for model in self.models:
                run(
                    "python3",
                    "gpu/acquire.py",
                    "sync",
                    "--plan",
                    digest,
                    "--release",
                    self.release,
                    "--idempotency-key",
                    hashof([digest, model]),
                    "--model",
                    model,
                    cwd=self.folder,
                    timeout=86400,
                )
            return self.bundles()
        if step == "trial":
            return self.gpu("trial")
        if step == "proof":
            return self.proof()
        if step == "gate":
            self.require_ready(self.folder)
            need(
                read(ledger / "qualify-proof.json")["data"] == self.proof(),
                "PROOF_CHANGED",
            )
            self.gpu("observe")
        if step == "residency":
            return self.gpu("activate")
        if step == "route":
            return self.route(read(ledger / "activate-residency.json")["data"])
        if step == "expose":
            run("systemctl", "enable", "--now", "agent-team-edge.service")
        if step == "commit":
            write(ROOT / "active.json", self.pointer(command, plan, digest))
            return self.current()
        if step == "revert":
            import copy

            self = copy.copy(self)
            previous = plan["previous"]

            if previous:
                old = self.deploy / previous["plan"]
                self.folder = ROOT / "releases" / previous["release"]
                need(seal(self.folder) == previous["release"], "OLD_RELEASE_CHANGED")
                prev_image = "agent-team-control:" + previous["plan"]
                need(
                    run("docker", "image", "inspect", "-f", "{{.Id}}", prev_image)
                    == (old / "control.id").read_text().strip(),
                    "IMAGE_MISMATCH",
                )
                self.owned(prev_image)
                self.compose(
                    "run",
                    "--rm",
                    "--no-deps",
                    "control",
                    "node",
                    "ops/migrate.ts",
                    "verify",
                )
                self.profile = previous["profile"]
                self.cfg = read(old / "site.json")
                self.origin = self.cfg["network"]["private_endpoint"]
                self.front = self.cfg["network"]["allowed_origins"]
                self.tls = Path(self.cfg["network"]["tls_secret_ref"])
                write(self.current_site, self.cfg)
                write(
                    ROOT / "config/engine.id", (old / "engine.id").read_bytes(), 0o644
                )
                self.compose("up", "-d", "--no-build", "--wait", "control")
                self.units()
                self.route(
                    self.gpu(
                        "activate", self.folder, self.current_site, previous["profile"]
                    )
                )
                self.gpu("health", self.folder, self.current_site, previous["profile"])
                run("systemctl", "enable", "--now", "agent-team-edge.service")
                need(
                    json.loads(
                        run(
                            "curl",
                            "--noproxy",
                            "*",
                            "-fsS",
                            self.origin + "/api/v1/health/ready",
                        )
                    )["ready"],
                    "ROLLBACK_HEALTH",
                )
            write(
                self.admin,
                read(ledger / "previous-install.json") or {"site_id": "inactive"},
            )
            return {"restored": previous}
        return dict(step=step, verified=True)


def arguments(argv):
    parser = argparse.ArgumentParser(
        prog="teamctl",
        description="Run on enrolled QML from a verified release. --remote uses SSH and a pinned host. Inspect and plan never change the host.",
    )
    parser.add_argument(
        "stage",
        choices=[
            "boot",
            "site",
            "models",
            "qualify",
            "activate",
            "rollback",
            "report",
            "status",
            "cancel",
        ],
    )
    parser.add_argument(
        "verb", nargs="?", choices=["inspect", "plan", "prepare", "apply", "sync"]
    )
    parser.add_argument("--version", action="version", version="teamctl 1.0.0")
    parser.add_argument("--site", type=Path, default=Path("/etc/agent-team/site.json"))
    parser.add_argument("--plan", type=Path, default=Path("/etc/agent-team/plan.json"))
    parser.add_argument("--expected-plan-digest", default="")
    parser.add_argument("--profile", default="")
    parser.add_argument("--request-id", default="")
    parser.add_argument("--resume", action="store_true")
    parser.add_argument(
        "--resolution",
        type=Path,
        help="QML root-owned reconciliation and proof, after verified idle only",
    )
    parser.add_argument(
        "--remote",
        type=Path,
        help="Local QML site record containing SSH alias and fingerprint",
    )
    parser.add_argument("--known-hosts", type=Path)
    parser.add_argument("--output", type=Path)
    args = parser.parse_args(argv)
    args.command = (args.stage + " " + (args.verb or "")).strip()
    need(args.command in READ | set(STAGES) | {"cancel", "boot"}, "INVALID_COMMAND")
    return args


def remote(args):
    ssh = read(args.remote)["ssh"]
    target = ssh["target"]
    need(
        re.fullmatch(r"[a-zA-Z0-9_][\w.-]*@[a-zA-Z0-9][\w.-]*", target),
        "INVALID_TARGET",
    )
    hosts = args.known_hosts.resolve(strict=True)
    need(re.fullmatch(r"[/a-zA-Z0-9_:.\-]+", hosts.as_posix()), "INVALID_KNOWN_HOSTS")
    rows = run("ssh-keygen", "-lf", str(hosts)).splitlines()
    need(
        len(rows) == 1 and rows[0].split()[1] == ssh["observed_host_key_sha256"],
        "SSH_FINGERPRINT",
    )
    command = [
        "sudo",
        "-n",
        "python3",
        "/opt/agent-team/site/teamctl.py",
        *args.command.split(),
        "--site",
        args.site.as_posix(),
        "--plan",
        args.plan.as_posix(),
    ]
    if args.resume:
        command.append("--resume")
    for k, v in [
        ("--expected-plan-digest", args.expected_plan_digest),
        ("--request-id", args.request_id),
        ("--profile", args.profile),
    ]:
        if v:
            command.extend([k, v])
    need(
        all(re.fullmatch("[-a-zA-Z0-9_./]+", v) and ".." not in v for v in command),
        "UNSAFE_ARGUMENT",
    )
    argv = [
        "ssh",
        "-F",
        "none",
        "-o",
        "StrictHostKeyChecking=yes",
        "-o",
        "HostKeyAlgorithms=ssh-ed25519",
        "-o",
        "GlobalKnownHostsFile=none",
        "-o",
        "UserKnownHostsFile=" + hosts.as_posix(),
        target,
        *command,
    ]
    p = subprocess.run(argv, stdout=subprocess.PIPE, timeout=90000)
    if not p.stdout:
        raise Block("TRANSPORT_UNKNOWN_CHECK_STATUS")
    return json.loads(p.stdout)


def main(args, driver=None):
    if args.remote:
        return remote(args)
    if args.command == "site inspect":
        return dict(
            site_id="qml",
            inventory=inspect(),
            manifest=hashof((SOURCE / "PACKAGE_MANIFEST.json").read_bytes()),
        )
    if args.command == "boot":
        d = QML(args.site, args.profile)
        d.ownership()
        need(
            d.current()
            and d.current()["release"] == d.release
            and d.current()["profile"] == args.profile
            and not (ROOT / "inflight.json").exists(),
            "BOOT_BINDING",
        )
        d.compose("start", "db", "control")
        return dict(
            state="stack-start-requested",
            model_readiness="check supervisor before serving",
        )
    plan = read(args.plan)
    if args.command == "site plan":
        d = driver or QML(args.site, args.profile)
        plan = produce(d)
        return dict(
            plan=plan,
            plan_id=hashof(plan),
            site_id="qml",
            deployment_id=plan["deployment_id"],
            release_id=plan["binding"]["release"],
        )
    if plan and "plan" in plan:
        plan = plan["plan"]
    digest = args.expected_plan_digest
    need(plan and hashof(plan) == digest, "PLAN_REQUIRED")
    d = driver or QML(args.site, args.profile or plan["binding"]["profile"])
    if driver is None and args.command in STAGES and args.command != "rollback":
        d.require_ready(SOURCE)
    d.resolve_evidence = args.resolution
    if args.command == "cancel":
        need(d.binding() == plan["binding"], "STALE_BINDING")
        journal = d.root / "deploy" / digest
        need((journal / "journal.json").exists(), "NO_RUN")
        write(journal / "cancel", dict(at=time.time()))
        return dict(plan_id=digest, state="cancelling", scope="future stage effects")
    return execute(
        d,
        args.command,
        plan,
        digest,
        args.request_id or hashof([args.command, digest]),
        args.resume,
    )


if __name__ == "__main__":
    os.umask(0o077)
    if Path("/opt/agent-team-node24/bin/node").exists():
        os.environ["PATH"] = "/opt/agent-team-node24/bin:" + os.environ["PATH"]
    try:
        args = arguments(sys.argv[1:])
        out = {
            "schema_version": 1,
            "result": "PASS",
            "command": args.command,
            **main(args),
        }
        if args.output:
            need(not args.output.exists(), "OUTPUT_EXISTS")
            write(args.output, out)
        print(json.dumps(out))
        sys.exit(0 if out["result"] == "PASS" else 1)
    except Exception as e:
        print(
            json.dumps(
                dict(
                    schema_version=1,
                    result="BLOCKED",
                    reason=str(e) if isinstance(e, Block) else type(e).__name__,
                    recovery="Inspect teamctl report and durable journal before replay.",
                )
            )
        )
        sys.exit(1)
