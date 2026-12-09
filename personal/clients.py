import asyncio
import base64
import io
import json
import os
import re
import time
import subprocess
import tempfile
from pathlib import Path
from worker import Runtime, emit, message, qr
from attachments import MAX_DOMAINS, MAX_SIZE, read_document
from content import card, telegram_content, telegram_formats, TG_FORMATS, max_content, max_formats, whatsapp_content

def animation_file(data, sticker=False):
    # Input comes from an uploaded GIF. Restrict ffmpeg to this local file.
    if data[:6] not in (b"GIF87a",b"GIF89a") or len(data)<10:
        raise ValueError("invalid GIF")
    width, height = int.from_bytes(data[6:8],"little"), int.from_bytes(data[8:10],"little")
    if not (0 < width*height <= 4000000):
        raise ValueError("invalid GIF size")
    with tempfile.TemporaryDirectory() as folder:
        source = Path(folder)/"source.gif"
        target = Path(folder)/("sticker.webm" if sticker else "animation.mp4")
        source.write_bytes(data)
        options = ["-vf","fps=24,scale=512:512:force_original_aspect_ratio=decrease,pad=512:512:(ow-iw)/2:(oh-ih)/2:color=black@0","-c:v","libvpx-vp9","-b:v","240k","-deadline","realtime","-pix_fmt","yuva420p"] if sticker else [
            "-vf","fps=20,scale=w='min(640,iw)':h=-2:force_divisible_by=2","-c:v","libx264","-preset","veryfast","-pix_fmt","yuv420p","-movflags","+faststart"]
        subprocess.run(["ffmpeg","-nostdin","-v","error","-protocol_whitelist","file","-f","gif","-ignore_loop","1","-i",str(source),
                        "-an","-t","3" if sticker else "60","-threads","2",*options,str(target)],
                       check=True,timeout=35,stdout=subprocess.DEVNULL,stderr=subprocess.DEVNULL)
        return target.read_bytes()

def payload(name, data, kind=None, mime=None):
    if not data or len(data) > 8 * 1024 * 1024:
        return None
    return {"name": str(name or "Файл")[:160], "bytes": base64.b64encode(data).decode(), "kind":kind,"mime":mime}

async def image_bytes(url, domains):
    result = await read_document(url, "avatar", domains)
    return base64.b64decode(result["bytes"]) if result else None

WA_PHOTO_DOMAINS = ("whatsapp.net", "whatsapp.com", "fbcdn.net")

def publish_reactions(peer, remote, entries, actor="snapshot"):
    emit("reaction_update", peer=str(peer), remote=str(remote), actor=actor, reactions=entries)

def max_reactions(info):
    return [{"emoji":r.reaction,"count":r.count} for r in info.counters or []] or (
        [{"emoji":info.your_reaction,"count":1}] if info.your_reaction else [])

def telegram_reactions(info, peer, custom=None):
    if not info:
        return []
    custom = custom or {}
    entries = []
    for result in info.results:
        reaction = result.reaction
        emoji = getattr(reaction,"emoticon",None) or custom.get(getattr(reaction,"document_id",None))
        if not emoji:
            continue
        reacted = any(item.reaction == reaction and getattr(item.peer_id,"user_id",None) == int(peer)
                      for item in (info.recent_reactions or []))
        entry = {"emoji":emoji,"count":result.count}
        if reacted:
            entry["peerReacted"] = True
        entries.append(entry)
    return entries

