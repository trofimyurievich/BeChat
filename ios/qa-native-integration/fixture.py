
import base64
import hashlib
import json
import mimetypes
import ssl
import sys
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.parse import parse_qs, unquote, urlencode, urlsplit

dist = Path(__file__).resolve().parents[2] / "dist"
token = "t" * 43
ticket = "native-touch-fixture"
profile = {"name":"Александра Серова", "role":"Менеджер", "crmUserId":"1"}
messages = [
    {"id":"start", "text":"Проверка работы действий сообщения", "side":"in", "at":"2026-12-03T10:00:00Z"},
    {"id":"witness", "text":"Фикстура действия https://example.test/long", "side":"in", "at":"2026-12-03T10:01:00Z"},
]
chats = [{"id":"qa", "name":"Анна Смирнова", "channel":"Telegram", "messages":messages}]


class Fixture(BaseHTTPRequestHandler):
    challenge = None
    def log_message(self, *_):
        pass

    def reply(self, body, content_type, status=200):
        self.send_response(status)
        self.send_header("Content-Type", content_type)
        self.send_header("Cache-Control", "no-store")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        if body:
            try:
                self.wfile.write(body)
            except (BrokenPipeError, ConnectionResetError):
                return

    def do_GET(self):
        target = urlsplit(self.path)
        if target.path in ("/", "/config.js", "/app.js", "/auth/start", "/api/state"):
            print(f"Workspace request: {target.path}", flush=True)
        if target.path == "/config.js":
            self.reply(b'window.BECHAT_CONFIG = {crmOrigin: "https://bechat-fixture.invalid", accountId: "501"};', "text/javascript")
            return
        if target.path == "/auth/start":
            fields = parse_qs(target.query)
            challenge = fields.get("challenge", [""])[0]
            nonce = fields.get("nonce", [""])[0]
            if fields.get("client") != ["ios"] or len(challenge) != 43 or len(nonce) != 43:
                self.reply(b"Invalid test OAuth parameters", "text/plain", 400)
                return
            Fixture.challenge = challenge
            self.send_response(302)
            self.send_header("Location", "bechat-auth://oauth/complete?" + urlencode({"ticket":ticket, "nonce":nonce}))
            self.send_header("Content-Length", "0")
            self.end_headers()
            return
        if target.path == "/api/state":
            if self.headers.get("Authorization") != "Bearer " + token:
                self.reply(b"{}", "application/json", 401)
                return
            selected = parse_qs(target.query).get("active", ["qa"])[0]
            self.reply(json.dumps({
                "selected":selected, "revision":"touch-ios", "profile":profile,
                "options":[], "templates":[], "channels":[], "chats":chats,
            }).encode(), "application/json")
            return
        if target.path == "/api/changes":
            self.reply(b"retry: 15000\n\n", "text/event-stream")
            return
        if target.path.startswith("/api/"):
            self.reply(b'{"items":[],"more":false}', "application/json")
            return
        if target.path == "/":
            bootstrap = ("<script>document.addEventListener('DOMContentLoaded',()=>"
                         "window.beChatNativeSession(" + json.dumps(token) + ")); </script>")
            page = (dist / "index.html").read_text(encoding="utf-8")
            self.reply(page.replace("</body>", bootstrap + "</body>").encode("utf-8"), "text/html; charset=utf-8")
            return
        relative = "index.html" if target.path == "/" else unquote(target.path.removeprefix("/"))
        asset = (dist / relative).resolve()
        if not asset.is_relative_to(dist) or not asset.is_file():
            self.reply(b"", "text/plain", 404)
            return
        self.reply(asset.read_bytes(), mimetypes.guess_type(asset)[0] or "application/octet-stream")

    def do_POST(self):
        if self.path == "/auth/exchange":
            fields = json.loads(self.rfile.read(int(self.headers["Content-Length"])))
            digest = hashlib.sha256(fields.get("verifier", "").encode()).digest()
            challenge = base64.urlsafe_b64encode(digest).decode().rstrip("=")
            if fields.get("client") != "ios" or fields.get("ticket") != ticket or challenge != Fixture.challenge:
                self.reply(b"{}", "application/json", 401)
                return
            Fixture.challenge = None
            self.reply(json.dumps({"token":token}).encode(), "application/json")
            print("Local native OAuth and PKCE verified", flush=True)
            return
        print("Unexpected fixture mutation:", urlsplit(self.path).path, flush=True)
        self.reply(b"{}", "application/json", 405)


class FixtureServer(ThreadingHTTPServer):
    def __init__(self, address, certificate, key):
        super().__init__(address, Fixture)
        self.context = ssl.SSLContext(ssl.PROTOCOL_TLS_SERVER)
        self.context.load_cert_chain(certificate, key)

    def process_request_thread(self, request, client_address):
        request.settimeout(8)
        try:
            secure = self.context.wrap_socket(request, server_side=True)
        except OSError:
            request.close()
            return
        super().process_request_thread(secure, client_address)


server = FixtureServer(("127.0.0.1", 10443), sys.argv[1], sys.argv[2])
print("BeChat source assets served over loopback HTTPS", flush=True)
server.serve_forever()
