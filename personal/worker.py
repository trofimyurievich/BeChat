"""One local messenger client per BeChat account. Only the parent process uses this pipe."""
import asyncio
import base64
import io
import json
import logging
import sqlite3
import os
from pathlib import Path
import sys
from traceback import extract_tb
from datetime import datetime, timezone

# Some native libraries write pairing codes to stdout. Keep the protocol separate.
out = os.fdopen(os.dup(sys.stdout.fileno()), "w", encoding="utf-8", buffering=1)
with open(os.devnull, "w") as quiet:
    os.dup2(quiet.fileno(), 1)
logging.disable(logging.CRITICAL)
os.umask(0o077)

def emit(event_type, **payload):
    out.write(json.dumps({"type": event_type, **payload}, ensure_ascii=True) + "\n")

def qr(value):
    import qrcode
    image = qrcode.make(value.decode() if isinstance(value, bytes) else str(value))
    data = io.BytesIO()
    image.save(data, format="PNG")
    emit("prompt", mode="qr", image=base64.b64encode(data.getvalue()).decode())

def message(peer, remote, name, text, outgoing, when, history=False, attachment=None, media=None, reply=None,
            formats=None, content=None, forwarded=None):
    if peer is None or remote is None or not (text or attachment or media or content):
        return
    if isinstance(when, (int, float)):
        when = datetime.fromtimestamp(when / (1000 if when > 10**11 else 1), timezone.utc)
    at = when.astimezone(timezone.utc).isoformat() if isinstance(when, datetime) else None
    emit("message", peer=str(peer), remote=str(remote), name=str(name or peer)[:200],
         text=str(text or "")[:16000], outgoing=bool(outgoing), at=at, history=history, file=attachment, media=media,
         reply=reply, formats=formats, content=content, forwarded=forwarded)

class Runtime:
    def __init__(self, directory, recent):
        self.dir = Path(directory)
        self.dir.mkdir(mode=0o700, parents=True, exist_ok=True)
        self.recent = recent
        self.answer = asyncio.Queue(maxsize=1)
        self.active = False
        self.client = None
        self.connected = asyncio.Event()
        self.checkpoints = sqlite3.connect(self.dir / "history.sqlite", isolation_level=None)
        self.checkpoints.execute("CREATE TABLE IF NOT EXISTS cursors(peer TEXT PRIMARY KEY, newest INTEGER)")
        self.profiles = set()
        self.checks = {}
        self.check_id = 0

    async def in_deal(self, peer, phone=None, username=None, user_id=None):
        for delay in (1, 4, 12):
            try:
                return await self.check_deal(peer, phone, username, user_id)
            except (asyncio.TimeoutError, ConnectionError):
                await asyncio.sleep(delay)
        return await self.check_deal(peer, phone, username, user_id)

    async def check_deal(self, peer, phone, username, user_id):
        # Only identity fields cross the local pipe before CRM verification.
        self.check_id += 1
        key = self.check_id
        future = asyncio.get_running_loop().create_future()
        self.checks[key] = future
        try:
            emit("deal_check", check=key, peer=str(peer), phone=str(phone or ""),
                 username=username, userId=str(user_id or ""))
            result = await asyncio.wait_for(future, 60)
            if result is None:
                raise ConnectionError("CRM verification unavailable")
            return result is True
        finally:
            self.checks.pop(key, None)

    def cursor(self, peer):
        row = self.checkpoints.execute("SELECT newest FROM cursors WHERE peer=?", (str(peer),)).fetchone()
        return row[0] if row else 0

    def advance(self, peer, newest):
        self.checkpoints.execute("INSERT INTO cursors VALUES(?,?) ON CONFLICT(peer) DO UPDATE SET newest=max(newest,excluded.newest)", (str(peer), newest))

    async def history_task(self, collect):
        while True:
            try:
                await collect()
                emit("history_complete")
                return
            except Exception as exc:
                frame=extract_tb(exc.__traceback__)[-1]
                emit("history_error", reason=type(exc).__name__, where=Path(frame.filename).name+":"+str(frame.lineno),
                     missing=exc.name if isinstance(exc,AttributeError) else None)
                await asyncio.sleep(35)

    @staticmethod
    def profile_picture(picture, size=80, *, crop=True):
        from PIL import Image, ImageOps
        photo = None
        if picture and len(picture) <= 8 * 1024 * 1024:
            try:
                with Image.open(io.BytesIO(picture)) as im:
                    if im.width * im.height <= 20000000:
                        if crop:
                            image = ImageOps.fit(im.convert("RGB"), (size, size))
                        else:
                            image = ImageOps.exif_transpose(im).convert("RGB")
                            image.thumbnail((size, size), Image.Resampling.LANCZOS)
                        data = io.BytesIO()
                        image.save(data, format="JPEG", quality=80 if crop else 88, optimize=not crop)
                        photo = base64.b64encode(data.getvalue()).decode()
            except (ValueError, OSError, Image.DecompressionBombError):
                pass
        return photo

    def profile(self, peer, name=None, phone=None, picture=None, username=None, user_id=None):
        emit("profile", peer=str(peer), name=name, phone=str(phone or ""), photo=self.profile_picture(picture), **({"username": username} if username is not None else {}),
             **({"userId": str(user_id)} if user_id is not None else {}))


    def ready(self, identity, label):
        if not identity:
            raise ValueError("missing account identity")
        self.active = True
        self.connected.set()
        emit("ready", identity=str(identity), label=str(label or identity)[:160])

    async def password(self):
        emit("prompt", mode="password")
        return await asyncio.wait_for(self.answer.get(), 150)

    async def resolve(self, peer):
        return str(peer)