class Telegram(Runtime):
    async def contact_photo(self, peer):
        from telethon.tl.types import PeerUser
        return await self.client.download_profile_photo(PeerUser(int(peer)), file=bytes, download_big=True)

    async def own_profile(self):
        from telethon.tl.functions.users import GetFullUserRequest
        me = await self.client.get_me()
        name = " ".join(filter(None, (me.first_name, me.last_name)))
        photo = about = birthday = None
        try:
            photo = self.profile_picture(await self.client.download_profile_photo(me, file=bytes), 192)
        except Exception:
            pass
        try:
            full = (await self.client(GetFullUserRequest(me))).full_user
            about = full.about
            date = getattr(full, "birthday", None)
            if date:
                birthday = ".".join(str(v) for v in (date.day, date.month, date.year) if v)
        except Exception:
            pass
        return {"name": name, "phone": "+" + me.phone if me.phone else None,
                "username": me.username, "photo": photo, "about": about, "birthday": birthday}

    def presence(self, peer, status):
        from telethon.tl import types
        if isinstance(status, types.UserStatusOnline):
            kind, at = "online", int(status.expires.timestamp())
        elif isinstance(status, types.UserStatusOffline):
            kind, at = "offline", int(status.was_online.timestamp())
        else:
            kind, at = {
                types.UserStatusRecently: "recently",
                types.UserStatusLastWeek: "week",
                types.UserStatusLastMonth: "month",
            }.get(type(status), "hidden"), None
        emit("presence", peer=str(peer), kind=kind, at=at)

    async def contact(self, peer, snapshot=False):
        identity=(peer.username or "",peer.phone or "",getattr(peer.photo,"photo_id",None))
        if not hasattr(self,"telegram_identities"):
            self.telegram_identities={}
        if self.telegram_identities.get(peer.id)==identity:
            if snapshot:
                self.presence(peer.id, peer.status)
            return
        picture = None
        if peer.photo:
            try:
                picture = await self.client.download_profile_photo(peer, file=bytes, download_big=False)
            except Exception:
                pass
        self.profile(peer.id, " ".join(v for v in (peer.first_name,peer.last_name) if v), peer.phone, picture, username=peer.username or "")
        if picture or not identity[2]:
            self.telegram_identities[peer.id]=identity
        self.profiles.add(peer.id)
        if snapshot:
            self.presence(peer.id, peer.status)

    async def sync_history(self, address):
        from telethon.errors import UsernameInvalidError, UsernameNotOccupiedError
        from telethon.tl.types import User
        value = int(address) if address.isdigit() else address
        try:
            peer = await self.client.get_entity(value)
        except (ValueError, UsernameInvalidError, UsernameNotOccupiedError):
            return False
        if not isinstance(peer, User) or peer.bot or peer.is_self or peer.id == 777000:
            return False
        if not await self.in_deal(peer.id, peer.phone, peer.username):
            return False
        return await self.import_history(peer, repair=True)

    async def import_history(self, peer, repair=False):
        if peer.id in self.importing:
            return True
        self.importing.add(peer.id)
        try:
            prior = 0 if repair else self.cursor(peer.id)
            newest = prior
            imported = False
            async for item in self.client.iter_messages(peer, min_id=prior):
                if not imported:
                    await self.contact(peer, snapshot=True)
                await self.process_message(item, peer, True)
                imported = True
                newest = max(newest, item.id)
            if newest > prior:
                self.advance(peer.id, newest)
            return imported
        finally:
            self.importing.remove(peer.id)

    async def refresh_reactions(self, peer, ids, actor="history"):
        from telethon.tl.functions.messages import GetCustomEmojiDocumentsRequest
        target = int(peer)
        messages = await self.client.get_messages(target,ids=[int(value) for value in ids])
        nearby = [item for item in messages if item and getattr(item.peer_id,"user_id",None) == target]
        custom_ids = {
            result.reaction.document_id for item in nearby if getattr(item,"reactions",None)
            for result in item.reactions.results if getattr(result.reaction,"document_id",None)
        }
        custom = {}
        if custom_ids:
            try:
                documents = await self.client(GetCustomEmojiDocumentsRequest(list(custom_ids)[:100]))
                for doc in documents:
                    alt = next((attr.alt for attr in doc.attributes if getattr(attr,"alt",None)),None)
                    if alt:
                        custom[doc.id] = alt
            except Exception:
                pass
        for item in nearby:
            publish_reactions(target,item.id,telegram_reactions(getattr(item,"reactions",None),target,custom),actor=actor)

    async def recover_media(self, peer, ids):
        messages=await self.client.get_messages(int(peer),ids=[int(value) for value in ids])
        for item in messages:
            if item and item.media:
                await self.process_message(item,await item.get_chat(),True)

    async def watch_presence(self, peer):
        from telethon.tl.types import PeerUser, User
        actor = await self.client.get_entity(PeerUser(int(peer)))
        if isinstance(actor, User) and not actor.bot and not actor.is_self:
            await self.contact(actor,snapshot=True)

    async def start(self):
        from telethon import TelegramClient, events
        from telethon.errors import SessionPasswordNeededError
        from telethon.tl.types import User, UpdateUserStatus, UpdateUserTyping, SendMessageTypingAction, UpdateMessageReactions
        c = self.client = TelegramClient(str(self.dir / "telegram"), int(os.environ["TG_API_ID"]),
              os.environ["TG_API_HASH"], device_model="BeChat", system_version="Server", app_version="1.1.0",
              catch_up=True)
        await c.connect()
        if not await c.is_user_authorized():
            while True:
                ticket = await c.qr_login()
                qr(ticket.url)
                try:
                    await ticket.wait()
                    break
                except asyncio.TimeoutError:
                    continue
                except SessionPasswordNeededError:
                    await c.sign_in(password=await self.password())
                    break
        me = await c.get_me()
        if not me or me.bot:
            raise ValueError("personal account required")
        self.ready(me.id, me.username or me.first_name)
        async def process(m, peer, historical):
            if not isinstance(peer, User) or peer.bot or peer.is_self or peer.id == 777000:
                return
            reactions=getattr(m,"reactions",None)
            file = None
            if m.file and 0 < (m.file.size or 0) <= 8 * 1024 * 1024:
                try:
                    kind = ("sticker" if m.sticker else "gif" if m.gif else "photo" if m.photo else
                            "video" if m.video else "audio" if m.voice else "music" if m.audio else "file")
                    file = payload(m.file.name or ("Вложение" + (m.file.ext or "")),
                                   await m.download_media(file=bytes), kind, m.file.mime_type)
                except Exception:
                    pass
            cards=telegram_content(m)
            if not file and m.file:
                cards.append(card("unavailable",m.file.name or "Медиа Telegram",
                                  "Файл превышает лимит BeChat" if (m.file.size or 0)>MAX_SIZE else "Мессенджер не передал файл"))
            reply_to=getattr(m,"reply_to_msg_id",None)
            message(peer.id,m.id," ".join(x for x in [peer.first_name,peer.last_name] if x),m.raw_text,m.out,
                    m.date,historical,file,reply={"remote":str(reply_to)} if reply_to else None,
                    formats=telegram_formats(m),content=cards)
            if reactions is not None:
                publish_reactions(peer.id,m.id,telegram_reactions(reactions,peer.id),actor="history" if historical else "snapshot")
        self.process_message=process
        self.importing=set()
        @c.on(events.Raw(UpdateMessageReactions))
        async def reaction_changed(update):
            peer=getattr(update.peer,"user_id",None)
            if peer:
                values = telegram_reactions(update.reactions,peer)
                if len(values) != len(update.reactions.results):
                    await self.refresh_reactions(str(peer),[str(update.msg_id)],actor="snapshot")
                else:
                    publish_reactions(peer,update.msg_id,values)

        @c.on(events.Raw(UpdateUserTyping))
        async def typing_changed(update):
            emit("typing", peer=str(update.user_id), active=isinstance(update.action, SendMessageTypingAction))

        @c.on(events.Raw(UpdateUserStatus))
        async def status_changed(update):
            if update.user_id in self.profiles:
                self.presence(update.user_id, update.status)

        @c.on(events.MessageRead(inbox=False))
        async def read_outbox(event):
            if event.chat_id and event.chat_id > 0:
                emit("receipt", peer=str(event.chat_id), basis="id", position=event.max_id)
        @c.on(events.MessageDeleted)
        async def deleted(event):
            if event.is_channel:
                return
            for remote in event.deleted_ids:
                emit("message_deleted", remote=str(remote))

        @c.on(events.NewMessage)
        async def receive(event):
            if event.is_private:
                peer=await event.get_chat()
                if isinstance(peer,User) and not peer.bot and not peer.is_self:
                    if not await self.in_deal(peer.id, peer.phone, peer.username):
                        return
                    await self.contact(peer)
                    await process(event.message,peer,False)
        async def collect():
            async for dialog in c.iter_dialogs(limit=None):
                peer = dialog.entity
                if not isinstance(peer, User) or peer.bot or peer.is_self or peer.id == 777000:
                    continue
                if not await self.in_deal(peer.id, peer.phone, peer.username):
                    continue
                await self.import_history(peer)
                if dialog.dialog.read_outbox_max_id:
                    emit("receipt", peer=str(peer.id), basis="id", position=dialog.dialog.read_outbox_max_id)
        task = asyncio.create_task(self.history_task(collect))
        try:
            await c.run_until_disconnected()
        finally:
            task.cancel()

    async def resolve(self, peer):
        from telethon.tl.types import User
        entity = await self.client.get_entity(int(peer) if str(peer).isdigit() else str(peer))
        if not isinstance(entity, User) or entity.bot or entity.is_self or entity.id == 777000:
            raise ValueError("personal recipient required")
        await self.contact(entity, snapshot=True)
        return str(entity.id)

    async def send(self, peer, text, file, *, formats=(), reply_to=None):
        from telethon.tl import types
        names={kind:name for name,kind in TG_FORMATS.items() if name!="MessageEntityPre"}
        entities=[getattr(types,names[r["type"]])(r["start"],r["end"]-r["start"],
                    **({"url":r["url"]} if r["type"]=="link" else {})) for r in formats]
        peer = int(peer)
        if file:
            data = io.BytesIO(base64.b64decode(file["bytes"],validate=True))
            data.name = file["name"]
            kind = file.get("kind")
            options = {"force_document":True}
            if kind == "audio":
                options = {"voice_note":True}
            elif kind in ("photo","video","music"):
                options = {"force_document": False, "supports_streaming": kind == "video"}
            elif kind in ("gif","sticker"):
                from telethon.tl.types import DocumentAttributeAnimated, DocumentAttributeSticker, InputStickerSetEmpty
                sticker = kind == "sticker"
                converted = await asyncio.to_thread(animation_file,data.getvalue(),sticker)
                data = io.BytesIO(converted)
                data.name = "sticker.webm" if sticker else "animation.mp4"
                options = {"attributes":[DocumentAttributeSticker(alt="✨",stickerset=InputStickerSetEmpty()) if sticker else DocumentAttributeAnimated()]}
            reply = await self.client.send_file(peer,data,caption=text,parse_mode=None,formatting_entities=entities,reply_to=int(reply_to) if reply_to else None,**options)
        else:
            reply = await self.client.send_message(peer,text,parse_mode=None,formatting_entities=entities,link_preview=False,reply_to=int(reply_to) if reply_to else None)
        return str(reply.id)

    async def logout(self):
        if self.client and self.client.is_connected():
            await self.client.log_out()

