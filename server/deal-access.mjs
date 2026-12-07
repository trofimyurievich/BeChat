import smsCore from "../dist/sms-core.js";
import { chatKeys, telegramName } from "./crm-links.mjs";

export const crmId = (value) => /^[1-9]\d{0,15}$/.test(String(value ?? ""));
export function phoneNumber(value) {
  try { return smsCore.normalize(value); } catch { return ""; }
}

export function identifiers(record) {
  const values = new Set();
  for (const field of record.custom_fields_values || []) {
    const label = String(field.field_name || "").toLowerCase();
    const compact = label.replace(/[^\p{L}\p{N}]/gu, "");
    for (const entry of field.values || []) {
      const value = String(entry.value ?? "").trim();
      const tg = /телеграм|telegram|^tg\b/.test(label);
      const max = /макс|max/.test(label);
      const id = /(?:id|ид)/.test(compact);
      if (id && /^[1-9]\d{0,18}$/.test(value)) {
        if (tg) values.add("tgid:" + value);
        if (max) values.add("maxid:" + value);
      }
      if (!id && (field.field_code === "PHONE" || /телефон|phone/.test(label) || tg || max || /whatsapp/.test(label))) {
        const phone = /^[+\d][\d ()+-]{6,23}$/.test(value) && phoneNumber(value);
        if (phone) values.add(phone);
      }
      if (!id && (tg || /^(?:https?:\/\/)?(?:t\.me|telegram\.me)\//i.test(value))) {
        const username = telegramName(value);
        if (username) values.add("tg:" + username);
      }
    }
  }
  return values;
}

function fail(http, message) {
  throw Object.assign(new Error(message), { http });
}

function contactIds(record) {
  return [...new Set((record._embedded?.contacts || []).map(c => String(c.id)).filter(crmId))];
}

function cardFrom(type, record, contacts, uid) {
  const keys = new Map(), contactByKey = new Map();
  const groups = [record, ...contacts].map((entity,index) => {
    const group = new Map();
    for (const key of identifiers(entity)) {
      group.set(key, String(entity.name || record.name || key).slice(0,160));
      if (!index && type === "leads") continue;
      const owner = String(entity.id);
      contactByKey.set(key, !contactByKey.has(key) || contactByKey.get(key) === owner ? owner : null);
    }
    return group;
  });
  for (const group of groups) for (const [key,name] of group) keys.set(key,name);
  const responsibleId = crmId(record.responsible_user_id) ? String(record.responsible_user_id) : "";
  return { type,id:String(record.id),keys,groups,contactByKey,name:record.name,price:record.price,
    contacts, responsibleId,assigned:type==="leads" && responsibleId === uid };
}

export function dealReader(readEntity) {
  const cache = new Map();
  async function load(type, id, uid) {
    const record = await readEntity(type, id, uid, type === "leads" ? "contacts" : undefined);
    if (!record || String(record.id) !== id) fail(503, "BeChat не смог подтвердить доступ к карточке через amoCRM.");
    const contacts = [];
    if (type === "leads") {
      const ids = contactIds(record);
      if (ids.length > 100) fail(422, "В сделке слишком много связанных контактов.");
      for (let i = 0; i < ids.length; i += 5) {
        const group = await Promise.all(ids.slice(i, i + 5).map(cid => readEntity("contacts", cid, uid, "leads").catch(error => {
          if (error.http === 403 || error.http === 404) return null;
          throw error;
        })));
        contacts.push(...group.filter(c => crmId(c?.id) && ids.includes(String(c.id))));
      }
    }
    return cardFrom(type,record,contacts,uid);
  }
  return async (u, type, id, number = "") => {
    if (!["leads","contacts"].includes(type) || !crmId(id)) fail(400, "Откройте карточку сделки или контакта в amoCRM.");
    const cacheKey = [u.uid, type, id].join(":");
    const now = Date.now();
    let entry = cache.get(cacheKey);
    if (!entry || entry.expires <= now) {
      if (cache.size >= 300) cache.delete(cache.keys().next().value);
      entry = { expires: now + 8000, result: load(type, id, String(u.uid)) };
      cache.set(cacheKey, entry);
      entry.result.catch(() => { if (cache.get(cacheKey) === entry) cache.delete(cacheKey); });
    }
    const card = await entry.result;
    if (!number) return card;
    const phone = phoneNumber(number);
    if (!card.keys.has(phone)) fail(404, "Этот номер отсутствует в открытой карточке.");
    const contactGroups = card.groups.slice(1).filter(group => group.has(phone));
    const exact = contactGroups.length === 1 ? contactGroups[0] :
      card.groups.length === 1 && card.groups[0].has(phone) ? card.groups[0] : null;
    return {
      ...card,
      keys: new Map([[phone, card.keys.get(phone)], ...[...(exact || [])].filter(([key]) => !key.startsWith("+"))]),
    };
  };
}

export function workspaceReader(readCollection) {
  const recent = new Map();
  async function load(uid, owners) {
    const leads = new Map(), contacts = new Map();
    const allowed = new Set(owners);
    for (let start=0; start<owners.length; start+=40) {
      const page = await readCollection("leads",uid,"responsible_user_id",owners.slice(start,start+40),"contacts");
      for (const record of page) if (crmId(record.id) && allowed.has(String(record.responsible_user_id))) leads.set(String(record.id),record);
    }
    const ids = [...new Set([...leads.values()].flatMap(contactIds))];
    // Keep the CRM filter size and employee context, overlap at most three requests.
    for (let offset=0; offset<ids.length; offset+=240) {
      const batches=[];
      for(let start=offset;start<Math.min(ids.length,offset+240);start+=80)
        batches.push(ids.slice(start,start+80));
      const pages=await Promise.all(batches.map(batch=>readCollection("contacts",uid,"id",batch)));
      pages.forEach((page,i)=>{
        const requested=new Set(batches[i]);
        for(const item of page)if(requested.has(String(item.id)))contacts.set(String(item.id),item);
      });
    }
    const byKey = new Map();
    const ordered = [...leads.values()].sort((a,b)=>(b.updated_at||0)-(a.updated_at||0));
    for (const record of ordered) {
      const card = cardFrom("leads",record,contactIds(record).map(id=>contacts.get(id)).filter(Boolean),uid);
      for (const key of card.keys.keys()) {
        if (!byKey.has(key)) byKey.set(key,[]);
        byKey.get(key).push(card);
      }
    }
    return byKey;
  }
  return (uid, owners) => {
    const cacheKey = [uid,...[...owners].sort()].join(":");
    if (recent.get(cacheKey)?.until > Date.now()) return recent.get(cacheKey).work;
    if (recent.size >= 24) recent.delete(recent.keys().next().value);
    const work = load(String(uid),owners);
    const entry = {until:Infinity,work};
    recent.set(cacheKey,entry);
    work.then(()=>{entry.until=Date.now()+25000;},()=>{if(recent.get(cacheKey)===entry)recent.delete(cacheKey);});
    return work;
  };
}

export function matchesDeal(row, card) {
  return Boolean(card && chatKeys(row).some(key => card.keys.has(key)));
}

export function recipientChoices(card, channel) {
  if (!card) return [];
  const keys = [...card.keys];
  const visible = keys.filter(([key]) => key.startsWith("+") || (channel === "Telegram" && key.startsWith("tg:")));
  return visible.map(([key, name]) => ({ key, name, address: key.startsWith("tg:") ? "@" + key.slice(3) : key,
    ...(card.contactByKey?.get(key) ? { contactId:card.contactByKey.get(key) } : {}) }));
}

export function relatedDealReader(readCollection) {
  const cache = new Map();
  return (uid, contact) => {
    const ids = [...new Set((contact._embedded?.leads || []).map(lead=>String(lead.id)).filter(crmId))];
    if (!ids.length) return Promise.resolve([]);
    const key = uid + ":" + contact.id;
    const signature = ids.sort().join(",");
    const now = Date.now();
    const previous = cache.get(key);
    if (previous?.signature === signature && previous.expires > now) return previous.result;
    if (cache.size >= 300) cache.delete(cache.keys().next().value);
    const allowed = new Set(ids);
    const result = (async () => {
      const cards = new Map();
      for (let offset=0; offset<ids.length; offset+=80) {
        const records = await readCollection("leads",uid,"id",ids.slice(offset,offset+80),"contacts");
        for (const record of records) {
          if (allowed.has(String(record.id)) && contactIds(record).includes(String(contact.id))) {
            cards.set(String(record.id),cardFrom("leads",record,[contact],String(uid)));
          }
        }
      }
      return [...cards.values()];
    })();
    const entry = {signature,expires:now+30000,result};
    cache.set(key,entry);
    return result;
  };
}
