"""Serves the repository on this computer only (127.0.0.1) for Rased, the recitation timing tool, telling the browser to check
every file again each time (Cache-Control: no-cache), so that an updated tool is never run from an old copy.
Also provides a localhost-only API to recognize Quran Lab keys or setup prompts, fetch the real app key (qlk_v1_...)
from a one-time setup token (qls_v1_...), verify origins, and atomically save ONLY the app key to quranlab-key.js.
Usage, from the repository's root: python serve.py [port] (the page: http://localhost:8771/)"""
import http.server
import json
import os
from pathlib import Path
import re
import socket
import sys
import urllib.error
import urllib.parse
import urllib.request

ROOT = Path(__file__).resolve().parent
KEY_FILE = ROOT / "quranlab-key.js"
QURANLAB_API = "https://api.quranlab.ai"
SKILL_VERSION = "3.1.35"

INVISIBLE_RE = re.compile(r"[\u200b-\u200f\u202a-\u202e\u2066-\u2069\ufeff]")
APP_KEY_RE = re.compile(r"(?<![A-Za-z0-9_-])(qlk_v1_[A-Za-z0-9_-]{16,128})(?![A-Za-z0-9_-])")
SETUP_TOKEN_RE = re.compile(r"(?<![A-Za-z0-9_-])(qls_v1_[A-Za-z0-9_-]{16,128})(?![A-Za-z0-9_-])")
ASSISTANT_TOKEN_RE = re.compile(r"(?<![A-Za-z0-9_-])(qla_v1_[A-Za-z0-9_-]{16,128})(?![A-Za-z0-9_-])")
INCOMPLETE_RE = re.compile(r"(?<![A-Za-z0-9_-])ql[ksa]_v1_(?:[A-Za-z0-9_-]{0,15})(?![A-Za-z0-9_-])")
ANY_PREFIX_RE = re.compile(r"(?<![A-Za-z0-9_-])ql[ksa]_v1_")
STRICT_APP_KEY_RE = re.compile(r"^qlk_v1_[A-Za-z0-9_-]{16,128}$")

MAX_BODY_BYTES = 65536


def extract_token(text):
    """Extract a Quran Lab token or key from arbitrary prose or setup text.
    Returns (kind, value) where kind is one of: app_key, setup_token, assistant_token, incomplete, none."""
    clean = INVISIBLE_RE.sub("", str(text or ""))
    if not clean.strip():
        return ("none", None)

    m = APP_KEY_RE.search(clean)
    if m:
        return ("app_key", m.group(1))

    m = SETUP_TOKEN_RE.search(clean)
    if m:
        return ("setup_token", m.group(1))

    m = ASSISTANT_TOKEN_RE.search(clean)
    if m:
        return ("assistant_token", m.group(1))

    if INCOMPLETE_RE.search(clean) or ANY_PREFIX_RE.search(clean):
        return ("incomplete", None)

    return ("none", None)


def read_key_file(key_path=KEY_FILE):
    """Read quranlab-key.js and return extract_token() on its contents."""
    p = Path(key_path)
    if not p.exists():
        return ("none", None)
    try:
        content = p.read_text(encoding="utf-8")
    except OSError:
        return ("none", None)
    return extract_token(content)


def _atomic_write(path, content):
    p = Path(path)
    p.parent.mkdir(parents=True, exist_ok=True)
    tmp = p.with_suffix(".js.tmp")
    tmp.write_text(content, encoding="utf-8")
    os.replace(tmp, p)


def write_key_file(app_key, key_path=KEY_FILE):
    """Atomically write a validated qlk_v1_... app key into quranlab-key.js."""
    if not isinstance(app_key, str) or not STRICT_APP_KEY_RE.match(app_key):
        raise ValueError("Refusing to write non-app key to quranlab-key.js")
    content = (
        "// Quran Lab web key for this computer (git-ignored). Never commit this file.\n"
        f"window.QURANLAB_KEY = {json.dumps(app_key)};\n"
    )
    _atomic_write(key_path, content)


def clear_key_file(key_path=KEY_FILE):
    """Atomically clear quranlab-key.js."""
    content = (
        "// Quran Lab web key for this computer (git-ignored). Never commit this file.\n"
        'window.QURANLAB_KEY = "";\n'
    )
    _atomic_write(key_path, content)


def _extract_error_message(http_err):
    try:
        raw = http_err.read().decode("utf-8", errors="replace")
        data = json.loads(raw)
        if isinstance(data, dict):
            return str(data.get("message") or data.get("error") or "")
    except Exception:
        pass
    return ""


