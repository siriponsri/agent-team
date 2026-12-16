import unittest
from tempfile import TemporaryDirectory
from pathlib import Path
from unittest.mock import patch
import teamctl as t


class Synthetic:
    def __init__(self, root):
        self.root = root
        self.counter = {}
        self.fault = None
        self.host = "A"

    def current(self):
        return t.read(self.root / "active")

    def binding(self):
        return {"host": self.host, "release": "a" * 64, "profile": "fixture"}

    def proposal(self):
        return {"scope": "SYNTHETIC_DEMO", "resources": []}

    def health_info(self):
        return {"scope": "fixture"}

    def pointer(self, command, plan, digest):
        return {"plan": digest} if command == "activate" else plan["previous"]

    def preflight(self, step, plan, digest):
        pass

    def reconcile(self, step, plan, digest):
        return step != "trial"

    def perform(self, step, plan, digest, command):
        self.counter[step] = self.counter.get(step, 0) + 1
        if step == self.fault:
            raise TimeoutError
        if step == "commit":
            t.write(self.root / "active", self.pointer(command, plan, digest))
            return self.current()
        return {"effect": step}


class TestDeployment(unittest.TestCase):
    def setUp(self):
        self.tmp = TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        self.root = Path(self.tmp.name)
        self.plan = self.root / "plan.json"
        self.d = Synthetic(self.root / "state")
        x = t.main(t.arguments(["site", "plan"]), self.d)
        self.assertFalse(self.d.root.exists())
        self.digest = x["plan_id"]
        t.write(self.plan, x)

    def runctl(self, cmd, *extra):
        return t.main(
            t.arguments(
                [
                    *cmd.split(),
                    "--plan",
                    str(self.plan),
                    "--expected-plan-digest",
                    self.digest,
                    *extra,
                ]
            ),
            self.d,
        )

    def test_dry_and_replay(self):
        with patch.object(t, "inspect", return_value={"mock": True}):
            self.assertIn("inventory", t.main(t.arguments(["site", "inspect"])))
        with self.assertRaisesRegex(t.Block, "PRECONDITION"):
            self.runctl("activate")
        for cmd in t.STAGES:
            self.assertEqual(self.runctl(cmd)["state"], "completed")
            self.assertEqual(self.runctl(cmd)["state"], "replayed")
        self.assertEqual(self.d.counter["build"], 1)
        self.assertEqual(self.d.counter["stage"], 1)
        self.assertIsNone(self.d.current())
        self.assertFalse(self.runctl("report")["pending"])

    def test_changed_payload_host_and_pointer(self):
        self.runctl("site prepare", "--request-id", "same")
        with self.assertRaisesRegex(t.Block, "IDEMPOTENCY"):
            self.runctl("site apply", "--request-id", "same")
        self.d.host = "B"
        with self.assertRaisesRegex(t.Block, "STALE"):
            self.runctl("site apply")
        self.d.host = "A"
        t.write(self.d.root / "active", {"other": True})
        with self.assertRaisesRegex(t.Block, "POINTER"):
            self.runctl("site apply")
        with self.assertRaisesRegex(t.Block, "PLAN_REQUIRED"):
            self.runctl("site apply", "--expected-plan-digest", "x")

    def test_uncertainty_and_defect(self):
        for cmd in ["site prepare", "site apply", "models sync"]:
            self.runctl(cmd)
        self.d.fault = "trial"
        with self.assertRaises(TimeoutError):
            self.runctl("qualify")
        for args in [[], ["--resume"]]:
            with self.assertRaises(t.Block):
                self.runctl("qualify", *args)
        self.assertEqual(self.d.counter["trial"], 1)
        self.assertEqual(self.runctl("status")["journal"]["uncertain"], "qualify:trial")
        self.assertTrue(list(self.d.root.rglob("defect*.json")))

    def test_cancel_rollback(self):
        self.runctl("site prepare")
        self.runctl("cancel")
        with self.assertRaisesRegex(t.Block, "CANCELLED"):
            self.runctl("site apply")
        self.assertEqual(self.runctl("rollback")["state"], "completed")

    def test_crash_after_each_effect_receipt(self):
        original = t.write
        for command, steps in t.STAGES.items():
            for step in steps:

                def interrupt(path, data, *a):
                    original(path, data, *a)
                    if path.name == command + "-" + step + ".json":
                        raise KeyboardInterrupt

                with patch.object(t, "write", interrupt):
                    with self.assertRaises(KeyboardInterrupt):
                        self.runctl(command, "--resume")
            self.runctl(command, "--resume")
        self.assertEqual(self.d.counter["commit"], 2)
        self.assertEqual(self.d.counter["migrate"], 1)

    def test_bad_receipt(self):
        self.runctl("site prepare")
        p = next(self.d.root.rglob("*credentials.json"))
        t.write(p, {"data": {}, "sha256": "0" * 64})
        with self.assertRaisesRegex(t.Block, "BAD_RECEIPT"):
            self.runctl("site apply")

    def test_guards(self):
        cfg = t.read(t.SOURCE / "site/QML_SITE_CONFIG.json")
        with self.assertRaises(t.Block):
            t.check_host(cfg, {"uid": 1, "identity": {}})
        cfg["record_kind"] = "SITE_CONFIG"
        cfg["ssh"]["observed_host_key_sha256"] = "ssh"
        cfg["ssh"]["enrollment_id"] = "mid"
        info = {
            "uid": 0,
            "identity": {
                "machine_sha256": "mid",
                "ssh_fingerprint": "ssh",
                "mount": "/data",
                "mount_uuid": "uuid",
                "gpu": ["synthetic"],
            },
        }
        for key, bad in [
            ("machine_sha256", "other"),
            ("ssh_fingerprint", "bad"),
            ("mount", "/"),
            ("mount_uuid", ""),
        ]:
            with self.assertRaisesRegex(t.Block, "HOST_MISMATCH"):
                t.check_host(cfg, {**info, "identity": {**info["identity"], key: bad}})
        cfg["paths"]["models_root"] = "../models"
        with self.assertRaisesRegex(t.Block, "ROOT_MISMATCH"):
            t.check_host(cfg, info)

    def test_checkpoint_and_restore(self):
        import recovery

        self.runctl("site prepare")
        source = self.d.root
        t.write(source / "install.json", {"site_id": "fixture"})
        t.write(source / "state/residents.json", [{"state": "unknown"}])
        t.write(source / "secrets/service.env", b"test private")
        t.write(source / "models/partial/x", b"fake")
        archive = self.root / "journal.tar.gz"
        digest = recovery.export(source, archive)
        out = self.root / "restore"
        self.assertEqual(
            recovery.restore(archive, digest, out)["state"], "RECOVERY_HOLD"
        )
        self.assertEqual(t.read(out / "state/residents.json")[0]["state"], "unknown")
        self.assertFalse((out / "secrets").exists())
        self.assertFalse((out / "models").exists())
        with self.assertRaises(ValueError):
            recovery.restore(archive, digest, out)
        with self.assertRaises(ValueError):
            recovery.restore(archive, "bad", self.root / "fresh")

    def test_recovery_requires_proof_and_idle_residency(self):
        self.runctl("site prepare")
        self.d.fault = "build"
        with self.assertRaises(TimeoutError):
            self.runctl("site apply")
        state = self.runctl("status")["journal"]
        artifact = self.root / "record"
        resolution = self.root / "resolution.json"
        t.write(artifact, b"fixture operator receipt")
        t.write(
            resolution,
            dict(
                action="site apply:build",
                plan=self.digest,
                status="RECONCILED_IDLE",
                receipt=str(artifact),
                sha256=t.hashof(artifact.read_bytes()),
                resolved_after=state["events"][-1]["at"],
            ),
        )
        t.write(self.d.root / "state/residents.json", [{"state": "draining"}])
        with self.assertRaisesRegex(t.Block, "LIVE_RESIDENCY"):
            self.runctl("rollback", "--resolution", str(resolution))
        t.write(self.d.root / "state/residents.json", [{"state": "released"}])
        self.assertEqual(
            self.runctl("rollback", "--resolution", str(resolution))["state"],
            "completed",
        )
        with self.assertRaisesRegex(t.Block, "ROLLED_BACK"):
            self.runctl("site prepare")

    def test_install_credentials_converge_and_fail_closed(self):
        p = self.root / "site.env"
        origin = "https://fixture.invalid"
        with self.assertRaisesRegex(t.Block, "RESTORE_PRIOR_SECRETS"):
            t.service_credentials(p, origin, True)
        t.service_credentials(p, origin, False)
        initial = p.read_bytes()
        t.service_credentials(p, origin, True)
        self.assertEqual(p.read_bytes(), initial)
        with self.assertRaisesRegex(t.Block, "ORIGIN_CHANGED"):
            t.service_credentials(p, origin + "/other", True)
        link = self.root / "link.env"
        link.symlink_to(p)
        with self.assertRaisesRegex(t.Block, "SECRET_PATH"):
            t.service_credentials(link, origin, False)
        p.chmod(0o644)
        with self.assertRaisesRegex(t.Block, "SECRET_PERMISSIONS"):
            t.service_credentials(p, origin, True)
        p.chmod(0o600)
        p.write_bytes(initial + b"OWNER_TOKEN=bad\n")
        with self.assertRaisesRegex(t.Block, "INVALID_CREDENTIALS"):
            t.service_credentials(p, origin, True)

    def test_recovery_rejects_plan_and_pointer_drift(self):
        import recovery
        for cmd in list(t.STAGES)[:-1]:
            self.runctl(cmd)
        source = self.d.root
        t.write(source / "install.json", {"site_id": "fixture"})
        recovery.verify_deployment(source)
        pointer = source / "active.json"
        t.write(pointer, {"plan": self.digest, "release": "substituted"})
        with self.assertRaises(ValueError):
            recovery.verify_deployment(source)
        pointer.unlink()
        folder = source / "deploy" / self.digest
        plan = t.read(folder / "plan.json")
        t.write(folder / "plan.json", {**plan, "previous": "changed"})
        with self.assertRaises(ValueError):
            recovery.verify_deployment(source)
        t.write(folder / "plan.json", plan)
        (folder / "activate-commit.json").unlink()
        with self.assertRaises(ValueError):
            recovery.verify_deployment(source)

    def test_config(self):
        example = t.read(t.SOURCE / "site/QML_SITE_CONFIG.json")
        schema = t.read(t.SOURCE / "site/SITE_CONFIG.schema.json")
        t.validate_config(example, schema)
        with self.assertRaises(t.Block):
            t.validate_config({**example, "owner_token": "bad"}, schema)
        with self.assertRaises(t.Block):
            t.validate_config({**example, "model_payload_policy": "local"}, schema)

    def test_nested_fields_are_not_a_policy_escape(self):
        import copy
        original=t.read(t.SOURCE/"site/QML_SITE_CONFIG.json")
        schema=t.read(t.SOURCE/"site/SITE_CONFIG.schema.json")
        for k in ("resource_policy","network","release","paths","ssh"):
            obj=copy.deepcopy(original)
            obj[k]["force"]=True
            with self.assertRaisesRegex(t.Block,"UNKNOWN_FIELD"):
                t.validate_config(obj,schema)
        for k,v in (("qa_priority",False),("gpu_uuids",["same","same"])):
            obj=copy.deepcopy(original)
            obj["resource_policy"][k]=v
            with self.assertRaises(t.Block):
                t.validate_config(obj,schema)

    def test_gate_is_bound_to_source(self):
        d = t.QML.__new__(t.QML)
        d.release = "a" * 64
        p = self.root / "COMPLETION_LEDGER.json"
        t.write(
            p,
            {"source": {"manifest_path": "some-other.json", "tree_sha256": d.release}},
        )
        with (
            patch.object(t, "seal", return_value=d.release),
            patch.object(t, "run") as run,
        ):
            with self.assertRaisesRegex(t.Block, "UNBOUND_LEDGER"):
                d.require_ready(self.root)
            run.assert_not_called()
            t.write(
                p,
                {
                    "source": {
                        "manifest_path": "SOURCE_MANIFEST.json",
                        "tree_sha256": d.release,
                    }
                },
            )
            d.require_ready(self.root)
            self.assertIn("DEPLOYMENT_READY", run.call_args.args)
            self.assertIn("ops/coding_gate.py", run.call_args.args)
