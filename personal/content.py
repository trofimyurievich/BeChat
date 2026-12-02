"""Translate the providers' typed content to the message shapes BeChat displays."""
import re


def card(kind, title="", detail="", **extra):
    return {"kind":kind, "title":str(title or "")[:360], "detail":str(detail or "")[:2000], **extra}


def call(direction, video, duration=0, outgoing=False):
    labels = {"MISSED":"Пропущен", "REJECTED":"Отклонён", "CANCELED":"Отменён",
              "BUSY":"Абонент занят", "DISCONNECT":"Соединение прервано"}
    side = "Исходящий" if outgoing else "Входящий"
    return card("call", side + (" видеозвонок" if video else " звонок"),
                labels.get(direction, ""), duration=max(0, int(duration or 0)))


def telegram_content(msg):
    from telethon.tl import types
    media, action = msg.media, getattr(msg, "action", None)
    if isinstance(action, types.MessageActionPhoneCall):
        reason = type(action.reason).__name__.replace("PhoneCallDiscardReason", "").upper()
        return [call(reason, action.video, action.duration, msg.out)]
    if action:
        safe = {
            "MessageActionPinMessage":"Закреплено сообщение",
            "MessageActionHistoryClear":"История чата очищена",
            "MessageActionContactSignUp":"Собеседник присоединился к Telegram",
            "MessageActionSetMessagesTTL":"Изменён срок хранения сообщений",
            "MessageActionScreenshotTaken":"Сделан снимок экрана",
            "MessageActionPaymentSent":"Платёж отправлен",
            "MessageActionGiftPremium":"Подарок Telegram Premium",
        }
        name = type(action).__name__
        return [card("event", safe.get(name, "Служебное действие Telegram"), code=name)]
    if isinstance(media, types.MessageMediaContact):
        name = " ".join(filter(None, (media.first_name,media.last_name)))
        return [card("contact",name or "Контакт",media.phone_number)]
    if isinstance(media, (types.MessageMediaGeo, types.MessageMediaGeoLive, types.MessageMediaVenue)):
        geo = media.geo
        return [card("location",getattr(media,"title","") or "Геопозиция",getattr(media,"address",""),
                     latitude=getattr(geo,"lat",None),longitude=getattr(geo,"long",None))]
    if isinstance(media, types.MessageMediaPoll):
        votes={vote.option:vote.voters for vote in media.results.results or []}
        return [card("poll", media.poll.question.text, options=[
            {"text":a.text.text,"votes":votes.get(a.option)} for a in media.poll.answers])]
    if isinstance(media, types.MessageMediaDice):
        return [card("dice",media.emoticon,str(media.value))]
    if isinstance(media, types.MessageMediaInvoice):
        return [card("invoice",media.title,media.description)]
    webpage=getattr(media,"webpage",None)
    if isinstance(webpage, types.WebPage):
        return [card("link",webpage.title or webpage.site_name or "Ссылка",webpage.description,url=webpage.url)]
    return []


TG_FORMATS={"MessageEntityBold":"bold", "MessageEntityItalic":"italic", "MessageEntityUnderline":"underline",
            "MessageEntityStrike":"strike", "MessageEntityCode":"mono", "MessageEntityPre":"mono",
            "MessageEntityTextUrl":"link"}
MAX_FORMATS={"STRONG":"bold","EMPHASIZED":"italic","UNDERLINE":"underline","STRIKETHROUGH":"strike",
             "LINK":"link","MONOSPACED":"mono","CODE":"mono"}


def telegram_formats(msg):
    return [{"type":TG_FORMATS[type(r).__name__],"start":r.offset,"end":r.offset+r.length,
             "url":getattr(r,"url",None)} for r in msg.entities or [] if type(r).__name__ in TG_FORMATS]


def max_formats(msg):
    rows=[]
    for r in msg.elements or []:
        if r.type in MAX_FORMATS and isinstance(r.from_,int) and isinstance(r.length,int):
            rows.append({"type":MAX_FORMATS[r.type],"start":r.from_,"end":r.from_+r.length,
                         "url":getattr(r.attributes,"url",None)})
    return rows