class WhatsApp(Runtime):
    async def own_profile(self):
        info = await self.client.get_me()
        picture = None
        try:
            avatar = await self.client.get_profile_picture(info.JID)
            picture = await image_bytes(avatar.URL, WA_PHOTO_DOMAINS)
        except Exception:
            pass
        return {"name": info.PushName, "phone": "+" + info.JID.User if info.JID.Server == "s.whatsapp.net" else None,
                "photo": self.profile_picture(picture, 192)}

    @staticmethod
    async def media(client, msg):
        fields = {
            "imageMessage": ("photo", "Фотография", ".jpg"),
            "videoMessage": ("video", "Видео", ".mp4"),
            "ptvMessage": ("video", "Видеосообщение", ".mp4"),
            "audioMessage": ("audio", "Аудио", ".ogg"),
            "stickerMessage": ("sticker", "Стикер", ".webp"),
            "documentMessage": ("file", "Документ", ""),
        }
        for field,(kind,name,ext) in fields.items():
            if not msg.HasField(field):
                continue
            item = getattr(msg,field)
            caption = getattr(item,"caption","")
            mime = getattr(item,"mimetype","")
            filename = getattr(item,"fileName","") or name+ext
            if field == "videoMessage" and getattr(item,"gifPlayback",False):
                kind = "gif"
            if field == "audioMessage" and not getattr(item,"PTT",False):
                kind = "music"
            if getattr(item,"fileLength",0) > MAX_SIZE:
                return caption,None,filename,"Файл превышает лимит BeChat",None
            media_msg = type(msg)()
            try:
                # A nested document can coexist with a preview image. Download the actual media field.
                getattr(media_msg,field).CopyFrom(item)
                data = await asyncio.wait_for(client.download_any(media_msg),12)
            except Exception:
                data = None
            if data and len(data)>MAX_SIZE:
                return caption,None,filename,"Файл превышает лимит BeChat",None
            attachment=payload(filename,data,kind,mime)
            return caption,attachment,filename,"Не удалось загрузить файл WhatsApp",media_msg if not attachment else None
        return "",None,None,None,None

    async def recover_media(self, peer, ids):
        from neonize.utils.jid import build_jid
        from neonize.proto.waE2E.WAWebProtobufsE2E_pb2 import Message
        number, _, domain = peer.partition("@")
        if not number.isdigit() or domain not in ("","lid"):
            return
        jid=build_jid(number,domain or "s.whatsapp.net")
        for remote in ids[:4]:
            cached=self.checkpoints.execute("SELECT payload,meta FROM wa_pending_media WHERE peer=? AND remote=?",(peer,remote)).fetchone()
            if cached:
                raw,meta=cached
                value=json.loads(meta)
                msg=Message.FromString(raw)
            else:
                try:
                    msg=await asyncio.wait_for(self.client.get_message_for_retry(jid,jid,remote),4)
                except Exception:
                    continue
                value=None
            if not msg:
                continue
            caption,attachment,_,_,_=await self.media(self.client,msg)
            if not attachment:
                continue
            if value:
                name,outgoing,at=value
                message(peer,remote,name,caption,outgoing,at,True,attachment)
            else:
                message(peer,remote,"",caption,False,None,True,attachment)
            self.checkpoints.execute("DELETE FROM wa_pending_media WHERE peer=? AND remote=?",(peer,remote))

    async def contact(self, jid, name, refresh=False):
        peer = jid.User + ("@lid" if jid.Server == "lid" else "")
        if not hasattr(self,"profile_checked"):
            self.profile_checked={}
        if peer in self.profiles and (not refresh or self.profile_checked.get(peer,0)>time.monotonic()):
            return
        self.profiles.add(peer)
        self.profile_checked[peer]=time.monotonic()+3600
        picture = None
        try:
            photo = await self.client.get_profile_picture(jid)
            picture = await image_bytes(photo.URL, WA_PHOTO_DOMAINS)
        except Exception:
            pass
        self.profile(peer, name, jid.User if jid.Server == "s.whatsapp.net" else None, picture)

    async def watch_presence(self, peer):
        from neonize.utils.jid import build_jid
        user, _, domain = peer.partition("@")
        if user.isdigit() and domain in ("","lid","s.whatsapp.net"):
            jid=build_jid(user,domain or "s.whatsapp.net")
            try:
                await self.client.subscribe_presence(jid)
            finally:
                await self.contact(jid,None,refresh=True)

    async def contact_photo(self, peer):
        from neonize.utils.jid import build_jid
        user, _, domain = peer.partition("@")
        if not user.isdigit() or domain not in ("", "lid", "s.whatsapp.net"):
            return None
        avatar = await self.client.get_profile_picture(build_jid(user, domain or "s.whatsapp.net"))
        return await image_bytes(avatar.URL, WA_PHOTO_DOMAINS)

    async def process_message(self, client, peer, remote, name, original, outgoing, when, historical):
        msg,cards=whatsapp_content(original)
        if msg.HasField("protocolMessage") and msg.protocolMessage.type == 0:
            remote_id = msg.protocolMessage.key.ID
            if remote_id:
                emit("message_deleted", peer=str(peer), remote=remote_id)
            return
        if msg.HasField("reactionMessage"):
            reaction=msg.reactionMessage
            if reaction.key.ID:
                publish_reactions(peer,reaction.key.ID,[{"emoji":reaction.text,"count":1}] if reaction.text else [],
                                  actor="self" if outgoing else "peer")
            return
        caption,attachment,filename,problem,descriptor=await self.media(client,msg)
        text=msg.conversation or msg.extendedTextMessage.text
        if attachment is None and filename:
            cards.append(card("unavailable",filename,problem,code="wa-file"))
            if descriptor is not None:
                self.checkpoints.execute("INSERT OR REPLACE INTO wa_pending_media VALUES(?,?,?,?,?)",
                    (peer,remote,descriptor.SerializeToString(),json.dumps([name,outgoing,when.timestamp() if hasattr(when,"timestamp") else int(when)]),int(time.time())))
        elif attachment:
            self.checkpoints.execute("DELETE FROM wa_pending_media WHERE peer=? AND remote=?",(peer,remote))
        reply=None
        for field,item in msg.ListFields():
            if hasattr(item,"contextInfo") and item.contextInfo.stanzaID:
                source=item.contextInfo.quotedMessage
                reply={"remote":item.contextInfo.stanzaID,"text":source.conversation or source.extendedTextMessage.text}
                break
        message(peer,remote,name,caption or text,outgoing,when,historical,attachment,reply=reply,content=cards)

    async def start(self):
        from neonize.aioze.client import NewAClient
        from neonize.aioze.events import ConnectedEv, MessageEv, LoggedOutEv, HistorySyncEv, ReceiptEv, PresenceEv, MessageDeleteForMeEv
        self.checkpoints.execute("CREATE TABLE IF NOT EXISTS wa_pending_media(peer TEXT,remote TEXT,payload BLOB,meta TEXT,at INTEGER,PRIMARY KEY(peer,remote))")
        self.checkpoints.execute("DELETE FROM wa_pending_media WHERE at<?",(int(time.time())-30*86400,))
        c = self.client = NewAClient(str(self.dir/"whatsapp.db"))
        @c.qr
        async def show(client, code):
            qr(code)
        @c.event(ConnectedEv)
        async def connected(client, event):
            info = await client.get_me()
            self.own_jid = info.JID
            self.ready(info.JID.User, info.PushName or info.JID.User)
        @c.event(LoggedOutEv)
        async def logged_out(client, event):
            emit("revoked")
        @c.event(MessageDeleteForMeEv)
        async def deleted_for_me(client, event):
            await self.connected.wait()
            chat = event.ChatJID
            if chat.Server not in ("s.whatsapp.net","lid") or not chat.User or not event.MessageID:
                return
            emit("message_deleted", peer=chat.User + ("@lid" if chat.Server == "lid" else ""), remote=event.MessageID)
            if chat.Server == "lid":
                try:
                    pn = await client.get_pn_from_lid(chat)
                except Exception:
                    return
                if pn.User:
                    emit("message_deleted", peer=pn.User, remote=event.MessageID)

        @c.event(MessageEv)
        async def receive(client, item):
            await self.connected.wait()
            source = item.Info.MessageSource
            if source.IsGroup or source.Chat.Server not in ("s.whatsapp.net","lid"):
                return
            chat = source.Chat
            if chat.Server == "lid":
                try:
                    pn = await client.get_pn_from_lid(chat)
                    if pn.User:
                        chat = pn
                except Exception:
                    pass
            peer = chat.User + ("@lid" if chat.Server == "lid" else "")
            if not await self.in_deal(peer):
                return
            name=item.Info.Pushname if not source.IsFromMe else peer
            if item.IsViewOnce or item.IsViewOnceV2 or item.IsViewOnceV2Extension:
                message(peer,item.Info.ID,name,"",source.IsFromMe,item.Info.Timestamp,
                        content=[card("unavailable","Одноразовое медиа","Открывается в WhatsApp")])
            else:
                await self.process_message(client,peer,item.Info.ID,name,item.Message,source.IsFromMe,item.Info.Timestamp,False)
            await self.contact(chat, item.Info.Pushname if not source.IsFromMe else None)
        @c.event(PresenceEv)
        async def presence_changed(client, event):
            jid = getattr(event,"From")
            if jid.Server not in ("s.whatsapp.net","lid") or not jid.User:
                return
            if jid.Server == "lid":
                try:
                    pn = await client.get_pn_from_lid(jid)
                    if pn.User:
                        jid = pn
                except Exception:
                    pass
            peer = jid.User + ("@lid" if jid.Server == "lid" else "")
            seen = int(event.LastSeen)
            if seen > 10**12:
                seen //= 1000
            kind = ("offline" if seen > 0 else "hidden") if event.Unavailable else "online"
            emit("presence",peer=peer,kind=kind,at=seen if event.Unavailable else int(time.time())+90)

        @c.event(ReceiptEv)
        async def receive_receipt(client, event):
            src = event.MessageSource
            status = {event.DELIVERED:"delivered",event.READ:"read",event.PLAYED:"read"}.get(event.Type)
            if not status or src.IsFromMe or src.IsGroup or src.Chat.Server not in ("lid","s.whatsapp.net"):
                return
            chat = src.Chat
            if chat.Server == "lid":
                try:
                    pn = await client.get_pn_from_lid(chat)
                    if pn.User:
                        chat = pn
                except Exception:
                    pass
            peer = chat.User + ("@lid" if chat.Server == "lid" else "")
            for remote in event.MessageIDs:
                emit("receipt", peer=peer, remote=remote, status=status)
        @c.event(HistorySyncEv)
        async def history(client, event):
            from neonize.utils.jid import build_jid
            await self.connected.wait()
            for conv in event.Data.conversations:
                peer, _, server = conv.ID.partition("@")
                if server not in ("s.whatsapp.net","lid"):
                    continue
                jid = build_jid(peer, server)
                if server == "lid":
                    try:
                        pn = await client.get_pn_from_lid(jid)
                        if pn.User:
                            jid = pn
                    except Exception:
                        pass
                peer = jid.User + ("@lid" if jid.Server == "lid" else "")
                if not await self.in_deal(peer):
                    continue
                await self.contact(jid, getattr(conv,"name","") or None)
                for entry in conv.messages:
                    item = entry.message
                    if item.key.fromMe and item.status in (3,4,5):
                        emit("receipt", peer=peer, remote=item.key.ID, status="delivered" if item.status == 3 else "read")
                    await self.process_message(client,peer,item.key.ID,getattr(conv,"name","") or peer,
                                               item.message,item.key.fromMe,item.messageTimestamp,True)
            if event.Data.progress == 100:
                emit("history_complete")
        await c.connect()
        await c.idle()

    async def resolve(self, peer):
        peer = str(peer).lstrip("+")
        if not re.fullmatch(r"[1-9]\d{6,14}", peer):
            raise ValueError("international phone number required")
        return str(peer)

    async def send(self, peer, text, file, *, reply_to=None):
        from neonize.utils.jid import build_jid
        from neonize.proto import Neonize_pb2 as models
        from neonize.proto.waE2E.WAWebProtobufsE2E_pb2 import Message
        user, _, domain = str(peer).partition("@")
        target = build_jid(user,domain or "s.whatsapp.net")
        options = {}
        if reply_to:
            sender = self.own_jid if reply_to["outgoing"] else target
            options["quoted"] = models.Message(
                Info=models.MessageInfo(ID=reply_to["id"], MessageSource=models.MessageSource(Chat=target, Sender=sender)),
                Message=Message(conversation=reply_to["text"]),
            )
        if file:
            data = base64.b64decode(file["bytes"],validate=True)
            kind = file.get("kind")
            if kind == "audio":
                res = await self.client.send_audio(target,data,ptt=True,**options)
            elif kind == "photo":
                res = await self.client.send_image(target,data,caption=text,**options)
            elif kind == "video":
                res = await self.client.send_video(target,data,caption=text,**options)
            elif kind == "music" and not text:
                res = await self.client.send_audio(target,data,ptt=False,**options)
            elif kind == "sticker":
                res = await self.client.send_sticker(target,data,animated_gif=True,packname="Google Noto Emoji",**options)
            elif kind == "gif":
                res = await self.client.send_video(target,await asyncio.to_thread(animation_file,data),caption=text,gifplayback=True,**options)
            else:
                res = await self.client.send_document(target,data,caption=text,filename=file["name"],**options)
        else:
            payload = await self.client.build_reply_message(text, options["quoted"]) if options else text
            res = await self.client.send_message(target,payload,link_preview=False)
        return res.ID

    async def logout(self):
        if self.client and self.active:
            await self.client.logout()