def fetch_from_setup_token(setup_token, opener=urllib.request.urlopen):
    """Exchange/query GET /v1/setup with a qls_v1_... token to retrieve the real qlk_v1_... key and safe metadata."""
    req = urllib.request.Request(
        f"{QURANLAB_API}/v1/setup",
        headers={
            "Authorization": f"Bearer {setup_token}",
            "x-quranlab-skill": SKILL_VERSION,
            "Accept": "application/json",
            "User-Agent": "Rased/1.0",
        },
        method="GET",
    )
    try:
        with opener(req, timeout=15) as resp:
            data = json.loads(resp.read().decode("utf-8"))
    except urllib.error.HTTPError as e:
        if e.code in (401, 403, 404, 410):
            return {
                "ok": False,
                "code": "token_expired",
                "message": "رمز الإعداد منتهي الصلاحية أو غير صالح. انسخ نص إعداد جديد من sdk.quranlab.ai.",
            }
        if e.code == 429:
            return {
                "ok": False,
                "code": "rate_limited",
                "message": "تم تجاوز حد الطلبات مؤقتًا لدى Quran Lab. حاول مرة أخرى بعد قليل.",
            }
        extra = _extract_error_message(e)
        return {
            "ok": False,
            "code": "setup_api_error",
            "message": f"تعذّر جلب المفتاح من Quran Lab (HTTP {e.code})" + (f": {extra}" if extra else "."),
        }
    except Exception:
        return {
            "ok": False,
            "code": "needs_connection",
            "message": "تعذّر الاتصال بخادم Quran Lab لجلب المفتاح. تأكد من الإنترنت وحاول مرة أخرى.",
        }

    app_key = data.get("key_value") if isinstance(data, dict) else None
    if not isinstance(app_key, str) or not STRICT_APP_KEY_RE.match(app_key):
        return {
            "ok": False,
            "code": "invalid_setup_response",
            "message": "لم يُرجع خادم Quran Lab مفتاح تطبيق صالحًا (qlk_v1).",
        }

    k = data.get("key") if isinstance(data.get("key"), dict) else {}
    origins = k.get("origins") if isinstance(k.get("origins"), list) else []
    meta = {
        "id": k.get("id"),
        "name": k.get("name"),
        "type": k.get("type"),
        "environment": k.get("environment"),
        "origins": [str(o) for o in origins],
    }
    return {"ok": True, "key": app_key, "meta": meta}


def check_origin(app_key, origin, opener=urllib.request.urlopen):
    """Check whether app_key is allowed for the given local origin via GET /v1/origin-check."""
    url = f"{QURANLAB_API}/v1/origin-check?key={urllib.parse.quote(app_key, safe='')}"
    req = urllib.request.Request(
        url,
        headers={
            "Origin": origin,
            "Accept": "application/json",
            "User-Agent": "Rased/1.0",
        },
        method="GET",
    )
    try:
        with opener(req, timeout=10) as resp:
            data = json.loads(resp.read().decode("utf-8"))
        if not isinstance(data, dict):
            return {"checked": False, "error": "استجابة غير متوقعة من فحص النطاق."}
        return {
            "checked": True,
            "allowed": bool(data.get("allowed")),
            "why": data.get("why"),
            "environment": data.get("environment"),
            "origin": data.get("origin") or origin,
        }
    except urllib.error.HTTPError as e:
        return {"checked": False, "error": f"تعذّر فحص النطاق (HTTP {e.code})."}
    except Exception:
        return {"checked": False, "error": "تعذّر الوصول إلى Quran Lab للتحقق من المفتاح الآن."}


def _arabic_why_message(why):
    return {
        "key_unknown": "المفتاح غير معروف لدى Quran Lab. تأكد من نسخه كاملًا.",
        "key_revoked": "تم إلغاء هذا المفتاح من حسابك في Quran Lab.",
        "not_a_web_key": "هذا المفتاح ليس من نوع Web. يحتاج راصد إلى مفتاح تطوير للويب.",
    }.get(why, "المفتاح غير صالح لهذا التشغيل.")


