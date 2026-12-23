import http.server
import io
import json
import sys
import tempfile
import threading
import unittest
import urllib.error
import urllib.request
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))
import serve  # noqa: E402

# Synthetic tokens only (never real secrets).
FAKE_KEY = "qlk_v1_testkey123456_AbCdEfGhIjKlMnOpQrStUvWx"
FAKE_KEY_2 = "qlk_v1_existingkey99_ZzYyXxWwVvUuTtSsRrQqPpOo"
FAKE_SETUP = "qls_v1_testsetup1234_ZyXwVuTsRqPoNmLkJiHgFeDc"
FAKE_ASSIST = "qla_v1_testassist123_1234567890abcdefghijKLMN"


class FakeResp:
    def __init__(self, payload):
        self._bytes = json.dumps(payload).encode("utf-8")

    def read(self):
        return self._bytes

    def __enter__(self):
        return self

    def __exit__(self, *args):
        return False


def make_opener(setup_payload=None, origin_payload=None, origin_error=None):
    def opener(req, timeout=10):
        url = req.full_url
        if url.endswith("/v1/setup"):
            if isinstance(setup_payload, Exception):
                raise setup_payload
            return FakeResp(setup_payload)
        if "/v1/origin-check" in url:
            if origin_error is not None:
                raise origin_error
            return FakeResp(origin_payload)
        raise AssertionError(f"Unexpected URL: {url}")

    return opener


