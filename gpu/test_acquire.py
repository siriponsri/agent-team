"""No model bytes: tiny ASCII fixtures served only over loopback."""

import os
import tempfile
import threading
import unittest
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from unittest.mock import patch
from pathlib import Path
import acquire as m

DATA = b"SYNTHETIC_DEMO test payload only"


class Handler(BaseHTTPRequestHandler):
    def log_message(self, *a):
        pass

    def do_GET(self):
        hdr = self.headers.get("Range")
        self.server.received.append(hdr)
        start = int(hdr[6:-1]) if hdr else 0
        mode = self.server.mode
        if mode in (401, 403, 416) and (hdr or mode != 416):
            self.send_error(mode)
            return
        if mode == "ignore":
            start = 0
        self.send_response(206 if start else 200)
        self.send_header("ETag", '"v2"' if mode == "changed" else '"v1"')
        if start:
            self.send_header(
                "Content-Range", f"bytes {start}-{len(DATA) - 1}/{len(DATA)}"
            )
        self.send_header(
            "Content-Length", str(len(DATA) - start + int(mode == "wrong"))
        )
        self.end_headers()
        self.wfile.write(
            DATA[start:8] if mode == "truncate" and not hdr else DATA[start:]
        )


class Tests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.s = ThreadingHTTPServer(("127.0.0.1", 0), Handler)
        threading.Thread(target=cls.s.serve_forever, daemon=True).start()

    @classmethod
    def tearDownClass(cls):
        cls.s.shutdown()
        cls.s.server_close()

    def setUp(self):
        # Match the acquisition CLI even on shared hosts with a group-writable umask.
        self.addCleanup(os.umask, os.umask(0o077))
        self.tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        self.root = Path(self.tmp.name)
        self.s.received = []
        self.s.mode = ""
        self.f = dict(
            path="fixture.gguf", sha256=m.sha(DATA), bytes=len(DATA), vision=False
        )
        self.p = dict(files=[self.f], manifest=m.sha(b"fixture"), vision=False)

    def test_group_writable_artifact_is_refused(self):
        artifact = self.root / "unsafe.gguf"
        artifact.write_bytes(DATA)
        artifact.chmod(0o660)
        with self.assertRaisesRegex(ValueError, "UNSAFE_FILE"):
            m.regular(artifact)

    def open(self, f, h):
        self.assertEqual(f["path"], "fixture.gguf")
        return m.http.urlopen(
            m.http.Request("http://127.0.0.1:%d/" % self.s.server_port, headers=h),
            timeout=2,
        )

    def get(self, **kw):
        return m.acquire(self.root, self.p, self.open, "test", kw.get("reserve", 0), {})

    def test_reuse_conflict_quarantine(self):
        self.assertFalse(self.get()["reused"])
        self.assertTrue(self.get()["reused"])
        self.assertEqual(len(self.s.received), 1)
        f = self.root / "objects" / self.p["manifest"] / "fixture.gguf"
        f.chmod(0o600)
        f.write_bytes(b"oops")
        with self.assertRaisesRegex(ValueError, "QUARANTINED"):
            self.get()
        self.p["manifest"] = "c" * 64
        with self.assertRaisesRegex(ValueError, "CONFLICT"):
            self.get()

    def test_resume(self):
        self.s.mode = "truncate"
        self.get()
        self.assertEqual(self.s.received, [None, "bytes=8-"])

    def test_variants(self):
        for mode in ("ignore", "changed", 416):
            path = self.root / "file"
            state = self.root / "state"
            path.write_bytes(DATA[:3])
            m.save(state, dict(etag='"v1"', sha256=self.f["sha256"]))
            self.s.mode = mode
            m.stream(self.f, path, state, self.open, lambda *_: None)
            self.assertEqual(path.read_bytes(), DATA)

    def test_bad(self):
        for mode in ("wrong", 401, 403):
            self.s.mode = mode
            with self.assertRaises(ValueError):
                self.get()
        self.s.mode = ""
        with self.assertRaisesRegex(ValueError, "QUOTA"):
            self.get(reserve=10**24)
        self.f["sha256"] = "c" * 64
        self.p["manifest"] = "d" * 64
        with self.assertRaisesRegex(ValueError, "BAD_HASH"):
            m.acquire(self.root, self.p, self.open, "new", 0, {})
        self.assertFalse(any((self.root / "objects").iterdir()))

    def test_cancel_permission_busy(self):
        with patch.object(self, "open", side_effect=KeyboardInterrupt):
            with self.assertRaises(KeyboardInterrupt):
                self.get()
        with patch.object(m, "save", side_effect=PermissionError):
            with self.assertRaises(PermissionError):
                self.get()
        with m.lock(self.root / ".locks" / "store"):
            with self.assertRaises(BlockingIOError):
                self.get()
        self.assertFalse(self.s.received)

    def test_escape(self):
        self.f["path"] = "../file.gguf"
        with self.assertRaisesRegex(ValueError, "PATH"):
            self.get()
        self.f["path"] = "x-00001-of-00002.gguf"
        with self.assertRaisesRegex(ValueError, "SHARD"):
            self.get()
        self.f["path"] = "fixture.gguf"
        (self.root / "objects").symlink_to(self.root)
        with self.assertRaisesRegex(ValueError, "UNSAFE"):
            self.get()
        self.assertFalse(self.s.received)

    def test_host(self):
        with (
            patch.object(m, "ROOT", self.root / "model"),
            patch.object(m, "metadata") as check,
        ):
            with self.assertRaises((ValueError, OSError)):
                m.sync(None, self.p)
            check.assert_not_called()
        self.assertFalse(list(self.root.iterdir()))

    def test_metadata(self):
        release = m.manifest("a" * 64)
        self.assertEqual(release["expected_total_bytes"], 23668942016)
        self.assertEqual(
            release["selected_model_profiles"], ["qwen3-coder-30b", "qwen3.5-9b"]
        )
        for url in (
            "http://huggingface.co/x",
            "https://example.invalid/",
            "https://huggingface.co.example.invalid/x",
        ):
            with self.assertRaisesRegex(ValueError, "REDIRECT_DENIED"):
                m.SafeRedirect().redirect_request(None, None, 302, None, {}, url)
        with patch.object(m, "regular", side_effect=OSError(28, "ENOSPC")):
            with self.assertRaises(OSError):
                self.get()
        self.assertFalse(self.s.received)
        for p in m.read(m.HERE / "selection.json")["eligible"]:
            self.assertEqual(m.plan(p["model"], p["vision"])["manifest"], p["manifest"])
        with self.assertRaises(ValueError):
            m.plan("devstral-small-2-24b")
        with self.assertRaises(ValueError):
            m.plan("qwen3-coder-30b", True)


class Replacement(unittest.TestCase):
    def test_replacement(self):
        p=m.plan('qwen3-coder-30b',False)
        x=dict(plan='p',release='v',manifest=p['manifest'],model=p['model'],license=p['license'],reservedBytes=p['bytes'],acceptanceTask='sku',reason='adapter incompatible',existing='INCOMPATIBLE',inventorySha256='a'*64)
        m.replacement(x,p,'p','v')
        for patch in [dict(existing='PASS'),dict(reservedBytes=0),dict(manifest='a'*64),dict(reason=''),dict(license='changed'),dict(plan='old')]:
            with self.assertRaises(ValueError):m.replacement({**x,**patch},p,'p','v')
if __name__ == "__main__":
    unittest.main(verbosity=2)