def resolve_and_save(text, origin, key_path=KEY_FILE, opener=urllib.request.urlopen):
    """Parse arbitrary text, resolve setup tokens via Quran Lab API if needed, check origin,
    and atomically save ONLY a valid qlk_v1_... key to key_path. Returns (http_status, payload)."""
    kind, token = extract_token(text)

    if kind == "none":
        return (
            400,
            {
                "ok": False,
                "code": "no_key_found",
                "message": "لم يُعثر على مفتاح Quran Lab (qlk_v1) أو رمز إعداد (qls_v1) في النص الملصق.",
            },
        )
    if kind == "incomplete":
        return (
            400,
            {
                "ok": False,
                "code": "incomplete_key",
                "message": "المفتاح أو الرمز يبدو ناقصًا أو غير مكتمل. انسخ النص كاملًا من sdk.quranlab.ai.",
            },
        )
    if kind == "assistant_token":
        return (
            400,
            {
                "ok": False,
                "code": "assistant_token",
                "message": "هذا رمز تسجيل دخول للمساعد (qla_v1) وليس مفتاح التطبيق. الصق نص الإعداد الكامل أو مفتاح التطبيق (qlk_v1).",
            },
        )

    if kind == "setup_token":
        fetched = fetch_from_setup_token(token, opener=opener)
        if not fetched.get("ok"):
            return (502 if fetched.get("code") == "needs_connection" else 400, fetched)
        app_key = fetched["key"]
        meta = fetched["meta"]
        if meta.get("type") and meta["type"] != "web":
            return (
                400,
                {
                    "ok": False,
                    "code": "not_a_web_key",
                    "message": "مفتاح الإعداد هذا ليس مفتاح ويب (Web). يحتاج راصد إلى مفتاح تطوير للويب.",
                },
            )
        check = check_origin(app_key, origin, opener=opener)
        write_key_file(app_key, key_path=key_path)
        return (
            200,
            {
                "ok": True,
                "source": "setup_token",
                "key": app_key,
                "meta": meta,
                "check": check,
                "saved": True,
            },
        )

    # kind == "app_key"
    app_key = token
    check = check_origin(app_key, origin, opener=opener)
    if check.get("checked") and check.get("why") in ("key_unknown", "key_revoked", "not_a_web_key"):
        return (
            400,
            {
                "ok": False,
                "code": check["why"],
                "check": check,
                "message": _arabic_why_message(check["why"]),
            },
        )
    write_key_file(app_key, key_path=key_path)
    return (
        200,
        {
            "ok": True,
            "source": "app_key",
            "key": app_key,
            "meta": None,
            "check": check,
            "saved": True,
        },
    )


def is_valid_local_api_request(host, origin, custom_header, port):
    """Strict localhost + same-origin + custom-header guard against cross-site requests."""
    h = (host or "").strip().lower()
    allowed_hosts = {f"localhost:{port}", f"127.0.0.1:{port}", "localhost", "127.0.0.1"}
    if h not in allowed_hosts:
        return False
    if (custom_header or "").strip() != "1":
        return False
    if origin:
        o = origin.strip().lower().rstrip("/")
        if o not in (f"http://localhost:{port}", f"http://127.0.0.1:{port}"):
            return False
    return True


def is_allowed_static_path(url_path):
    """Strict allowlist so the local server exposes only Rased application assets,
    never unrelated user folders or project notes in the same directory."""
    if not isinstance(url_path, str):
        return False
    decoded = urllib.parse.unquote(url_path)
    if "\x00" in decoded or "\\" in decoded:
        return False
    parts = [p for p in decoded.split("/") if p]
    if any(p == ".." or p == "." for p in parts):
        return False
    if not parts:
        return True
    # Block dotfiles/dotdirs everywhere
    if any(p.startswith(".") for p in parts):
        return False
    if len(parts) == 1:
        name = parts[0].lower()
        return (
            name in ("index.html", "word-catalogue.json", "favicon.ico")
            or name.endswith(".js")
            or name.endswith(".css")
        )
    if parts[0] in ("vendor", "tests"):
        return True
    return False