def max_content(item, outgoing):
    kind=str(getattr(item.type,"value",item.type)).upper()
    if kind=="CALL":
        entry=call(getattr(item.hangup_type,"value",""),getattr(item.call_type,"value","")=="VIDEO",
                   (item.duration or 0)//1000,outgoing)
        entry["durationUnit"]="seconds"
        return [entry]
    if kind=="CONTACT":
        return [card("contact",item.name or " ".join(filter(None,(item.first_name,item.last_name))) or "Контакт")]
    if kind=="POLL":
        votes={v.answer_id:v.vote_count for v in getattr(item.state,"result",None) or []}
        return [card("poll",item.title,options=[{"text":a.text,"votes":votes.get(a.answer_id)} for a in item.answers])]
    if kind=="SHARE":
        return [card("link",item.title or "Ссылка",item.description,url=item.url)]
    if kind=="INLINE_KEYBOARD":
        return [card("choice",getattr(button,"text",None) or getattr(button,"title",None),
                     url=getattr(button,"url",None)) for row in item.buttons for button in row]
    if kind=="CONTROL":
        names={"PIN_MESSAGE":"Закреплено сообщение","UNPIN_MESSAGE":"Сообщение откреплено",
               "CHAT_PIN_MESSAGE":"Закреплено сообщение","CALL":"Звонок"}
        code=item.event
        return [card("event",item.title or names.get(code,"Служебное действие MAX"),code=code)]
    if kind=="LOCATION":
        return [card("location","Геопозиция",latitude=getattr(item,"latitude",None),longitude=getattr(item,"longitude",None))]
    return [card("unavailable","Вложение MAX",code=kind)]


def whatsapp_content(msg):
    results=[]
    wrappers={"ephemeralMessage","documentWithCaptionMessage","editedMessage","groupMentionedMessage"}
    for _ in range(4):
        nested=next((v.message for f,v in msg.ListFields() if f.name in wrappers and v.HasField("message")),None)
        if nested is None:
            break
        msg=nested
    known={"conversation","extendedTextMessage","imageMessage","videoMessage","audioMessage","stickerMessage",
           "documentMessage","ptvMessage","messageContextInfo","senderKeyDistributionMessage"}
    for field,v in msg.ListFields():
        name=field.name
        if name in known:
            continue
        if name in ("contactMessage","contactsArrayMessage"):
            for contact in (v.contacts if name=="contactsArrayMessage" else [v]):
                numbers=re.findall(r"^TEL[^:\r\n]*:([^\r\n]+)",contact.vcard,re.M|re.I)
                results.append(card("contact",contact.displayName or "Контакт", "\n".join(numbers[:4])))
        elif name in ("locationMessage","liveLocationMessage"):
            results.append(card("location",getattr(v,"name","") or "Геопозиция",
                                getattr(v,"address","") or getattr(v,"caption",""),
                                latitude=v.degreesLatitude,longitude=v.degreesLongitude))
        elif name.startswith("pollCreationMessage") and hasattr(v,"options"):
            results.append(card("poll",v.name,options=[{"text":o.optionName} for o in v.options]))
        elif name in ("buttonsResponseMessage","listResponseMessage","templateButtonReplyMessage"):
            label=getattr(v,"selectedDisplayText","") or getattr(v,"title","") or getattr(v,"selectedId","")
            results.append(card("choice",label or "Выбран вариант",getattr(v,"description","")))
        elif name in ("call","callLogMessage"):
            results.append(call("",False,getattr(v,"durationSecs",0)))
        elif name=="reactionMessage":
            if v.text:
                results.append(card("reaction",v.text))
        elif name in ("viewOnceMessage","viewOnceMessageV2","viewOnceMessageV2Extension"):
            results.append(card("unavailable","Одноразовое медиа","Открывается в WhatsApp"))
        elif name in ("protocolMessage","pollUpdateMessage"):
            continue
        else:
            label=getattr(v,"title","") or getattr(v,"name","") or getattr(v,"caption","")
            results.append(card("unavailable",label or "Вложение WhatsApp",code=name))
    return msg, results
