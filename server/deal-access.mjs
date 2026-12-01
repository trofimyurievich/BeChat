import smsCore from "../dist/sms-core.js";
import { chatKeys, telegramName } from "./crm-links.mjs";

export const crmId = (value) => /^[1-9]\d{0,15}$/.test(String(value ?? ""));
export function phoneNumber(value) {
  try { return smsCore.normalize(value); } catch { return ""; }
}

function identifiers(record) {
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

export function dealReader(readEntity) {
  const cache = new Map();
  async function load(type, id, uid) {
    const record = await readEntity(type, id, uid, type === "leads" ? "contacts" : undefined);
    if (!record || String(record.id) !== id) fail(503, "BeChat не смог подтвердить доступ к карточке через amoCRM.");
    const contacts = [];
    if (type === "leads") {
      const ids = [...new Set((record._embedded?.contacts || []).map(c => String(c.id)).filter(crmId))];
      if (ids.length > 100) fail(422, "В сделке слишком много связанных контактов.");
      for (let i = 0; i < ids.length; i += 5) {
        const group = await Promise.all(ids.slice(i, i + 5).map(cid => readEntity("contacts", cid, uid).catch(error => {
          if (error.http === 403 || error.http === 404) return null;
          throw error;
        })));
        contacts.push(...group.filter(c => crmId(c?.id) && ids.includes(String(c.id))));
      }
    }
    const keys = new Map();
    const groups = [record, ...contacts].map(entity => {
      return new Map([...identifiers(entity)].map(key => [key, String(entity.name || record.name || key).slice(0, 160)]));
    });
    for (const group of groups) {
      for (const [key, name] of group) keys.set(key, name);
    }
    return { type, id, keys, groups, name: record.name, price: record.price, assigned: type === "leads" && String(record.responsible_user_id) === uid };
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

export function matchesDeal(row, card) {
  return Boolean(card && chatKeys(row).some(key => card.keys.has(key)));
}

export function recipientChoices(card, channel) {
  if (!card) return [];
  const keys = [...card.keys];
  const visible = keys.filter(([key]) => key.startsWith("+") || (channel === "Telegram" && key.startsWith("tg:")));
  return visible.map(([key, name]) => ({ key, name, address: key.startsWith("tg:") ? "@" + key.slice(3) : key }));
}
