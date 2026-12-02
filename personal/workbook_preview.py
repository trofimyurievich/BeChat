"""Render uploaded spreadsheets in the isolated, offline workbook container."""
import base64
import http.server
import json
import os
from pathlib import Path
import shutil
import socketserver
import subprocess
import sys
import tempfile
import time
import uuid

MAX_BYTES = 16 * 1024 * 1024
KINDS = {"xls", "xlsx", "xlsm", "xlsb", "xlt", "xltx", "xltm", "ods", "csv"}


def render(source, dest):
    import uno
    from com.sun.star.beans import PropertyValue
    from com.sun.star.connection import NoConnectException

    def prop(name, value):
        item=PropertyValue()
        item.Name=name
        item.Value=value
        return item

    directory = dest.parent
    pipe = "bechat_" + uuid.uuid4().hex
    soffice = subprocess.Popen(
        ["soffice", "--headless", "--invisible", "--norestore", "--nodefault", "--nofirststartwizard",
         "-env:UserInstallation=" + (directory / "profile").as_uri(),
         f"--accept=pipe,name={pipe};urp;StarOffice.ServiceManager"],
        stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL,
    )
    try:
        local = uno.getComponentContext()
        resolver = local.ServiceManager.createInstanceWithContext("com.sun.star.bridge.UnoUrlResolver", local)
        deadline = time.monotonic() + 10
        while True:
            try:
                context = resolver.resolve(f"uno:pipe,name={pipe};urp;StarOffice.ComponentContext")
                break
            except NoConnectException:
                if time.monotonic() > deadline or soffice.poll() is not None:
                    raise
                time.sleep(.15)
        desktop = context.ServiceManager.createInstanceWithContext("com.sun.star.frame.Desktop", context)
        book = desktop.loadComponentFromURL(source.as_uri(), "_blank", 0, (
            prop("Hidden", True), prop("ReadOnly", True), prop("Silent", True),
            prop("MacroExecutionMode", uno.getConstantByName("com.sun.star.document.MacroExecMode.NEVER_EXECUTE")),
            prop("UpdateDocMode", uno.getConstantByName("com.sun.star.document.UpdateDocMode.NO_UPDATE")),
        ))
        if not book or not book.supportsService("com.sun.star.sheet.SpreadsheetDocument"):
            raise ValueError("not a supported workbook")
        try:
            names=list(book.getSheets().getElementNames())
            if not names or len(names) > 100:
                raise ValueError("sheet count")
            options=uno.Any("[]com.sun.star.beans.PropertyValue", (
                prop("SinglePageSheets", True), prop("IsAddStream", False), prop("PDFViewSelection", 3),
            ))
            book.storeToURL(dest.as_uri(), (prop("FilterName","calc_pdf_Export"),prop("FilterData",options)))
            print(json.dumps(names))
        finally:
            book.close(True)
            desktop.terminate()
    finally:
        try:
            soffice.terminate()
            soffice.wait(3)
        except ProcessLookupError:
            pass
        except subprocess.TimeoutExpired:
            soffice.kill()
            soffice.wait()


class Handler(http.server.BaseHTTPRequestHandler):
    def log_message(self, fmt, *args):
        return

    def do_POST(self):
        kind=self.path.removeprefix("/")
        length=self.headers.get("Content-Length", "")
        if kind not in KINDS or not length.isdecimal() or not 0 < int(length) <= MAX_BYTES:
            self.send_error(400)
            return
        self.connection.settimeout(8)
        with tempfile.TemporaryDirectory(prefix="book-") as root:
            work=Path(root)
            source=work/("source."+kind)
            dest=work/"preview.pdf"
            source.write_bytes(self.rfile.read(int(length)))
            try:
                worker=subprocess.Popen([sys.executable,"-I",__file__,str(source),str(dest)],
                    stdout=subprocess.PIPE, stderr=subprocess.DEVNULL, start_new_session=True,
                    env={**os.environ,"HOME":root,"TMPDIR":root})
                try:
                    index,_=worker.communicate(timeout=36)
                except subprocess.TimeoutExpired:
                    os.killpg(worker.pid,9)
                    worker.communicate()
                    raise
                size=dest.stat().st_size
                if worker.returncode or not 0 < size <= MAX_BYTES:
                    raise ValueError("preview size")
                names=json.loads(index)
                header=base64.urlsafe_b64encode(json.dumps([n[:40] for n in names],ensure_ascii=False).encode()).decode()
            except (OSError,ValueError,subprocess.TimeoutExpired):
                self.send_error(422)
                return
            self.send_response(200)
            self.send_header("Content-Type","application/pdf")
            self.send_header("Content-Length",str(size))
            self.send_header("X-Workbook-Sheets",header)
            self.end_headers()
            with dest.open("rb") as file:
                shutil.copyfileobj(file,self.wfile,65536)


if __name__=="__main__":
    if len(sys.argv)==3:
        render(Path(sys.argv[1]),Path(sys.argv[2]))
    else:
        path="/run/bechat-workbook/preview.sock"
        Path(path).unlink(missing_ok=True)
        os.umask(0o077)
        with socketserver.UnixStreamServer(path,Handler) as server:
            server.serve_forever()
