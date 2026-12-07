import { createHmac, createHash, timingSafeEqual } from "node:crypto";
import { phoneNumber } from "./deal-access.mjs";
const env = process.env;
const crmOrigin =
  env.AMO_SUBDOMAIN && /^[a-z0-9-]+$/.test(env.AMO_SUBDOMAIN)
    ? `https://${env.AMO_SUBDOMAIN}.amocrm.ru`
    : "";
const chatsReady = Boolean(env.AMO_SCOPE_ID && env.AMO_CHANNEL_SECRET);
function equal(secret, actual) {
  if (!secret || !actual) return false;
  const a = Buffer.from(String(secret)),
    b = Buffer.from(String(actual));
  return a.length === b.length && timingSafeEqual(a, b);
}
function signature(alg, secret, raw) {
  return createHmac(alg, secret).update(raw).digest("hex");
}
async function amoPost(path, data) {
  const body = JSON.stringify(data),
    date = new Date().toUTCString(),
    hash = createHash("md5").update(body).digest("hex"),
    type = "application/json";
  const sig = signature(
    "sha1",
    env.AMO_CHANNEL_SECRET,
    ["POST", hash, type, date, path].join("\n"),
  );
  const r = await fetch("https://amojo.amocrm.ru" + path, {
    method: "POST",
    headers: {
      Date: date,
      "Content-Type": type,
      "Content-MD5": hash,
      "X-Signature": sig,
    },
    body,
    signal: AbortSignal.timeout(12000),
  });
  if (!r.ok) throw Error("amoCRM HTTP " + r.status);
  return r.text();
}
async function readEntity(type, id, userId, withRelations) {
  if (!id || !env.AMO_TOKEN || !crmOrigin) return null;
  if (!/^[1-9]\d*$/.test(String(id)) || !/^[1-9]\d*$/.test(String(userId)))
    throw Error("Некорректный ID amoCRM");
  const res = await fetch(crmOrigin + "/api/v4/" + type + "/" + id + (withRelations ? "?with=" + encodeURIComponent(withRelations) : ""), {
    headers: {
      Authorization: "Bearer " + env.AMO_TOKEN,
      "X-Context-User-ID": String(userId),
    },
    signal: AbortSignal.timeout(12000),
  });
  if (!res.ok)
    throw Object.assign(Error("Не удалось открыть карточку amoCRM"), {http:[403,404].includes(res.status)?404:503});
  if (res.status === 204) throw Object.assign(Error("Карточка недоступна в amoCRM"), {http:404});
  return res.json();
}
async function readCollection(type, userId, filter, values, relations = "", extraFilters = {}) {
  if (!env.AMO_TOKEN || !crmOrigin) throw Object.assign(Error("Попросите администратора подключить amoCRM к BeChat."), {http:503});
  const items = [];
  for (let page = 1; page <= 1000; page++) {
    const url = new URL("/api/v4/" + type,crmOrigin);
    url.searchParams.set("limit","250");
    url.searchParams.set("page",String(page));
    if (relations) url.searchParams.set("with",relations);
    for (const [key,value] of Object.entries(extraFilters)) url.searchParams.set("filter["+key+"]",value);
    for (const id of values) url.searchParams.append("filter["+filter+"][]",String(id));
    const response = await fetch(url,{
      headers:{Authorization:"Bearer "+env.AMO_TOKEN,"X-Context-User-ID":String(userId),Accept:"application/json"},
      redirect:"error",signal:AbortSignal.timeout(8000),
    });
    if (response.status === 204 || (type === "contacts" && response.status === 403)) return items;
    if (!response.ok) break;
    const data = await response.json();
    if (!Array.isArray(data._embedded?.[type])) break;
    items.push(...data._embedded[type]);
    if (!data._links?.next) return items;
  }
  throw Object.assign(Error("amoCRM не подтвердила список сделок. Попробуйте ещё раз."),{http:503});
}
let cachedStaff = null, loadingStaff = null;
function readStaff() {
  if (!env.AMO_TOKEN || !crmOrigin) return Promise.resolve(null);
  if (cachedStaff?.expires > Date.now()) return Promise.resolve(cachedStaff.users);
  if (loadingStaff) return loadingStaff;
  loadingStaff = (async () => {
    const users = [];
    for (let page = 1; page <= 20; page++) {
      const response = await fetch(crmOrigin + "/api/v4/users?limit=250&page=" + page, {
        headers: { Authorization: "Bearer " + env.AMO_TOKEN, Accept: "application/json" },
        redirect: "error", signal: AbortSignal.timeout(6000),
      });
      if (!response.ok) throw Error("Список сотрудников недоступен");
      if (response.status === 204) break;
      const data = await response.json();
      if (!Array.isArray(data._embedded?.users)) throw Error("Формат списка сотрудников");
      for (const user of data._embedded.users) {
        if (!/^[1-9]\d{0,15}$/.test(String(user.id))) continue;
        users.push({ uid: String(user.id), name: String(user.name || "").trim().slice(0,160),
          eligible: user.rights?.is_active === true && user.rights?.is_free !== true,
          group: user.rights?.group_id === null ? "default" : /^[1-9]\d*$/.test(String(user.rights?.group_id)) ? String(user.rights.group_id) : null });
      }
      if (!data._links?.next) {
        cachedStaff = { expires: Date.now() + 120000, users };
        break;
      }
    }
    return users;
  })().catch(() => cachedStaff?.expires > Date.now() ? cachedStaff.users : null).finally(() => { loadingStaff = null; });
  return loadingStaff;
}
const phones = new Map();
function hasCrmPhone(phone) {
  if (!env.AMO_TOKEN || !crmOrigin) return Promise.resolve(false);
  const cached = phones.get(phone);
  if (cached?.expires > Date.now()) return cached.result;
  if (phones.size >= 300) phones.delete(phones.keys().next().value);
  const entry = { expires:Date.now()+60000, result:(async () => {
    const url = new URL("/api/v4/contacts",crmOrigin);
    url.search = new URLSearchParams({ query:phone.slice(1), limit:"100" });
    const response = await fetch(url,{
      headers:{ Authorization:"Bearer " + env.AMO_TOKEN, Accept:"application/json" },
      redirect:"error", signal:AbortSignal.timeout(6000),
    });
    if (response.status === 204) return false;
    if (!response.ok) return null;
    const contacts = (await response.json())._embedded?.contacts;
    if (!Array.isArray(contacts)) return null;
    return contacts.some(c=>c.custom_fields_values?.some(field =>
      field.field_code === "PHONE" && field.values?.some(value=>phoneNumber(value.value)===phone)));
  })().catch(()=>null) };
  phones.set(phone,entry);
  entry.result.then(result=>{ if (result === null && phones.get(phone)===entry) phones.delete(phone); });
  return entry.result;
}
function importMessage(chat, m) {
  const client = {
    id: chat.id,
    name: chat.name,
    ...(["WhatsApp", "SMS"].includes(chat.channel)
      ? { profile: { phone: chat.peer } }
      : {}),
  };
  const agent = {
    id: "bechat-agent",
    ...(env.AMO_BOT_ID ? { ref_id: env.AMO_BOT_ID } : {}),
    name: m.author || "BeChat",
  };
  const t = Date.parse(m.at);
  return {
    event_type: "new_message",
    payload: {
      timestamp: Math.floor(t / 1000),
      msec_timestamp: t,
      msgid: m.id,
      conversation_id: chat.id,
      sender: m.side === "in" ? client : agent,
      ...(m.side === "out" ? { receiver: client } : {}),
      message: {
        type: "text",
        text: [
          m.quote ? "❝ " + m.quote : "",
          m.text,
          m.file ? "📎 " + m.file.name : "",
        ]
          .filter(Boolean)
          .join("\n"),
      },
      silent: m.side === "out",
    },
  };
}
export {
  crmOrigin,
  chatsReady,
  equal,
  signature,
  amoPost,
  readEntity,
  readCollection,
  readStaff,
  hasCrmPhone,
  importMessage,
};