class Max(Runtime):
    async def contact_photo(self, peer):
        user_id = self.client.get_chat_id(int(peer), self.client.me.contact.id)
        user = await self.client.get_user(user_id)
        if user and user.id == user_id:
            for url in dict.fromkeys((user.base_raw_url, user.base_url)):
                picture = await image_bytes(url, MAX_DOMAINS) if url else None
                if picture:
                    return picture
        return None

    async def own_profile(self):
        me = self.client.me.contact
        first = next(iter(getattr(me, "names", None) or []), None)
        name = first and (getattr(first, "name", None) or " ".join(filter(None, (getattr(first, "first_name", None), getattr(first, "last_name", None)))))
        picture = None
        try:
            url = getattr(me, "base_url", None) or getattr(me, "base_raw_url", None)
            if url:
                picture = await image_bytes(url, MAX_DOMAINS)
        except Exception:
            pass
        return {"name": name, "phone": str(getattr(me, "phone", None) or ""), "photo": self.profile_picture(picture, 192)}

    @staticmethod
    def media_info(item):
        kind = str(getattr(item.type, "value", item.type)).upper()
        defaults = {"PHOTO":("Фотография.jpg","image/jpeg"), "VIDEO":("Видео.mp4","video/mp4"),
                    "AUDIO":("Голосовое сообщение.ogg","audio/ogg"), "STICKER":("Стикер.webp","image/webp")}
        if kind == "FILE":
            return {"name":item.name,"size":item.size,"kind":"file"}
        if kind in defaults:
            name,mime = defaults[kind]
            return {"name":name,"mime":mime,"kind":kind.lower()}
        return None

    @staticmethod
    def forwarded_content(message):
        source = message
        sources = []
        for _ in range(8):
            sources.append(source)
            link = source.link
            if not link or link.type != "FORWARD":
                break
            source = link.message
        return sources

    async def media_url(self, peer, message_id, slot):
        chat_id, remote = int(peer), int(message_id)
        msg = await self.client.get_message(chat_id,remote)
        sources = self.forwarded_content(msg) if msg else []
        attachments = next((source.attaches for source in sources if source.attaches), [])
        if not 0 <= slot < len(attachments):
            raise ValueError("missing attachment")
        item = attachments[slot]
        if getattr(item,"file_id",None) is not None:
            return (await self.client.get_file_by_id(chat_id,remote,item.file_id)).url
        if getattr(item,"video_id",None) is not None:
            return (await self.client.get_video_by_id(chat_id,remote,item.video_id)).url
        return getattr(item,"base_raw_url",None) or getattr(item,"url",None) or getattr(item,"base_url",None)

    async def contact(self, user, refresh=False):
        me = self.client.me.contact.id
        peer = self.client.get_chat_id(user.id, me)
        if not hasattr(self,"profile_versions"):
            self.profile_versions={}
        url = user.base_url or user.base_raw_url
        if peer not in self.profiles or refresh and self.profile_versions.get(peer)!=url:
            first = next(iter(user.names), None)
            name = first and (first.name or " ".join(x for x in (first.first_name, first.last_name) if x))
            picture = await image_bytes(url, MAX_DOMAINS) if url else None
            self.profile(peer, name, user.phone, picture, user_id=user.id)
            self.profiles.add(peer)
            if picture or not url:
                self.profile_versions[peer]=url
        return peer

    @staticmethod
    def presence(peer, value):
        value=value if isinstance(value,dict) else value.model_dump() if value else {}
        status=value.get("status")
        legacy=value.get("on")
        seen=value.get("seen")
        if status==1 or (status is None and legacy=="ON"):
            kind, at = "online", int(time.time())+95
        elif status in (2,3) or legacy in ("WAS_RECENTLY","WAS_LONG_AGO"):
            kind, at = "recently", None
        elif type(seen) is int and seen>0:
            kind, at = "offline", seen//1000 if seen>=10**12 else seen
        else:
            kind, at = "hidden", None
        emit("presence",peer=str(peer),kind=kind,at=at)

    async def watch_presence(self, peer):
        from pymax.api.response import require_payload_dict
        from pymax.protocol import Opcode
        client=self.client
        me=client.me.contact.id
        user_id=client.get_chat_id(int(peer),me)
        if user_id<=0 or user_id==me:
            return
        try:
            frame=await client._app.invoke(Opcode.CONTACT_PRESENCE,{"contactIds":[user_id]})
            peers=require_payload_dict(frame).get("presence",{})
            value=peers.get(str(user_id),peers.get(user_id))
        except Exception:
            # Keep the most recent event if the provider is temporarily unavailable.
            pass
        else:
            self.presence(peer,value)
        if int(peer) not in self.profiles or int(peer) not in self.profile_versions:
            users=await client._app.api.users.fetch_users([user_id])
            if users:
                await self.contact(users[0],refresh=True)

    async def start(self):
        from pymax import Client, ExtraConfig, QrAuthFlow, WebClient
        runtime = self
        class Prompts:
            async def show_qr(_, url):
                qr(url)
            async def get_password(_, hint=None):
                return await runtime.password()
            async def get_code(_, phone):
                emit("prompt", mode="code")
                return await asyncio.wait_for(runtime.answer.get(), 150)

        from pymax.auth.sms import SmsAuthFlow
        from pymax.auth.models import AuthResult
        from pymax.exceptions import ApiError
        from pairing import code_problem, PairingFailure
        class PhoneLogin(SmsAuthFlow):
            async def authenticate(self, app):
                try:
                    ticket = await app.api.auth.request_code(app.config.phone)
                except ApiError as error:
                    raise PairingFailure(code_problem(error)) from None
                reason = None
                for attempt in range(3):
                    emit("prompt", mode="code", digits=ticket.code_length, reason=reason)
                    code = await asyncio.wait_for(runtime.answer.get(), 180)
                    try:
                        result = await app.api.auth.send_code(ticket.token,code)
                    except ApiError as error:
                        reason = code_problem(error)
                        if reason == "CodeRejected" and attempt < 2:
                            continue
                        raise PairingFailure(reason) from None
                    if result.login_token:
                        emit("prompt",mode="confirming")
                        return AuthResult(token=result.login_token)
                    if result.password_challenge:
                        challenge=result.password_challenge
                        token=await self._authenticate_with_password(app,challenge.track_id,challenge.hint)
                        emit("prompt",mode="confirming")
                        return AuthResult(token=token)
                    raise PairingFailure("NoProfile" if result.register_token else "ConfirmationIncomplete")

        class QRLogin(QrAuthFlow):
            async def _poll_qr(self, app, ticket):
                confirmed = await super()._poll_qr(app, ticket)
                if confirmed:
                    emit("prompt", mode="confirming")
                else:
                    raise TimeoutError("QR expired")
                return confirmed

        prompts = Prompts()
        options = dict(work_dir=str(self.dir), extra_config=ExtraConfig(reconnect=False))
        if os.environ.get("BECHAT_MAX_METHOD") == "phone":
            c = Client(os.environ.get("BECHAT_MAX_PHONE", ""), session_name="max-phone.db",
                       auth_flow=PhoneLogin(prompts,prompts), **options)
        else:
            c = WebClient(session_name="max.db", auth_flow=QRLogin(prompts, prompts), **options)
        self.client = c
        async def process(m, chat, historical):
            if not chat or not chat.is_dialog or m.id is None:
                return
            if m.status == "REMOVED":
                emit("message_deleted", peer=str(chat.id), remote=str(m.id))
                return
            info=getattr(m,"reaction_info",None)
            if info is not None:
                publish_reactions(chat.id,m.id,max_reactions(info),actor="history" if historical else "snapshot")
            media = []
            cards = []
            outgoing=m.sender == c.me.contact.id
            sources = self.forwarded_content(m)
            attachments = next((source.attaches for source in sources if source.attaches), [])
            text_source = next((source for source in sources if source.text), m)
            forwarded = m.link and m.link.type == "FORWARD"
            for slot,item in enumerate(attachments):
                descriptor = self.media_info(item)
                if descriptor:
                    media.append({**descriptor,"slot":slot})
                else:
                    cards.extend(max_content(item,outgoing))
            reply = None
            link = m.link
            if link and link.type == "REPLY" and link.chat_id in (None, chat.id) and link.message.id is not None:
                source = link.message
                who = "Вы" if source.sender == c.me.contact.id else chat.title or "Собеседник MAX"
                reply = {"remote": str(source.id), "text": (source.text or "Вложение")[:220], "author": who}
            if forwarded and not (text_source.text or media or cards):
                cards.append(card("unavailable", "Пересланное сообщение", "MAX не передал содержимое"))
            message(chat.id,m.id,chat.title or "Собеседник MAX",text_source.text,outgoing,m.time,historical,
                    media=media,reply=reply,formats=max_formats(text_source),content=cards,
                    forwarded=(m.link.chat_name or "Пересланное сообщение") if forwarded else None)
        self.process_message=process
        @c.on_reaction_update()
        async def reaction_changed(event, client):
            if event.counters is None and event.total_count:
                await self.refresh_reactions(str(event.chat_id),[str(event.message_id)])
            else:
                publish_reactions(event.chat_id,event.message_id,max_reactions(event))

        @c.on_presence()
        async def presence_changed(event, client):
            if not self.active:
                return
            me = client.me.contact.id
            if event.user_id == me:
                return
            peer = client.get_chat_id(event.user_id, me)
            self.presence(peer,event.presence)

        @c.on_start()
        async def started(client):
            me = client.me.contact
            first = next(iter(me.names or []), None)
            name = first and (first.name or " ".join(filter(None, (first.first_name, first.last_name))))
            self.ready(me.id, name or str(me.id))
            async def collect():
                seen = set()
                async def dialog(chat):
                    if not chat.is_dialog or chat.id in seen:
                        return
                    seen.add(chat.id)
                    other = client.get_chat_id(chat.id, me.id)
                    user = await client.get_user(other) if other != me.id else None
                    if not await self.in_deal(chat.id, getattr(user, "phone", None), user_id=other):
                        return
                    if user:
                        await self.contact(user)
                    mark = chat.participants.get(other, 0) if other != me.id else 0
                    if 10**12 < mark <= int(time.time()*1000)+60000:
                        emit("receipt", peer=str(chat.id), basis="time", position=mark)
                    cursor_key = "forwarded:"+str(chat.id)
                    previous = self.cursor("media2:"+str(chat.id))
                    prior = self.cursor(cursor_key) or max(0, previous - 14 * 86400000)
                    newest = prior
                    before = None
                    while True:
                        page = await client.fetch_history(chat.id, backward=80, from_time=before)
                        if not page:
                            break
                        oldest = min(m.time for m in page)
                        for msg in page:
                            if msg.time >= prior:
                                await process(msg, chat, True)
                                newest = max(newest, msg.time)
                        if oldest <= prior or (before is not None and oldest >= before):
                            break
                        before = oldest - 1
                        await asyncio.sleep(.08)
                    self.advance(cursor_key, newest)
                for chat in list(client.chats or []):
                    await dialog(chat)
                marker = int(time.time() * 1000)
                while marker > 0:
                    page = await client.fetch_chats(marker=marker)
                    if not page:
                        break
                    for chat in page:
                        await dialog(chat)
                    oldest = min((x.last_event_time or x.created for x in page), default=0)
                    if oldest <= 0 or oldest >= marker:
                        break
                    marker = oldest - 1
            self.backfill = asyncio.create_task(self.history_task(collect))
        @c.on_message_delete()
        async def removed(event, client):
            for remote in event.message_ids:
                emit("message_deleted", peer=str(event.chat_id), remote=str(remote))

        @c.on_message_read()
        async def read_outbox(event, client):
            if not client.me or event.set_as_unread or not event.mark:
                return
            me = client.me.contact.id
            if event.user_id != me and event.user_id == client.get_chat_id(event.chat_id, me):
                emit("receipt", peer=str(event.chat_id), basis="time", position=event.mark)
        @c.on_message()
        async def receive(event, client):
            if event.chat_id is not None and client.me:
                chat = await client.get_chat(event.chat_id)
                if chat and chat.is_dialog:
                    peer = client.get_chat_id(chat.id,client.me.contact.id)
                    user = await client.get_user(peer) if peer != client.me.contact.id and chat.id not in self.profiles else None
                    if not await self.in_deal(chat.id, getattr(user, "phone", None), user_id=peer):
                        return
                    if user:
                        await self.contact(user)
                    await process(event,chat,False)
        await c.start()

    async def identify_max(self, phone):
        if not re.fullmatch(r"\+[1-9]\d{6,14}", phone):
            return None
        user = await self.client.search_by_phone(phone)
        me = self.client.me.contact.id
        return str(self.client.get_chat_id(user.id, me)) if user and user.id != me else None

    async def resolve(self, peer):
        if str(peer).startswith("+"):
            user = await self.client.search_by_phone(str(peer))
            if not user or user.id == self.client.me.contact.id:
                raise ValueError("unavailable recipient")
            return str(await self.contact(user))
        chat = await self.client.get_chat(int(peer))
        if not chat or not chat.is_dialog:
            raise ValueError("personal dialog required")
        return str(chat.id)

    async def refresh_reactions(self, peer, ids):
        result=await self.client.get_reactions(int(peer),[int(value) for value in ids])
        if result is not None:
            for remote in ids:
                info=result.get(remote)
                publish_reactions(peer,remote,max_reactions(info) if info else [],actor="history")

    async def recover_media(self, peer, ids):
        chat=await self.client.get_chat(int(peer))
        if not chat or not chat.is_dialog:
            return
        recent = await self.client.fetch_history(chat.id,backward=80)
        seen = {str(msg.id) for msg in recent}
        missing = [int(value) for value in ids if value not in seen]
        # Include a known message to distinguish a missing ID from an empty lookup.
        control = next((msg.id for msg in recent if msg.id is not None and msg.status != "REMOVED"), None)
        requested = missing + ([control] if control is not None else [])
        older = await self.client.get_messages(chat.id,requested) if missing else []
        returned = {str(msg.id) for msg in older}
        if control is not None and str(control) in returned:
            for remote in missing:
                if str(remote) not in returned:
                    emit("message_deleted", peer=str(chat.id), remote=str(remote))
        for msg in [*recent, *(msg for msg in older if str(msg.id) not in seen)]:
            await self.process_message(msg,chat,True)

    async def send(self, peer, text, file, *, reply_to=None, formats=(), native_card=False):
        from pymax.api.messages.payloads import ReplyLink, SendMessagePayload, SendMessagePayloadMessage
        from pymax.api.response import require_payload_model
        from pymax.exceptions import ApiError
        from pymax.protocol import Opcode
        from pymax.types.domain import Message
        from content import MAX_FORMATS
        if native_card:
            return str((await self.client.send_message(int(peer),text,reply_to=int(reply_to) if reply_to else None)).id)
        types={kind:name for name,kind in MAX_FORMATS.items() if name!="CODE"}
        elements=[{"type":types[r["type"]],"from":r["start"],"length":r["end"]-r["start"],
                   **({"attributes":{"url":r["url"]}} if r["type"]=="link" else {})} for r in formats]
        service=self.client._app.api.messages
        attaches=[]
        if file:
            from pymax import File, Video, Voice
            data = base64.b64decode(file["bytes"],validate=True)
            if file.get("kind") == "audio":
                value = Voice(raw=data,name="voice.ogg",duration=max(1,int(file["duration"])))
            elif file.get("kind") == "photo":
                from pymax import Photo
                value = Photo(raw=data,name=file["name"])
            elif file.get("kind") == "video":
                value = Video(raw=data,name=file["name"])
            elif file.get("kind") in ("gif","sticker"):
                value = Video(raw=await asyncio.to_thread(animation_file,data),name="animation.mp4")
            else:
                value = File(raw=data,name=file["name"])
            attaches=await service._upload_attachments([value])
        outgoing=SendMessagePayload(chat_id=int(peer),notify=True,message=SendMessagePayloadMessage(
            text=text or None,cid=service._next_cid(),elements=elements,attaches=attaches,
            link=ReplyLink(message_id=int(reply_to)) if reply_to is not None else None))
        try:
            result=await service.app.invoke(Opcode.MSG_SEND,outgoing.to_payload())
        except ApiError as error:
            if error.error!="attachment.not.ready" or not attaches:
                raise
            await service._process_attachment_error(attaches)
            result=await service.app.invoke(Opcode.MSG_SEND,outgoing.to_payload())
        return str(require_payload_model(result,Message).id)

    async def logout(self):
        if self.client and self.active:
            await self.client.logout()
