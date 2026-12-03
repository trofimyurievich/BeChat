#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/.."
image=$(docker build --quiet -f deploy/workbook.Dockerfile .)
docker run --rm -i --network none --read-only --init --memory 480m --pids-limit 90 \
  --tmpfs /tmp:size=144m,mode=1777 \
  --tmpfs /run/bechat-workbook:uid=1000,gid=1000,mode=0700 \
  "$image" /usr/bin/python3 -I - <<'PY'
import base64
import http.client
import json
from pathlib import Path
import socket
import subprocess
import sys
import time


def check_preview(response):
    assert response.status == 200, response.status
    assert response.getheader("Content-Type") == "application/pdf"
    sheets = json.loads(base64.urlsafe_b64decode(response.getheader("X-Workbook-Sheets")))
    assert len(sheets) == 1 and sheets[0]
    pdf = response.read()
    assert pdf.startswith(b"%PDF-") and pdf.rstrip().endswith(b"%%EOF")
    print(f"Calc produced {len(pdf)} PDF bytes from a single sheet.")


def main():
    path = Path("/run/bechat-workbook/preview.sock")
    worker = subprocess.Popen([sys.executable, "-I", "/opt/bechat/workbook_preview.py"])
    try:
        deadline = time.monotonic() + 10
        with socket.socket(socket.AF_UNIX) as client:
            client.settimeout(42)
            while True:
                try:
                    client.connect(str(path))
                    break
                except (FileNotFoundError, ConnectionRefusedError):
                    if worker.poll() is not None or time.monotonic() >= deadline:
                        raise
                    time.sleep(0.05)
            body = b"a,b\n1,2\n"
            client.sendall(b"POST /csv HTTP/1.0\r\nContent-Length: " +
                           str(len(body)).encode() + b"\r\n\r\n" + body)
            with http.client.HTTPResponse(client) as response:
                response.begin()
                check_preview(response)
    finally:
        worker.terminate()
        worker.wait(timeout=5)


if __name__ == "__main__":
    main()
PY
