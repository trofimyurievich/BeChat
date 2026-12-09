import json
from pathlib import Path
import subprocess
import sys
import unittest


PERSONAL = Path(__file__).resolve().parents[1] / "personal"


class MaxContentTest(unittest.TestCase):
    def run_worker_code(self, code):
        lines = subprocess.check_output([sys.executable, "-B", "-c", code], cwd=PERSONAL)
        return [json.loads(line) for line in lines.splitlines()]

    def test_max_reads_forwarded_photo_from_delivered_message(self):
        events = self.run_worker_code("""
import asyncio
from types import SimpleNamespace as Record
from clients import Max

photo = Record(type="PHOTO", base_url="https://example.test/forwarded.jpg")
source = Record(link=None, attaches=[photo])
forwarded = Record(link=Record(type="FORWARD", message=source), attaches=[])
reply = Record(link=Record(type="REPLY", message=source), attaches=[])
assert Max.forwarded_content(forwarded) == [forwarded, source]
assert Max.forwarded_content(reply) == [reply]
assert Max.media_info(photo)["kind"] == "photo"

class Client:
    async def get_message(self, chat, message):
        assert (chat, message) == (10, 20)
        return forwarded

runtime = Record(client=Client(), forwarded_content=Max.forwarded_content)
assert asyncio.run(Max.media_url(runtime, 10, 20, 0)) == photo.base_url
""")
        self.assertEqual(events, [])

    def test_max_reconciles_a_missing_message_with_a_known_control(self):
        events = self.run_worker_code("""
import asyncio
from types import SimpleNamespace as Record
from clients import Max

class Client:
    async def get_chat(self, chat):
        return Record(id=chat, is_dialog=True)
    async def fetch_history(self, chat, backward):
        return [Record(id=1, status=None), Record(id=2, status=None)]
    async def get_messages(self, chat, ids):
        assert ids == [3, 1]
        return [Record(id=1, status=None)]

async def process(message, chat, historical):
    assert message.id in (1, 2) and historical

runtime = Record(client=Client(), process_message=process)
asyncio.run(Max.recover_media(runtime, "10", ["1", "3"]))
""")
        self.assertEqual(events, [{"type":"message_deleted", "peer":"10", "remote":"3"}])

    def test_telegram_reactions_restore_emoji_and_confirm_the_participant(self):
        events = self.run_worker_code("""
from types import SimpleNamespace as Record
from clients import telegram_reactions
emoji = Record(emoticon="🤝")
custom = Record(document_id=456)
info = Record(results=[Record(reaction=emoji,count=1), Record(reaction=custom,count=2)],
              recent_reactions=[Record(reaction=emoji,peer_id=Record(user_id=24))])
assert telegram_reactions(info,24,{456:"👍"}) == [
    {"emoji":"🤝","count":1,"peerReacted":True}, {"emoji":"👍","count":2}]
assert telegram_reactions(info,25)[0] == {"emoji":"🤝","count":1}
assert telegram_reactions(None,24) == []
""")
        self.assertEqual(events, [])

    def test_deal_check_matches_replies_and_fails_closed(self):
        events = self.run_worker_code("""
import asyncio, tempfile, worker
async def test():
    with tempfile.TemporaryDirectory() as directory:
        w = worker.Runtime(directory, False)
        first = asyncio.create_task(w.in_deal(123))
        second = asyncio.create_task(w.in_deal(456))
        await asyncio.sleep(0)
        w.checks[2].set_result(False)
        w.checks[1].set_result(True)
        assert await first and not await second
        assert not w.checks
        third = asyncio.create_task(w.check_deal(789, None, None, None))
        await asyncio.sleep(0)
        w.checks[3].set_result(None)
        try:
            await third
        except ConnectionError:
            pass
        else:
            raise AssertionError("missing CRM verification")
        assert not w.checks
        w.checkpoints.close()
asyncio.run(test())
""")
        self.assertEqual([e["peer"] for e in events], ["123", "456", "789"])
        self.assertTrue(all(set(e) == {"type","check","peer","phone","username","userId"} for e in events))

    def test_telegram_repairs_missing_history_only_for_confirmed_deal_peers(self):
        events = self.run_worker_code("""
import asyncio, sys, tempfile
from types import SimpleNamespace as N
sys.modules["attachments"] = N(MAX_DOMAINS=(), MAX_SIZE=0, read_document=None)
class User:
    id, phone, username = 123, None, "crm_contact"
    bot = is_self = False
sys.modules["telethon.tl.types"] = N(User=User)
sys.modules["telethon.errors"] = N(UsernameInvalidError=ValueError, UsernameNotOccupiedError=ValueError)
from clients import Telegram
from worker import emit
class Client:
    async def get_entity(self, value):
        assert value == "@crm_contact"
        return User()
    async def iter_messages(self, peer, min_id):
        emit("history", min_id=min_id)
        for id in (8, 7, 6):
            if id > min_id:
                yield N(id=id)
async def test():
    with tempfile.TemporaryDirectory() as directory:
        w = Telegram(directory, False)
        w.client, w.importing = Client(), set()
        w.advance(123, 7)
        async def allowed(*args):
            assert args == (123, None, "crm_contact")
            return True
        async def denied(*args):
            return False
        async def contact(peer, snapshot):
            assert snapshot
        async def process(message, peer, historical):
            assert historical
            emit("imported", id=message.id)
        w.contact, w.process_message = contact, process
        w.in_deal = denied
        assert not await w.sync_history("@crm_contact")
        w.in_deal = allowed
        assert await w.sync_history("@crm_contact")
        assert w.cursor(123) == 8
        assert not await w.import_history(User())
        w.checkpoints.close()
asyncio.run(test())
""")
        self.assertEqual(events, [
            {"type":"history", "min_id":0},
            *[{"type":"imported", "id":i} for i in (8, 7, 6)],
            {"type":"history", "min_id":8},
        ])

    def test_whatsapp_download_targets_document_in_mixed_message(self):
        events=self.run_worker_code("""
import sys, asyncio
from types import SimpleNamespace as N
sys.modules["attachments"] = N(MAX_DOMAINS=(), MAX_SIZE=8*1024*1024, read_document=None)
from clients import WhatsApp
from worker import emit
class Item:
    caption, mimetype, fileName, fileLength = "Комментарий","application/pdf","document.pdf",1024
    def CopyFrom(self,other):
        self.copied=True
class Message:
    def __init__(self):
        self.documentMessage=Item()
    def HasField(self,key):
        return key=="documentMessage"
class Client:
    async def download_any(self,media):
        assert media.documentMessage.copied
        return b"%PDF-"
async def test():
    _,file,name,_,_=await WhatsApp.media(Client(),Message())
    emit("file",valid=file["mime"]=="application/pdf" and file["name"]==name)
asyncio.run(test())
""")
        self.assertEqual(events,[{"type":"file","valid":True}])

    def test_presence_preserves_exact_time_and_respects_hidden_time(self):
        events = self.run_worker_code("""
import sys
from types import SimpleNamespace
sys.modules["attachments"] = SimpleNamespace(MAX_DOMAINS=(), MAX_SIZE=0, read_document=None)
from clients import Max
Max.presence(77, {"seen": 1796160000})
Max.presence(77, {"seen": 1796160000000, "status": 0})
Max.presence(77, {"seen": 1796160000, "status": 2})
""")
        exact = {"type": "presence", "peer": "77", "kind": "offline", "at": 1796160000}
        self.assertEqual(events, [exact, exact, {"type": "presence", "peer": "77", "kind": "recently", "at": None}])

    def test_nested_keyboard_and_millisecond_call(self):
        events = self.run_worker_code("""
from types import SimpleNamespace as N
from content import max_content
from worker import emit
button=N(text="Открыть",url="https://example.com")
keyboard=N(type="INLINE_KEYBOARD",keyboard=N(buttons=[[button]]))
call=N(type="CALL",duration=192581,hangup_type=N(value="HUNGUP"),call_type=N(value="AUDIO"))
emit("test", content=max_content(keyboard,False)+max_content(call,False))
""")
        choice, call = events[0]["content"]
        self.assertEqual(choice, {"kind": "choice", "title": "Открыть", "detail": "", "url": "https://example.com"})
        self.assertEqual((call["duration"], call["durationUnit"]), (192, "seconds"))


if __name__ == "__main__":
    unittest.main()
