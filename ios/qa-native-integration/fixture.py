import base64
import hashlib
import json
import ssl
import sys
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.parse import parse_qs, urlencode, urlsplit


token = "t" * 43
ticket = "native-integration-fixture"
file_id = "00000000-0000-4000-8000-000000000001"


class Fixture(BaseHTTPRequestHandler):
    challenge = None

    def log_message(self, *_):
        pass

    def reply(self, body, content_type="text/html; charset=utf-8", code=200):
        self.send_response(code)
        self.send_header("Content-Type", content_type)
        self.send_header("Cache-Control", "no-store")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def do_GET(self):
        request = urlsplit(self.path)
        if request.path == "/":
            page = f"""<!doctype html>
              <html><meta name="viewport" content="width=device-width, initial-scale=1">
              <title>Native integration fixture</title><body>
                <h1 id="state">Test workspace</h1>
                <button id="login">Start synthetic sign-in</button>
                <button id="preview" hidden>Open test PDF</button>
                <script>
                  const identity = window.webkit?.messageHandlers?.bechatIdentity;
                  window.beChatNativeStatus = status => document.getElementById("state").textContent = status;
                  window.beChatNativeSession = async token => {{
                    if (token !== "{token}") return false;
                    document.getElementById("state").textContent = "Synthetic session active";
                    document.getElementById("login").hidden = true;
                    document.getElementById("preview").hidden = false;
                    return true;
                  }};
                  document.getElementById("login").onclick = () => identity.postMessage({{type:"login"}});
                  document.getElementById("preview").onclick = () => identity.postMessage({{
                    type:"document",id:"{file_id}",name:"Test-Native.pdf"
                  }});
                  identity?.postMessage({{type:"ready"}});
                </script>
              </body></html>"""
            self.reply(page.encode())
        elif request.path == "/auth/start":
            fields = parse_qs(request.query)
            if fields.get("client") != ["ios"] or len(fields.get("challenge", [""])[0]) != 43 or len(fields.get("nonce", [""])[0]) != 43:
                self.reply(b"Invalid request", code=400)
                return
            Fixture.challenge = fields["challenge"][0]
            callback = "bechat-auth://oauth/complete?" + urlencode({"ticket": ticket, "nonce": fields["nonce"][0]})
            self.send_response(302)
            self.send_header("Location", callback)
            self.end_headers()
            print("native auth challenge received; returned synthetic system callback", flush=True)
        elif request.path == "/api/files/" + file_id and self.headers.get("Authorization") == "Bearer " + token:
            path = Path(__file__).resolve().parents[2] / "tests" / "fixtures" / "workbook-preview.pdf"
            self.reply(path.read_bytes(), "application/pdf")
            print("native authenticated request returned the test PDF", flush=True)
        else:
            self.reply(b"", code=404)

    def do_POST(self):
        if self.path != "/auth/exchange":
            self.reply(b"", code=404)
            return
        data = json.loads(self.rfile.read(int(self.headers["Content-Length"])))
        digest = base64.urlsafe_b64encode(hashlib.sha256(data.get("verifier", "").encode()).digest()).decode().rstrip("=")
        if data.get("client") != "ios" or data.get("ticket") != ticket or digest != Fixture.challenge:
            self.reply(b"", code=401)
            return
        Fixture.challenge = None
        self.reply(json.dumps({"token": token}).encode(), "application/json")
        print("native ticket exchange and matching challenge verified", flush=True)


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
print("local HTTPS fixture ready", flush=True)
server.serve_forever()