class ServeUnitTests(unittest.TestCase):
    def test_extract_token_formats(self):
        prompt = f"One-time setup token: \u200f{FAKE_SETUP}\u200e end"
        self.assertEqual(serve.extract_token(prompt), ("setup_token", FAKE_SETUP))
        self.assertEqual(serve.extract_token(f'window.QURANLAB_KEY = "{FAKE_KEY}";'), ("app_key", FAKE_KEY))
        self.assertEqual(serve.extract_token(f"QURANLAB_KEY={FAKE_KEY}"), ("app_key", FAKE_KEY))
        self.assertEqual(serve.extract_token(f"{FAKE_SETUP} {FAKE_KEY}"), ("app_key", FAKE_KEY))
        self.assertEqual(serve.extract_token(FAKE_ASSIST), ("assistant_token", FAKE_ASSIST))
        self.assertEqual(serve.extract_token("qlk_v1_..."), ("incomplete", None))
        self.assertEqual(serve.extract_token("no key here"), ("none", None))

    def test_local_api_guard(self):
        self.assertTrue(serve.is_valid_local_api_request("localhost:8771", "http://localhost:8771", "1", 8771))
        self.assertTrue(serve.is_valid_local_api_request("127.0.0.1:8771", "http://127.0.0.1:8771", "1", 8771))
        self.assertTrue(serve.is_valid_local_api_request("localhost:8771", None, "1", 8771))
        self.assertFalse(serve.is_valid_local_api_request("localhost:8771", "http://localhost:8771", "", 8771))
        self.assertFalse(serve.is_valid_local_api_request("evil.example", "http://evil.example", "1", 8771))
        self.assertFalse(serve.is_valid_local_api_request("localhost:8771", "https://evil.example", "1", 8771))

    def test_resolve_setup_prompt_saves_only_app_key(self):
        with tempfile.TemporaryDirectory() as td:
            kp = Path(td) / "quranlab-key.js"
            opener = make_opener(
                setup_payload={
                    "key_value": FAKE_KEY,
                    "key": {"id": "abc", "name": "Rased Test", "type": "web", "environment": "development", "origins": ["http://localhost:*"]},
                },
                origin_payload={"allowed": True, "why": "listed", "environment": "development", "origin": "http://localhost:8771"},
            )
            status, res = serve.resolve_and_save(f"Full prompt with {FAKE_SETUP}", "http://localhost:8771", key_path=kp, opener=opener)
            self.assertEqual(status, 200)
            self.assertTrue(res["ok"])
            self.assertEqual(res["source"], "setup_token")
            self.assertEqual(res["key"], FAKE_KEY)
            saved = kp.read_text(encoding="utf-8")
            self.assertIn(FAKE_KEY, saved)
            self.assertNotIn("qls_v1_", saved)

    def test_rejects_assistant_revoked_and_non_web_without_overwriting(self):
        with tempfile.TemporaryDirectory() as td:
            kp = Path(td) / "quranlab-key.js"
            serve.write_key_file(FAKE_KEY_2, key_path=kp)

            # Assistant token
            status, _ = serve.resolve_and_save(FAKE_ASSIST, "http://localhost:8771", key_path=kp)
            self.assertEqual(status, 400)
            self.assertIn(FAKE_KEY_2, kp.read_text(encoding="utf-8"))

            # Revoked direct key
            opener_revoked = make_opener(origin_payload={"allowed": False, "why": "key_revoked"})
            status, res = serve.resolve_and_save(FAKE_KEY, "http://localhost:8771", key_path=kp, opener=opener_revoked)
            self.assertEqual(status, 400)
            self.assertEqual(res["code"], "key_revoked")
            self.assertIn(FAKE_KEY_2, kp.read_text(encoding="utf-8"))

            # Non-web key from setup token
            opener_apps = make_opener(
                setup_payload={"key_value": FAKE_KEY, "key": {"name": "Mobile", "type": "apps", "environment": "production", "origins": []}},
                origin_payload={"allowed": False, "why": "not_a_web_key"},
            )
            status, res = serve.resolve_and_save(FAKE_SETUP, "http://localhost:8771", key_path=kp, opener=opener_apps)
            self.assertEqual(status, 400)
            self.assertEqual(res["code"], "not_a_web_key")
            self.assertIn(FAKE_KEY_2, kp.read_text(encoding="utf-8"))

    def test_offline_direct_key_saves_unchecked(self):
        with tempfile.TemporaryDirectory() as td:
            kp = Path(td) / "quranlab-key.js"
            opener = make_opener(origin_error=urllib.error.URLError("offline"))
            status, res = serve.resolve_and_save(FAKE_KEY, "http://localhost:8771", key_path=kp, opener=opener)
            self.assertEqual(status, 200)
            self.assertTrue(res["ok"])
            self.assertFalse(res["check"]["checked"])
            self.assertIn(FAKE_KEY, kp.read_text(encoding="utf-8"))

    def test_expired_setup_token_maps_error(self):
        with tempfile.TemporaryDirectory() as td:
            kp = Path(td) / "quranlab-key.js"
            err = urllib.error.HTTPError("https://api.quranlab.ai/v1/setup", 401, "Unauthorized", {}, io.BytesIO(b'{"error":"expired"}'))
            opener = make_opener(setup_payload=err)
            status, res = serve.resolve_and_save(FAKE_SETUP, "http://localhost:8771", key_path=kp, opener=opener)
            self.assertEqual(status, 400)
            self.assertEqual(res["code"], "token_expired")
            self.assertFalse(kp.exists())