def make_handler(root_dir=ROOT, key_path=KEY_FILE, opener=urllib.request.urlopen):
    root_dir = Path(root_dir).resolve()
    key_path = Path(key_path).resolve()

    class Handler(http.server.SimpleHTTPRequestHandler):
        extensions_map = {
            **http.server.SimpleHTTPRequestHandler.extensions_map,
            ".wasm": "application/wasm",
            ".mjs": "application/javascript; charset=utf-8",
        }

        def __init__(self, *args, **kwargs):
            super().__init__(*args, directory=str(root_dir), **kwargs)

        def log_message(self, format, *args):
            # Avoid logging query strings or bodies for /api/* routes (zero secret leakage).
            parsed_path = urllib.parse.urlsplit(getattr(self, "path", "") or "").path
            if parsed_path.startswith("/api/"):
                sys.stderr.write(f"[rased-api] {self.command} {parsed_path}\n")
                return
            super().log_message(format, *args)

        def end_headers(self):
            parsed_path = urllib.parse.urlsplit(getattr(self, "path", "") or "").path
            if parsed_path == "/quranlab-key.js" or parsed_path.startswith("/api/"):
                self.send_header("Cache-Control", "no-store")
            else:
                self.send_header("Cache-Control", "no-cache")
            super().end_headers()

        def _send_json(self, status, payload):
            body = json.dumps(payload, ensure_ascii=False).encode("utf-8")
            self.send_response(status)
            self.send_header("Content-Type", "application/json; charset=utf-8")
            self.send_header("Content-Length", str(len(body)))
            self.end_headers()
            try:
                self.wfile.write(body)
            except (BrokenPipeError, ConnectionAbortedError, ConnectionResetError):
                # The user navigated away while the local API was responding.
                self.close_connection = True

        def _request_origin(self):
            origin = self.headers.get("Origin")
            port = self.server.server_port
            if origin:
                return origin.strip().rstrip("/")
            host = (self.headers.get("Host") or f"localhost:{port}").strip()
            return f"http://{host}"

        def _guard_api(self):
            port = self.server.server_port
            ok = is_valid_local_api_request(
                self.headers.get("Host"),
                self.headers.get("Origin"),
                self.headers.get("X-Rased-Local"),
                port,
            )
            if not ok:
                self._send_json(
                    403,
                    {
                        "ok": False,
                        "code": "forbidden",
                        "message": "غير مسموح بهذا الطلب من خارج الواجهة المحلية لراصد.",
                    },
                )
            return ok

        def do_GET(self):
            parsed = urllib.parse.urlsplit(self.path)
            path = parsed.path

            if path == "/quranlab-key.js" and not key_path.exists():
                body = b'window.QURANLAB_KEY = window.QURANLAB_KEY || "";\n'
                self.send_response(200)
                self.send_header("Content-Type", "application/javascript; charset=utf-8")
                self.send_header("Content-Length", str(len(body)))
                self.end_headers()
                self.wfile.write(body)
                return

            if path == "/api/key":
                if not self._guard_api():
                    return
                qs = urllib.parse.parse_qs(parsed.query)
                want_check = qs.get("check", ["0"])[0] == "1"
                origin = self._request_origin()
                kind, val = read_key_file(key_path)

                if kind == "setup_token":
                    status, res = resolve_and_save(val, origin, key_path=key_path, opener=opener)
                    if status == 200 and res.get("ok"):
                        self._send_json(
                            200,
                            {
                                "ok": True,
                                "configured": True,
                                "migrated": True,
                                "key": res["key"],
                                "meta": res.get("meta"),
                                "check": res.get("check"),
                            },
                        )
                        return
                    self._send_json(
                        200,
                        {
                            "ok": True,
                            "configured": False,
                            "migrated": False,
                            "key": "",
                            "migration_error": res.get("message") or "تعذّر تحويل رمز الإعداد إلى مفتاح التطبيق.",
                            "migration_code": res.get("code"),
                        },
                    )
                    return

                if kind == "app_key":
                    check = check_origin(val, origin, opener=opener) if want_check else None
                    self._send_json(
                        200,
                        {
                            "ok": True,
                            "configured": True,
                            "migrated": False,
                            "key": val,
                            "check": check,
                        },
                    )
                    return

                self._send_json(200, {"ok": True, "configured": False, "migrated": False, "key": ""})
                return

            if not is_allowed_static_path(path):
                self.send_error(404, "Not found")
                return

            super().do_GET()

        def do_POST(self):
            parsed = urllib.parse.urlsplit(self.path)
            path = parsed.path

            if path == "/api/key/resolve":
                if not self._guard_api():
                    return
                try:
                    length = int(self.headers.get("Content-Length") or "0")
                except ValueError:
                    length = -1
                if length < 0 or length > MAX_BODY_BYTES:
                    self._send_json(
                        400,
                        {"ok": False, "code": "invalid_body", "message": "حجم النص المرسل غير صالح."},
                    )
                    return
                try:
                    raw = self.rfile.read(length) if length else b"{}"
                    data = json.loads(raw.decode("utf-8"))
                except Exception:
                    self._send_json(
                        400,
                        {"ok": False, "code": "invalid_json", "message": "تعذّر قراءة بيانات الطلب."},
                    )
                    return
                text = data.get("text", "") if isinstance(data, dict) else ""
                if not isinstance(text, str):
                    self._send_json(
                        400,
                        {"ok": False, "code": "invalid_body", "message": "النص المرسل يجب أن يكون نصًّا."},
                    )
                    return
                status, res = resolve_and_save(text, self._request_origin(), key_path=key_path, opener=opener)
                self._send_json(status, res)
                return

            if path == "/api/key/clear":
                if not self._guard_api():
                    return
                clear_key_file(key_path)
                self._send_json(200, {"ok": True})
                return

            self._send_json(404, {"ok": False, "code": "not_found", "message": "المسار غير موجود."})

    return Handler


if __name__ == "__main__":
    port = int(sys.argv[1]) if len(sys.argv) > 1 else 8771
    # Rased already running (its window opened twice): Windows lets a second server take the same port and gives it nothing,
    # so a second window stood empty beside the one serving (Ahmad, 11 Dec). The page opened is served by the first.
    with socket.socket() as s:
        s.settimeout(1)
        if s.connect_ex(("127.0.0.1", port)) == 0:
            print("Rased is already running at http://localhost:%d/ in its other window; this one is not needed." % port)
            sys.exit(0)
    http.server.ThreadingHTTPServer(("127.0.0.1", port), make_handler()).serve_forever()