async def run():
    from clients import Telegram, WhatsApp, Max
    from vk_account import VK
    kind, directory, recent = sys.argv[1:4]
    worker = {"Telegram": Telegram, "WhatsApp": WhatsApp, "MAX": Max, "ВКонтакте": VK}[kind](directory, recent == "1")
    background = set()

    async def read_metadata(data):
        try:
            if data["op"] == "presence":
                result = await asyncio.wait_for(worker.watch_presence(data["peer"]), 7)
            elif data["op"] == "contact_photo":
                picture = await asyncio.wait_for(worker.contact_photo(data["peer"]), 11)
                result = await asyncio.to_thread(worker.profile_picture, picture, 1280, crop=False)
            elif data["op"] == "refresh_reactions":
                result = await asyncio.wait_for(worker.refresh_reactions(data["peer"],data["ids"]),15)
            elif data["op"] == "media":
                result = await worker.media_url(data["peer"],data["messageId"],data["slot"])
            elif data["op"] == "sync_history":
                result = await asyncio.wait_for(worker.sync_history(data["peer"]), 900)
            else:
                result = await asyncio.wait_for(worker.recover_media(data["peer"],data["ids"]), 27)
            emit("result", request=data.get("request"), value=result)
        except Exception as exc:
            emit("result", request=data.get("request"), error=type(exc).__name__)

    async def read_commands():
        while True:
            line = await asyncio.to_thread(sys.stdin.buffer.readline)
            if not line:
                return
            try:
                data = json.loads(line)
                op = data.get("op")
                if op == "deal_checked":
                    pending = worker.checks.get(data.get("check"))
                    if pending and not pending.done():
                        pending.set_result(data.get("allowed"))
                    continue
                if op == "answer":
                    if not worker.answer.full():
                        worker.answer.put_nowait(data["answer"])
                    result = True
                elif op == "resolve" and worker.active:
                    result = await worker.resolve(data["peer"])
                elif op == "own_profile" and worker.active:
                    result = await worker.own_profile()
                elif op == "identify_max" and worker.active:
                    result = await worker.identify_max(data["peer"])
                elif op in ("recover_media","presence","contact_photo","sync_history","refresh_reactions","media") and worker.active:
                    if len(background) >= 4:
                        emit("result", request=data.get("request"), error="MetadataBusy")
                    else:
                        task=asyncio.create_task(read_metadata(data))
                        background.add(task)
                        task.add_done_callback(background.discard)
                    continue
                elif op == "send" and worker.active:
                    options = {"formats": data.get("formats") or []} if kind in ("Telegram","MAX") else {}
                    if kind in ("Telegram","MAX","WhatsApp") and data.get("replyTo"):
                        options["reply_to"] = data["replyTo"]
                    if kind=="MAX" and data.get("nativeCard"):
                        options["native_card"] = True
                    result = await worker.send(data["peer"], data["text"], data.get("file"), **options)
                elif op == "logout":
                    try:
                        await asyncio.wait_for(worker.logout(), 6)
                    finally:
                        emit("result", request=data.get("request"), value=True)
                    return
                else:
                    raise ValueError("inactive")
                emit("result", request=data.get("request"), value=result)
            except Exception as exc:
                emit("result", request=data.get("request"), error=type(exc).__name__)
    connection = asyncio.create_task(worker.start())
    controls = asyncio.create_task(read_commands())
    done, pending = await asyncio.wait([connection, controls], return_when=asyncio.FIRST_COMPLETED)
    for task in pending | background:
        task.cancel()
    for task in done:
        if not task.cancelled() and task.exception():
            error = task.exception()
            reason = type(error).__name__
            # Only report diagnostic categories, never provider payloads or credentials.
            if reason == "ApiError":
                category = str(getattr(error, "error", "")).lower()
                if "limit" in category or "frequent" in category or "flood" in category:
                    reason = "RateLimit"
                elif "code" in category:
                    reason = "CodeRejected"
            if reason == "PairingFailure":
                reason = error.reason
            emit("error", reason=reason, opcode=getattr(error,"opcode",None))
    # stdin may be blocked in a thread after a network disconnect. All sessions are durable.
    out.flush()
    os._exit(0)

if __name__ == "__main__":
    # Provider modules import these functions from the running program.
    sys.modules["worker"] = sys.modules[__name__]
    asyncio.run(run())