class ServeHttpIntegrationTests(unittest.TestCase):
    def test_auto_migration_missing_key_and_clear(self):
        with tempfile.TemporaryDirectory() as td:
            root = Path(td)
            kp = root / "quranlab-key.js"
            opener = make_opener(
                setup_payload={
                    "key_value": FAKE_KEY,
                    "key": {"id": "k1", "name": "Dev Web", "type": "web", "environment": "development", "origins": ["http://localhost:*"]},
                },
                origin_payload={"allowed": True, "why": "listed", "environment": "development", "origin": "http://127.0.0.1"},
            )
            handler = serve.make_handler(root_dir=root, key_path=kp, opener=opener)
            srv = http.server.ThreadingHTTPServer(("127.0.0.1", 0), handler)
            port = srv.server_port
            th = threading.Thread(target=srv.serve_forever, daemon=True)
            th.start()
            try:
                base = f"http://127.0.0.1:{port}"
                # Missing quranlab-key.js returns 200 JS
                with urllib.request.urlopen(f"{base}/quranlab-key.js", timeout=5) as r:
                    self.assertEqual(r.status, 200)
                    self.assertIn("QURANLAB_KEY", r.read().decode("utf-8"))

                # Missing X-Rased-Local header is rejected
                req_no_hdr = urllib.request.Request(f"{base}/api/key")
                with self.assertRaises(urllib.error.HTTPError) as ctx:
                    urllib.request.urlopen(req_no_hdr, timeout=5)
                self.assertEqual(ctx.exception.code, 403)

                # Simulate misplaced qls_v1_ token inside quranlab-key.js -> auto-migrated on GET /api/key
                kp.write_text(f'window.QURANLAB_KEY = "{FAKE_SETUP}";\n', encoding="utf-8")
                req_get = urllib.request.Request(f"{base}/api/key?check=1", headers={"X-Rased-Local": "1"})
                with urllib.request.urlopen(req_get, timeout=5) as r:
                    data = json.loads(r.read().decode("utf-8"))
                self.assertTrue(data["configured"])
                self.assertTrue(data["migrated"])
                self.assertEqual(data["key"], FAKE_KEY)
                self.assertIn(FAKE_KEY, kp.read_text(encoding="utf-8"))
                self.assertNotIn("qls_v1_", kp.read_text(encoding="utf-8"))

                # Clear key via POST /api/key/clear
                req_clr = urllib.request.Request(f"{base}/api/key/clear", method="POST", data=b"{}", headers={"X-Rased-Local": "1"})
                with urllib.request.urlopen(req_clr, timeout=5) as r:
                    self.assertEqual(r.status, 200)
                self.assertEqual(serve.read_key_file(kp), ("none", None))

                # .wasm files are served with application/wasm MIME type
                wasm_dir = root / "vendor" / "tasmee"
                wasm_dir.mkdir(parents=True, exist_ok=True)
                (wasm_dir / "tasmee.wasm").write_bytes(b"\x00asm\x01\x00\x00\x00")
                with urllib.request.urlopen(f"{base}/vendor/tasmee/tasmee.wasm", timeout=5) as r:
                    self.assertEqual(r.status, 200)
                    self.assertEqual(r.headers.get("Content-Type"), "application/wasm")

                # Allowlist exposes only app assets and blocks unrelated files/dirs
                (root / "index.html").write_text("<h1>ok</h1>", encoding="utf-8")
                (root / "shared.js").write_text("// ok", encoding="utf-8")
                (root / "styles.css").write_text("body{}", encoding="utf-8")
                (root / "word-catalogue.json").write_text("{}", encoding="utf-8")
                (root / "CLAUDE.md").write_text("secret notes", encoding="utf-8")
                (root / "serve.py").write_text("# source", encoding="utf-8")
                (root / "XYZ13").mkdir(exist_ok=True)
                (root / "XYZ13" / "check.py").write_text("# unrelated", encoding="utf-8")
                (root / ".claude").mkdir(exist_ok=True)
                (root / ".claude" / "SKILL.md").write_text("# hidden", encoding="utf-8")

                for ok_path in ("/", "/index.html", "/shared.js", "/styles.css", "/word-catalogue.json"):
                    with urllib.request.urlopen(f"{base}{ok_path}", timeout=5) as r:
                        self.assertEqual(r.status, 200, ok_path)

                for blocked_path in ("/CLAUDE.md", "/serve.py", "/XYZ13/check.py", "/.claude/SKILL.md", "/../secret"):
                    with self.assertRaises(urllib.error.HTTPError, msg=blocked_path) as ctx:
                        urllib.request.urlopen(f"{base}{blocked_path}", timeout=5)
                    self.assertEqual(ctx.exception.code, 404, blocked_path)
            finally:
                srv.shutdown()
                srv.server_close()


if __name__ == "__main__":
    unittest.main()
