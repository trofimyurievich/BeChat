import { asksClient, prepareDraft, model as draftModel, readDraft } from "./cloudflare-draft.mjs";
import { openDealTasks } from "./open-deal-tasks.mjs";
import { companyPeerReader } from "./peer-access.mjs";
import release from "../package.json" with { type: "json" };
import { chatKeys, crmLinks, telegramName } from "./crm-links.mjs";
import { organizationSms } from "./organization-sms.mjs";
import { createBroadcasts } from "./broadcasts.mjs";
import { crmId, dealReader, workspaceReader, relatedDealReader, matchesDeal, phoneNumber, recipientChoices } from "./deal-access.mjs";
import { restoreMaxChats } from "./max-reconnect.mjs";
import { makeCard, cardPages, cardAnnouncement } from "./cards.mjs";
import { searchGifs, getAnimation, normalizeVoice, voiceText, cachedVoiceText } from "./media.mjs";
import { createReadReceipts } from "./receipts.mjs";
import { createAuth, authConfig } from "./auth.mjs";
import { legacyMedia, seal, unseal } from "./accounts.mjs";
import { createPersonal, corporateOwner } from "./personal.mjs";
import { createSmsService } from "./sms.mjs";
import { corporateAccess } from "./corporate-access.mjs";
import { storageCheck } from "./diagnostics.mjs";
import { scheduleDatabaseTask } from "./maintenance.mjs";
import { workbookPreview } from "./workbook.mjs";
import smsCore from "../dist/sms-core.js";
import messageContent from "../dist/message-content.js";
import { get as httpsGet } from "node:https";
import { rootCertificates } from "node:tls";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import { createServer } from "node:http";
import { DatabaseSync } from "node:sqlite";
import { mkdirSync, readdirSync, readFileSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { resolve, dirname, extname } from "node:path";
import { fileURLToPath } from "node:url";
import { createHash, createHmac, randomUUID } from "node:crypto";
import {
  configured,
  waTemplates,
  sendProvider,
  parseTelegram,
  parseWhatsApp,
  fetchMedia,
} from "./providers.mjs";
import {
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
} from "./amo.mjs";
const env = process.env,
  base = dirname(fileURLToPath(import.meta.url)),
  dist = resolve(base, "../dist");
const uiHash=createHash("sha256");
for (const asset of readdirSync(dist).filter(s=>/\.(html|js|css)$/.test(s)).sort())
  uiHash.update(asset).update(readFileSync(resolve(dist,asset)));
const uiBuild=uiHash.digest("hex").slice(0,16);
const maxAuthority = await readFile(new URL("./max-root.pem", import.meta.url), "utf8");
function maxDownload(url, signal, headers) {
  const onMax = url.hostname==="oneme.ru" || url.hostname.endsWith(".oneme.ru") || url.hostname==="max.ru" || url.hostname.endsWith(".max.ru");
  if (!onMax) return fetch(url,{redirect:"manual",signal,headers});
  return new Promise((done,reject) => {
    const request=httpsGet(url,{signal,headers,ca:[...rootCertificates,maxAuthority]}, response => {
      done(new Response(Readable.toWeb(response),{status:response.statusCode,headers:response.headers}));
    });
    request.once("error",reject);
  });
}
const authSettings = authConfig(env);
const dbPath = resolve(env.BECHAT_DB || "data/bechat.sqlite");
mkdirSync(dirname(dbPath), { recursive: true });
const db = new DatabaseSync(dbPath);
db.function("chat_fold", { deterministic:true }, value=>String(value??"").toLocaleLowerCase("ru").replaceAll("ё","е"));
db.exec(`PRAGMA journal_mode=WAL; PRAGMA foreign_keys=ON;
CREATE TABLE IF NOT EXISTS chats(id TEXT PRIMARY KEY,channel TEXT,peer TEXT,owner TEXT,meta TEXT,UNIQUE(channel,peer));
CREATE INDEX IF NOT EXISTS chats_owner ON chats(owner);
CREATE TABLE IF NOT EXISTS cloudflare_ai_credentials(slot INTEGER PRIMARY KEY CHECK(slot=1), encrypted TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS messages(id TEXT PRIMARY KEY,chat TEXT REFERENCES chats(id),remote TEXT,body TEXT);
CREATE TABLE IF NOT EXISTS provider_deletions(
  account TEXT NOT NULL, peer TEXT NOT NULL, remote TEXT NOT NULL,
  PRIMARY KEY(account,peer,remote)
);
CREATE TABLE IF NOT EXISTS provider_reactions(
  chat TEXT NOT NULL, remote TEXT NOT NULL, actor TEXT NOT NULL, live INTEGER NOT NULL, counts TEXT NOT NULL,
  PRIMARY KEY(chat,remote,actor)
);
CREATE TABLE IF NOT EXISTS message_views(message TEXT REFERENCES messages(id),login TEXT,edited_text TEXT,reaction TEXT,hidden INTEGER NOT NULL DEFAULT 0,PRIMARY KEY(message,login));
CREATE INDEX IF NOT EXISTS msg_chat ON messages(chat);
CREATE TABLE IF NOT EXISTS chat_reads(
  login TEXT NOT NULL, chat TEXT NOT NULL, position INTEGER NOT NULL, PRIMARY KEY(login,chat)
);
CREATE INDEX IF NOT EXISTS msg_chat_date ON messages(chat,json_extract(body,'$.at'));
CREATE INDEX IF NOT EXISTS msg_chat_remote ON messages(chat,remote);
CREATE TABLE IF NOT EXISTS crm_chat_links(owner TEXT,chat TEXT REFERENCES chats(id),lead TEXT,contact TEXT,PRIMARY KEY(owner,chat,lead,contact));
CREATE TABLE IF NOT EXISTS crm_contact_numbers(owner TEXT,lead TEXT,contact TEXT,phone TEXT,PRIMARY KEY(owner,lead,contact,phone));
CREATE TABLE IF NOT EXISTS crm_phone_checks(owner TEXT,phone TEXT,checked INTEGER NOT NULL,PRIMARY KEY(owner,phone));
CREATE INDEX IF NOT EXISTS crm_exact_phone ON crm_contact_numbers(owner,phone);
CREATE TABLE IF NOT EXISTS avatars(chat TEXT PRIMARY KEY REFERENCES chats(id),digest TEXT NOT NULL, jpeg TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS files(id TEXT PRIMARY KEY,owner TEXT,chat TEXT,name TEXT,mime TEXT,size INTEGER,remote TEXT,bytes BLOB);
CREATE TABLE IF NOT EXISTS templates(id TEXT PRIMARY KEY,title TEXT,text TEXT);
CREATE TABLE IF NOT EXISTS jobs(id TEXT PRIMARY KEY,path TEXT,body TEXT,attempt INTEGER DEFAULT 0,due INTEGER DEFAULT 0);
CREATE TABLE IF NOT EXISTS wa_receipts(remote TEXT PRIMARY KEY,status TEXT);
CREATE TABLE IF NOT EXISTS feedback(id TEXT PRIMARY KEY,uid TEXT NOT NULL,kind TEXT NOT NULL,body TEXT NOT NULL,at INTEGER NOT NULL,delivered INTEGER NOT NULL DEFAULT 0);
CREATE TABLE IF NOT EXISTS analytics_visits(uid TEXT NOT NULL,day TEXT NOT NULL,PRIMARY KEY(uid,day));`);
const feedbackColumns = new Set(db.prepare("PRAGMA table_info(feedback)").all().map(row=>row.name));
if (!feedbackColumns.has("lead")) db.exec("ALTER TABLE feedback ADD COLUMN lead TEXT");
if (!feedbackColumns.has("lead_name")) db.exec("ALTER TABLE feedback ADD COLUMN lead_name TEXT");
const run = (sql, ...a) => db.prepare(sql).run(...a),
  one = (sql, ...a) => db.prepare(sql).get(...a),
  many = (sql, ...a) => db.prepare(sql).all(...a);
const transaction = (fn) => {
  db.exec("BEGIN IMMEDIATE");
  try {
    const r = fn();
    db.exec("COMMIT");
    return r;
  } catch (e) {
    db.exec("ROLLBACK");
    throw e;
  }
};
for (const r of many(
  "SELECT * FROM messages WHERE json_extract(body,'$.status')='sending' AND COALESCE(json_extract(body,'$.sms.transport'),'')!='android'",
)) {
  const m = JSON.parse(r.body);
  m.status = "unknown";
  run("UPDATE messages SET body=? WHERE id=?", JSON.stringify(m), m.id);
}
const broadcasts = createBroadcasts(db, transaction);
const broadcastOwner = u => authSettings.tenant + ":" + u.uid;
const stamp = () => new Date().toISOString(),
  id = () => randomUUID();
const bad = (n, msg) => {
  throw Object.assign(Error(msg), { http: n });
};
const trim = (s, n = 400) =>
  String(s ?? "")
    .trim()
    .slice(0, n);
const auth = createAuth(db, authSettings, {
  readBody, json,
  browserStaffStatus: async uid => {
    const roster=await readStaff();
    return roster ? roster.some(person=>person.uid===uid && person.eligible) : null;
  },
});
const feedbackConfigured=/^\d+:[A-Za-z0-9_-]+$/.test(env.BECHAT_FEEDBACK_BOT_TOKEN||"") &&
  /^-?\d+$/.test(env.BECHAT_FEEDBACK_CHAT_ID||"");
let feedbackSending=false;
async function deliverFeedback(){
  if(feedbackSending||!feedbackConfigured)return;
  feedbackSending=true;
  try{
    const items=many("SELECT f.*,s.name FROM feedback f LEFT JOIN amo_staff s ON s.uid=f.uid WHERE delivered=0 ORDER BY at LIMIT 10");
    for(const item of items){
      const kind=item.kind==="bug"?"Ошибка":"Идея";
      const link = crmOrigin && crmId(item.lead) ? crmOrigin+"/leads/detail/"+item.lead : "";
      const context = link ? "\n\n"+(item.lead_name || "Сделка №"+item.lead)+"\n"+link : "";
      const response=await fetch("https://api.telegram.org/bot"+env.BECHAT_FEEDBACK_BOT_TOKEN+"/sendMessage",{
        method:"POST",headers:{"Content-Type":"application/json"},
        body:JSON.stringify({chat_id:env.BECHAT_FEEDBACK_CHAT_ID,text:"BeChat · "+kind+"\n"+(item.name||"Сотрудник")+"\n\n"+item.body+context,
          link_preview_options:{is_disabled:true}}),
        signal:AbortSignal.timeout(10000),
      });
      if(!response.ok||!(await response.json()).ok)break;
      run("UPDATE feedback SET delivered=1 WHERE id=?",item.id);
    }
  }catch{console.warn("BeChat feedback delivery will retry");}
  finally{feedbackSending=false;}
}
setInterval(deliverFeedback,30000).unref();
const clockId = randomUUID(), revisions = new Map(), listeners = new Set();
let sequence = 0, sharedRevision = 0;
function signal(chat) {
  const row = one("SELECT owner,meta,channel FROM chats WHERE id=?",chat);
  if (!row) return;
  const meta = JSON.parse(row.meta);
  if (row.owner === corporateOwner && row.channel !== "SMS" && meta.accountId) {
    const uids = new Set([...grants.members(meta.accountId, true), ...grants.observers(meta.accountId)]);
    for (const { uid, login } of many("SELECT uid,login FROM amo_staff")) if (uids.has(uid)) revisions.set(login, ++sequence);
  } else if (meta.accountId) revisions.set(row.owner,++sequence);
  else sharedRevision = ++sequence;
  for (const fn of listeners) fn();
}
function revision(login) { return clockId + ":" + Math.max(sharedRevision,revisions.get(login)||0); }
function listenChanges(login,since,res) {
  const finish = () => { clean(); json(res,{revision:revision(login)}); };
  const change = () => { if (revision(login)!==since) finish(); };
  const clean = () => { clearTimeout(timer); listeners.delete(change); res.off("close",clean); };
  const timer = setTimeout(finish,22000);
  res.once("close",clean);
  listeners.add(change);
  change();
}
function normalPhone(value) {
  try { return smsCore.normalize(value); } catch { return ""; }
}
const checkCompanyPeer=companyPeerReader(crmOrigin,env.AMO_TOKEN);
const accounts = createPersonal(db, (value) => transaction(() => ingest(value)), {
  async checkPeer(account,event) {
    const corporate=account.owner===corporateOwner;
    const uid=corporate ? String(env.BECHAT_FOUNDER_ID) : account.owner.split(":").at(-1);
    const owners=corporate ? accounts.corporateMembers(account.id) : [uid];
    if (!crmId(uid) || !owners.length || !owners.every(crmId)) return false;
    const peer=String(event.peer);
    const row=one("SELECT channel,peer,meta FROM chats WHERE owner=? AND channel=? AND peer=?",
      account.owner,account.channel,account.id+":"+peer);
    const keys=chatKeys({channel:account.channel,peer,meta:JSON.stringify({
      remotePeer:peer,phone:event.phone,username:event.username,userId:event.userId
    })});
    if (row) keys.push(...chatKeys(row));
    if (!keys.length) return false;
    if (corporate) return checkCompanyPeer(uid,keys);
    const workspace=await loadWorkspace(uid,owners);
    return keys.some(key=>workspace.has(key));
  },
  restoreChats(account) {
    const updated = transaction(() => restoreMaxChats(db, account));
    for (const id of updated) signal(id);
  },
});
const grants = corporateAccess(db,accounts,transaction);
const personalGrant = "personal-lines";
const leadership = new Set([...authSettings.roles].filter(([,role]) => role === "founder" || role === "admin").map(([uid]) => uid));
const personalAllowed = u => u.role !== "observer" && (leadership.has(String(u.uid)) || grants.granted(personalGrant,u.uid,"send"));
const personalRestriction = "Руководитель может разрешить подключение личных аккаунтов в настройках BeQuick.";
const loadDeal = dealReader(readEntity);
const loadWorkspace = workspaceReader(readCollection);
const loadRelatedDeals = relatedDealReader(readCollection);
const getOpenDealTasks = openDealTasks(readCollection, uid=>{
  const login=one("SELECT login FROM amo_staff WHERE uid=?",uid)?.login;
  if (!login) return;
  revisions.set(login,++sequence);
  for (const notify of listeners) notify();
});
const canReviewTeam = u => Boolean(one("SELECT 1 FROM corporate_channel_grants WHERE uid=? AND mode='observe' LIMIT 1",String(u.uid)));
const staffName = (uid,staff) => staff?.find(person=>person.uid===uid)?.name ||
  (uid ? one("SELECT name FROM amo_staff WHERE uid=?",uid)?.name : "") || "";
async function loadCardFor(u, type, id, phone = "") {
  if (type === "leads") {
    const deal=await loadDeal(u,type,id,phone);
    checkCompanyPeer.remember(deal);
    return deal;
  }
  if (type !== "contacts" || !crmId(id)) bad(400,"Откройте сделку в amoCRM.");
  // A standalone contact is never authority. Intersect its identities with a
  // linked deal returned by CRM in this employee's own workspace.
  const contact = await loadDeal(u,type,id,phone);
  const mine = await loadWorkspace(u.uid,[String(u.uid)]);
  for (const key of contact.keys.keys()) {
    const lead = mine.get(key)?.find(item=>item.contactByKey.get(key)===id);
    if (lead) return {...lead,keys:new Map([...contact.keys].filter(([k])=>lead.contactByKey.get(k)===id))};
  }
  bad(404,"У контакта нет доступной сделки.");
}
const roleName = {
  founder: "Учредитель",
  admin: "Администратор",
  manager: "Менеджер",
  observer: "Наблюдатель",
};
function canSendCorporate(u, row, card) {
  if (!card?.assigned || u.role === "observer") return false;
  const { accountId, smsRoute } = JSON.parse(row.meta);
  if (row.channel !== "SMS") return Boolean(accountId && accounts.permitsCorporate(u.uid,accountId));
  const sim = smsRoute && smsService.devices.route(smsRoute);
  return sim ? Boolean(sim.device && grants.granted(sim.id,u.uid,"send")) : smsService.active()?.id === smsRoute;
}

function canSee(u, row, card) {
  if (!row || card?.type !== "leads" || !matchesDeal(row,card)) return false;
  const { accountId, smsRoute } = JSON.parse(row.meta);
  if (row.owner === corporateOwner) {
    const target = row.channel === "SMS" ? smsRoute : accountId;
    if (!target) return false;
    if (grants.granted(target,u.uid,"observe")) return true;
    if (!card.assigned) return false;
    if (row.channel !== "SMS") return accounts.permitsCorporate(u.uid,accountId);
    const sim = smsService.devices.route(smsRoute);
    return sim ? grants.granted(sim.id,u.uid,"send") : true;
  }
  if (!card.assigned || row.owner !== u.login) return false;
  if (accountId) return accounts.hasPersonal(u.login,accountId);
  return row.channel === "SMS" ? Boolean(smsService.active()) : Boolean(configured[row.channel]);
}

function cardContext(req, url) {
  const lead = req.headers["x-bechat-lead"] || url.searchParams.get("lead");
  const type = lead ? "leads" : url.searchParams.get("entity");
  const id = lead || url.searchParams.get("entityId");
  const phone = req.headers["x-bechat-phone"] || url.searchParams.get("phone") || "";
  return type || id ? { type, id, phone } : null;
}

function accountOptions(u, deal) {
  if (u.role === "observer") return [];
  const personal = deal.assigned && personalAllowed(u);
  const choices = accounts.choices(u, deal.assigned).filter(account => account.corporate || personal);
  if (deal.assigned && smsService.active()) choices.push({ id: "sms", channel: "SMS", label: smsService.active().sender, corporate: true });
  if (deal.assigned) for (const sim of smsService.devices.routes()) {
    if (sim.device && grants.granted(sim.id,u.uid,"send"))
      choices.push({ id: sim.id, channel: "SMS", label: sim.name === sim.sender ? sim.sender : sim.name + " · " + sim.sender, corporate: true });
  }
  return choices.map(account => ({ ...account, recipients: recipientChoices(deal, account.channel) }));
}

function phoneOptions(u, deal, phone) {
  const writable = accountOptions(u,deal).filter(account => account.recipients.length);
  const choices = new Map(writable.map(account => [account.id, {
    id:account.id, channel:account.channel, label:account.label, corporate:Boolean(account.corporate), writable:true,
    recipient:account.recipients.find(r => account.channel === "Telegram" && r.key.startsWith("tg:")) ||
      account.recipients.find(r => r.key === phone),
  }]));
  const shared = new Map(accounts.list(corporateOwner).filter(account => account.id).map(a => [a.id,a.label]));
  const rows = many("SELECT * FROM chats WHERE owner IN (?,?) ORDER BY rowid DESC",u.login,corporateOwner);
  const scores = new Map();
  for (const row of rows) {
    if (!canSee(u,row,deal)) continue;
    const meta = JSON.parse(row.meta);
    const route = row.channel === "SMS" ? meta.smsRoute : meta.accountId;
    if (!route) continue;
    const accountId = row.channel === "SMS" && route === smsService.active()?.id ? "sms" : route;
    let option = choices.get(accountId);
    if (!option) {
      if (row.owner !== corporateOwner) continue;
      const label = row.channel === "SMS" ? smsService.devices.route(route)?.name || smsService.active()?.sender : shared.get(route);
      option = { id:accountId, channel:row.channel, label, corporate:true, writable:false };
      choices.set(accountId,option);
    }
    const keys = chatKeys(row);
    const score = keys.some(key => /^(maxid|tgid):/.test(key) && deal.keys.has(key)) ? 3 :
      keys.includes(phone) ? 2 : 1;
    if (score > (scores.get(accountId) || 0)) {
      scores.set(accountId,score);
      option.chatId = row.id;
    }
  }
  return [...choices.values()].filter(option => option.chatId || option.recipient);
}

async function openDealChat(u, deal, input) {
  const choices = accountOptions(u, deal).filter(a => a.channel === input.channel);
  const account = choices.find(a => a.id === input.accountId) || (!input.accountId && choices[0]);
  if (!account) bad(403, "Этот канал недоступен для сделки");
  const address = trim(input.peer);
  const recipient = account.recipients.find(r => r.address === address);
  if (!recipient) bad(404, "Получатель отсутствует в открытой карточке");
  if (account.channel === "SMS") {
    const route = account.id === "sms" ? smsService.active() : smsService.getRoute(account.id);
    const row = smsService.chatFor(route, address, recipient.name, corporateOwner, {phone:address});
    return visibleChat(row.id, u, deal).id;
  }
  const owner = account.corporate ? corporateOwner : u.login;
  const candidates = many("SELECT * FROM chats WHERE owner=? AND channel=? AND json_extract(meta,'$.accountId')=?", owner, account.channel, account.id);
  const existing = candidates.find(row => matchesDeal(row, {...deal, keys:new Map([[recipient.key, recipient.name]])}));
  if (existing) return visibleChat(existing.id, u, deal).id;
  const peer = await accounts.resolvePeer(account.id, address);
  if (!accountOptions(u, deal).some(a => a.id === account.id)) bad(403, "Доступ к каналу отозван");
  return transaction(() => {
    const row = getChat(account.channel, account.id + ":" + peer, recipient.name, owner, {
      accountId: account.id, remotePeer: peer,
    });
    const meta = JSON.parse(row.meta);
    if (recipient.key.startsWith("+")) meta.phone ||= recipient.key;
    if (recipient.key.startsWith("tg:")) meta.username ||= recipient.key.slice(3);
    saveMeta(row.id, meta);
    const authorized = visibleChat(row.id, u, deal);
    signal(row.id);
    return authorized.id;
  });
}
const requireWrite = (u) => {
  if (u.role === "observer") bad(403, "Доступ только для просмотра");
};
function metadata(row, owner = auth.nameFor(row.owner)) {
  const meta = JSON.parse(row.meta);
  return {
    ...meta, id: row.id, channel: row.channel, owner,
    peer: row.channel === "SMS" ? meta.smsNumber : meta.remotePeer || row.peer,
  };
}
const saveMeta = (cid, data) =>
  run("UPDATE chats SET meta=? WHERE id=?", JSON.stringify(data), cid);
const firstOwner = auth.firstOwner;
function getChat(channel, peer, name, owner = firstOwner(), extra = {}) {
  let row = one(
    "SELECT * FROM chats WHERE channel=? AND peer=?",
    channel,
    peer,
  );
  if (!row) {
    const cid = id(),
      m = {
        name,
        stage: 0,
        tags: [],
        tasks: [],
        unanswered: 0,
        archived: false,
        pinned: false,
        ...extra,
      };
    run(
      "INSERT INTO chats VALUES(?,?,?,?,?)",
      cid,
      channel,
      peer,
      owner,
      JSON.stringify(m),
    );
    row = one("SELECT * FROM chats WHERE id=?", cid);
  }
  return row;
}
const scopePath =
  "/v2/origin/custom/" + encodeURIComponent(env.AMO_SCOPE_ID || "");
function job(j, path, body) {
  if (chatsReady)
    run(
      "INSERT OR IGNORE INTO jobs(id,path,body,due) VALUES(?,?,?,?)",
      j,
      path,
      JSON.stringify(body),
      Date.now(),
    );
}
let pumping = false;
async function pump() {
  if (pumping || !chatsReady) return;
  pumping = true;
  try {
    for (const j of many(
      "SELECT * FROM jobs WHERE due<=? ORDER BY rowid LIMIT 15",
      Date.now(),
    )) {
      // Claim before contacting amoCRM. A locked database must not trigger
      // an external POST whose acknowledgement we already know we cannot save.
      const now = Date.now();
      if (!run("UPDATE jobs SET due=? WHERE id=? AND due<=?", now + 30000, j.id, now).changes) continue;
      try {
        await amoPost(j.path, JSON.parse(j.body));
      } catch {
        run(
          "UPDATE jobs SET attempt=attempt+1,due=? WHERE id=?",
          Date.now() + Math.min(3600000, 5000 * 2 ** Math.min(j.attempt, 9)),
          j.id,
        );
        continue;
      }
      run("DELETE FROM jobs WHERE id=?", j.id);
    }
  } finally {
    pumping = false;
  }
}
scheduleDatabaseTask("amoCRM", 5000, pump);
const put = (chat, m, remote = null) => {
  run(
    "INSERT INTO messages VALUES(?,?,?,?)",
    m.id,
    chat,
    remote,
    JSON.stringify(m),
  );
  signal(chat);
};
const update = (m, remote = null) =>
  run(
    "UPDATE messages SET body=?,remote=COALESCE(?,remote) WHERE id=?",
    JSON.stringify(m),
    remote,
    m.id,
  );
const readReceipts = createReadReceipts(db, setStatus, signal);
// A late transport error can supersede acceptance, never proof of delivery.
const delivery = { sent: 1, failed: 2, delivered: 3, read: 4 };
function setStatus(m, status) {
  if (!delivery[status] || delivery[status] <= (delivery[m.status] || 0))
    return;
  m.status = status;
  update(m);
  if (m.amoId && status !== "sent")
    job(
      m.id + status,
      scopePath + "/" + encodeURIComponent(m.amoId) + "/delivery_status",
      {
        status_code: status === "read" ? 2 : status === "delivered" ? 1 : -1,
        ...(status === "failed"
          ? { error_code: 903, error: "Ошибка доставки" }
          : {}),
      },
    );
}
const automaticLinks=crmLinks(db,signal);
// Resolve an existing MAX dialog only when an employee opens a CRM card with a phone.
const maxChecks=new Map();
let maxLookup=Promise.resolve();
function matchMaxCard(owner,lead) {
  const account=accounts.pick(owner,"MAX");
  if(!account)return;
  const now=Date.now();
  for(const [key,until] of maxChecks)if(until<=now)maxChecks.delete(key);
  for(const number of automaticLinks.unresolvedMaxNumbers(owner,lead,account)){
    const key=account+"/"+number;
    if(maxChecks.has(key) || maxChecks.size>=1500)continue;
    maxChecks.set(key,now+3600000);
    maxLookup=maxLookup.then(async()=>{
      if(accounts.pick(owner,"MAX")!==account)return;
      const peer=await accounts.identifyMax(account,number);
      if(peer)transaction(()=>automaticLinks.verifiedMaxPeer(owner,account,number,peer));
    }).catch(()=>{maxChecks.set(key,Date.now()+300000);});
  }
}
const presenceByChat=new Map(), presenceRequested=new Map(), mediaRecoveryRequested=new Map();
const pendingContactPhotos=new Map();
const telegramSync = new Map(), telegramSyncActive = new Set();

function syncTelegramDeal(u,deal,rows) {
  if (!deal?.assigned || !personalAllowed(u)) return;
  const account=accounts.pick(u.login,"Telegram");
  if (!account || telegramSyncActive.has(account)) return;
  const telegramRows=rows.filter(row=>row.channel==="Telegram" && row.owner===u.login &&
    JSON.parse(row.meta).accountId===account);
  const knownKeys=new Set(telegramRows.flatMap(chatKeys));
  const emptyPeers=telegramRows.filter(row=>!one("SELECT 1 FROM messages WHERE chat=? LIMIT 1",row.id))
    .map(row=>JSON.parse(row.meta).remotePeer);
  const recipients=[...emptyPeers,...[...deal.keys.keys()].flatMap(key=>{
    if (knownKeys.has(key)) return [];
    if (key.startsWith("tg:")) return ["@"+key.slice(3)];
    if (key.startsWith("tgid:")) return [key.slice(5)];
    if (key.startsWith("+")) return [key];
    return [];
  })];
  const now=Date.now();
  for (const [key,next] of telegramSync) if (next<=now) telegramSync.delete(key);
  const peer=recipients.find(value=>value && !telegramSync.has(account+":"+value));
  if (!peer || telegramSync.size>=2000) return;
  const key=account+":"+peer;
  telegramSync.set(key,now+3600000);
  telegramSyncActive.add(account);
  void accounts.syncTelegramHistory(account,peer)
    .then(found=>{if(!found) telegramSync.set(key,Date.now()+300000);})
    .catch(()=>telegramSync.set(key,Date.now()+60000))
    .finally(()=>telegramSyncActive.delete(account));
}

function recoverProviderHistory(row) {
  if(!row || !["Telegram","MAX","WhatsApp"].includes(row.channel))return;
  const meta=JSON.parse(row.meta),now=Date.now();
  if(!meta.accountId || !meta.remotePeer || (mediaRecoveryRequested.get(row.id)||0)>now)return;
  mediaRecoveryRequested.set(row.id,now+3600000);
  let ids=many(`SELECT remote FROM messages
    WHERE chat=? AND remote IS NOT NULL AND (
      json_extract(body,'$.text') IN ('[Вложение]','[Событие MAX]','[Вложение MAX]') OR
      EXISTS (SELECT 1 FROM json_each(body,'$.content')
        WHERE json_extract(value,'$.kind')='unavailable' AND (
          json_extract(value,'$.code')='wa-file' OR json_extract(value,'$.detail')='Мессенджер не передал файл')) OR
      (?='MAX' AND EXISTS (SELECT 1 FROM json_each(body,'$.content')
        WHERE json_extract(value,'$.kind')='call' AND json_extract(value,'$.duration')=86400
          AND json_extract(value,'$.durationUnit') IS NULL))
    ) ORDER BY rowid DESC LIMIT 20`,row.id,row.channel)
    .map(record=>record.remote).filter(value=>row.channel==="WhatsApp" ? /^[\w-]{6,120}$/.test(value) : /^-?\d{1,20}$/.test(value));
  if(row.channel==="MAX"){
    const recent=many(`SELECT remote FROM messages WHERE chat=? AND remote IS NOT NULL
      ORDER BY json_extract(body,'$.at') DESC,rowid DESC LIMIT 20`,row.id);
    ids=[...new Set([...recent.map(item=>item.remote),...ids])].filter(id=>/^-?\d{1,20}$/.test(id)).slice(0,30);
  }
  if(ids.length || row.channel==="MAX")void accounts.recoverHistory(meta.accountId,meta.remotePeer,ids).catch(()=>mediaRecoveryRequested.set(row.id,Date.now()+60000));
}
function normalizedCallContent(channel,items) {
  if(channel!=="MAX" || !items?.some(item=>item.kind==="call" && !item.durationUnit)) return items;
  return items.map(item=>{
    if(item.kind!=="call" || item.durationUnit) return item;
    // Older builds stored milliseconds as seconds, clipping values at 86400.
    const duration=item.duration<86400 ? Math.floor(item.duration/1000) : 0;
    return {...item,duration,durationUnit:"seconds"};
  });
}
function requestPresence(row) {
  if(!row || row.channel==="SMS")return;
  const meta=JSON.parse(row.meta);
  const now=Date.now();
  if(!meta.accountId || !meta.remotePeer || (presenceRequested.get(row.id)||0)>now)return;
  presenceRequested.set(row.id,now+60000);
  void accounts.watchPresence(meta.accountId,meta.remotePeer).catch(()=>presenceRequested.set(row.id,Date.now()+10000));
}
function updatePeerStates(rows) {
  for(const [chat,until] of typingUntil)if(until<=Date.now())typingUntil.delete(chat);
  for (const [chat, expires] of presenceRequested) {
    if (expires <= Date.now()) presenceRequested.delete(chat);
  }
  for (const row of new Set(rows.filter(Boolean))) requestPresence(row);
}
const typingUntil=new Map();
const storedReactions=db.prepare("SELECT counts FROM provider_reactions WHERE chat=? AND remote=?");
const recordReaction=db.prepare(`INSERT INTO provider_reactions VALUES(?,?,?,?,?)
  ON CONFLICT(chat,remote,actor) DO UPDATE SET counts=excluded.counts,live=excluded.live
  WHERE (excluded.live>0 OR provider_reactions.live < unixepoch()*1000-15000)
  AND (counts<>excluded.counts OR excluded.live>provider_reactions.live)`);
function updateProviderReaction(event) {
  const row=one("SELECT id FROM chats WHERE channel=? AND peer=? AND owner=?",event.channel,event.peer,event.owner);
  if (!row || !Array.isArray(event.reactions)) return;
  const counts=event.reactions.slice(0,20).filter(({emoji,count})=>typeof emoji==="string" &&
    emoji.length<=32 && /[\p{Extended_Pictographic}\p{Regional_Indicator}\u20e3]/u.test(emoji) &&
    Number.isSafeInteger(count) && count>0 && count<=100000).map(({emoji,count,peerReacted})=>({
      emoji,count,...(peerReacted===true || event.actor==="peer"?{peerReacted:true}:{}),
    }));
  const actor=["self","peer"].includes(event.actor)?event.actor:"snapshot";
  const live=event.actor==="history"?0:Date.now();
  if (!live && !counts.length && !storedReactions.get(row.id,event.remoteId)) return;
  if (recordReaction.run(row.id,event.remoteId,actor,live,JSON.stringify(counts)).changes) signal(row.id);
}
function displayProviderReactions(chat,remote) {
  if (!remote) return [];
  const sum=new Map();
  for(const {counts} of storedReactions.all(chat,remote)){
    for(const {emoji,count,peerReacted} of JSON.parse(counts)){
      const previous=sum.get(emoji);
      sum.set(emoji,{emoji,count:(previous?.count||0)+count,
        ...(peerReacted || previous?.peerReacted?{peerReacted:true}:{})});
    }
  }
  return [...sum.values()];
}
const reactionPoll=new Map();
function refreshProviderReactions(row) {
  if (!row || !["MAX","Telegram"].includes(row.channel)) return;
  const {accountId,remotePeer}=JSON.parse(row.meta);
  if (!accountId || !remotePeer || (reactionPoll.get(row.id)||0)>Date.now()) return;
  if (reactionPoll.size>=1000) reactionPoll.delete(reactionPoll.keys().next().value);
  reactionPoll.set(row.id,Date.now()+60000);
  const ids=many(`SELECT remote FROM messages WHERE chat=? AND remote IS NOT NULL
    ORDER BY json_extract(body,'$.at') DESC LIMIT ?`,row.id,row.channel==="Telegram"?200:100).map(item=>item.remote)
    .filter(id=>row.channel==="Telegram" ? /^[1-9]\d{0,9}$/.test(id) : /^-?\d{1,20}$/.test(id));
  if (ids.length) void accounts.refreshReactions(accountId,remotePeer,ids).catch(()=>{});
}
function providerDeleted(account,peer,remote) {
  return account && one("SELECT 1 FROM provider_deletions WHERE account=? AND peer IN (?, '') AND remote=?",account,peer,remote);
}
function removeProviderMessage(event) {
  transaction(() => {
    run("INSERT OR IGNORE INTO provider_deletions VALUES(?,?,?)",event.accountId,event.peer,event.remoteId);
    const matches=many(`SELECT m.id,m.chat FROM messages m JOIN chats c ON c.id=m.chat
      WHERE m.remote=? AND c.owner=? AND c.channel=? AND json_extract(c.meta,'$.accountId')=?
        AND (?='' OR c.peer=?)`,event.remoteId,event.owner,event.channel,event.accountId,event.peer,event.peer);
    for(const {id,chat} of matches) {
      run("DELETE FROM message_views WHERE message=?",id);
      run("DELETE FROM messages WHERE id=?",id);
      signal(chat);
    }
  });
}
function ingest(v) {
  if(v.providerDelete) return removeProviderMessage(v);
  if (v.providerReaction) return updateProviderReaction(v);
  if(v.typing || v.presence) {
    const row=one("SELECT id FROM chats WHERE owner=? AND channel=? AND peer=? AND json_extract(meta,'$.accountId')=?",v.owner,v.channel,v.peer,v.accountId);
    if(!row)return;
    if(v.typing) {
      if(v.active)typingUntil.set(row.id,Date.now()+6000);
      else if(!typingUntil.delete(row.id))return;
      signal(row.id);
      return;
    }
    const before=presenceByChat.get(row.id);
    const timed=["online","offline"].includes(v.kind);
    const now=Math.floor(Date.now()/1000);
    const valid=timed ? Number.isSafeInteger(v.at) && v.at>0 &&
      v.at<=now+(v.kind==="online"?3600:30) : ["recently","week","month"].includes(v.kind);
    if(valid) {
      const at=timed?v.at:null;
      if(before?.kind===v.kind && before.at===at)return;
      presenceByChat.set(row.id,{kind:v.kind,at});
    } else if(!presenceByChat.delete(row.id))return;
    signal(row.id);
    return;
  }
  if (v.receipt && v.accountId) return readReceipts.receive(v);
  if (v.profile) {
    const row = getChat(v.channel,v.peer,v.name || v.remotePeer,v.owner,{accountId:v.accountId,remotePeer:v.remotePeer});
    const meta = JSON.parse(row.meta);
    if (v.name) meta.name = v.name;
    if (v.userId) meta.userId = v.userId;
    if (normalPhone(v.phone)) meta.phone = normalPhone(v.phone);
    if (v.photo) {
      const digest = createHash("sha256").update(v.photo).digest("hex");
      run("INSERT OR REPLACE INTO avatars VALUES(?,?,?)",row.id,digest,v.photo);
      meta.avatarVersion = digest;
    }
    if(row.channel==="Telegram" && v.username!==undefined)meta.username=telegramName(v.username);
    if (JSON.stringify(meta)!==row.meta) {
      saveMeta(row.id,meta);automaticLinks.reconcile({...row,meta:JSON.stringify(meta)});signal(row.id);
    }
    return;
  }
  if (v.status) {
    if (!delivery[v.status]) return;
    const receiptKey = v.accountId
      ? v.accountId + ":" + v.remoteId
      : v.remoteId;
    const was = one(
      "SELECT status FROM wa_receipts WHERE remote=?",
      receiptKey,
    );
    if (!was || delivery[was.status] < delivery[v.status])
      run(
        "INSERT OR REPLACE INTO wa_receipts VALUES(?,?)",
        receiptKey,
        v.status,
      );
    const row = one(
      "SELECT m.* FROM messages m JOIN chats c ON c.id=m.chat WHERE c.channel='WhatsApp' AND c.peer=? AND m.remote=?",
      v.peer,
      v.remoteId,
    );
    if (row) { setStatus(JSON.parse(row.body), v.status); signal(row.chat); }
    return;
  }
  if(providerDeleted(v.accountId,v.peer,v.remoteId))return;
  const mid = createHash("sha256")
    .update(JSON.stringify([v.channel, v.peer, v.remoteId]))
    .digest("hex");

  const row = getChat(
      v.channel,
      v.peer,
      v.name,
      v.owner,
      v.accountId ? { accountId: v.accountId, remotePeer: v.remotePeer } : {},
    ),
    meta = JSON.parse(row.meta);
  if(!v.history && !v.outgoing)typingUntil.delete(row.id);
  const saved = one("SELECT * FROM messages WHERE id=? OR (chat=? AND remote=?) LIMIT 1",mid,row.id,v.remoteId);
  const target = v.reply?.remote && one("SELECT body FROM messages WHERE chat=? AND remote=?", row.id, v.reply.remote);
  const originalMessage = target && JSON.parse(target.body);
  const incomingQuote = v.reply && {
    quote: trim(v.reply.text || originalMessage?.text || originalMessage?.file?.name, 220) || "Сообщение",
    quoteAuthor: trim(originalMessage?.author || v.reply.author, 120),
  };
  const content=messageContent.content(v.content);
  const forwarded=trim(v.forwarded,120);
  const incoming=v.channel==="WhatsApp" ? messageContent.whatsappIncoming(v.text||"") : {
    text:v.text||"",formats:messageContent.formats(v.text||"",v.formats,null,true),
  };
  const attachments = (v.mediaItems||[]).filter(f=>Number.isSafeInteger(f.slot) && f.slot>=0 && f.slot<100).map(f=>{
    const fid=createHash("sha256").update(mid+":"+f.slot).digest("hex"), name=trim(f.name,180)||"Вложение";
    const kind=["photo","video","audio","sticker"].includes(f.kind)?f.kind:"file";
    const contentType=({photo:"image/jpeg",video:"video/mp4",audio:"audio/ogg",sticker:"image/webp"})[kind] || mime[extname(name).toLowerCase()] || "application/octet-stream";
    run("INSERT OR IGNORE INTO files VALUES(?,?,?,?,?,?,?,?)",fid,row.owner,row.id,name,contentType,Number(f.size)||0,JSON.stringify({provider:"MAX",message:v.remoteId,slot:f.slot}),null);
    return {id:fid,name,kind,mime:contentType,size:Number(f.size)||0};
  });
  if(v.directFile && !attachments.length && (!saved || !JSON.parse(saved.body).file)){
    const f=v.directFile;
    const safeMime=/^(?:image\/(?:jpeg|png|webp|gif|avif)|video\/(?:mp4|webm)|audio\/(?:ogg|mpeg|mp4|aac|opus|wav|webm))$/;
    const contentType=safeMime.test(f.mime)?f.mime:mime[extname(f.name).toLowerCase()]||"application/octet-stream";
    const fid=createHash("sha256").update(mid+":direct").digest("hex");
    run("INSERT OR IGNORE INTO files VALUES(?,?,?,?,?,?,?,?)",fid,row.owner,row.id,f.name,contentType,f.bytes.length,null,f.bytes);
    attachments.push({id:fid,name:f.name,kind:f.kind,mime:contentType,size:f.bytes.length});
  }
  if(saved) {
    const original=JSON.parse(saved.body);
    let changed = false;
    if (forwarded && !original.forwarded) {
      original.forwarded=forwarded;
      if (!original.text && incoming.text) {original.text=incoming.text;original.formats=incoming.formats;}
      changed=true;
    }
    if (incomingQuote && !original.quote) {
      Object.assign(original, incomingQuote);
      changed = true;
    }
    if (content.length && JSON.stringify(original.content)!==JSON.stringify(content)) {
      original.content=content;changed=true;
    }
    if (incoming.formats.length && !original.formats?.length && (original.text===v.text || original.text===incoming.text)) {
      original.formats=incoming.formats;
      original.text=incoming.text;
      changed=true;
    }
    if ((attachments.length || content.length) && /^\[(?:Вложение(?: MAX)?|Событие MAX)\]$/.test(original.text)) {
      original.text=incoming.text;
      changed=true;
    }
    if(attachments.length && (JSON.stringify(original.files)!==JSON.stringify(attachments) || original.text==="[Вложение MAX]")) {
      original.files=attachments;original.file=attachments[0];
      if (original.content) original.content=original.content.filter(item=>item.kind!=="unavailable" ||
        (item.code!=="wa-file" && item.detail!=="Мессенджер не передал файл"));
      if(["[Вложение MAX]","[Вложение]"].includes(original.text))original.text=v.text==="[Вложение]"?"":v.text||"";
      changed = true;
    }
    if (changed) { update(original); signal(row.id); }
    return;
  }
  if (!v.outgoing && !v.history) meta.unanswered = (meta.unanswered || 0) + 1;
  meta.archived = false;
  const oldName=meta.username;
  if (v.username) meta.username = v.username;
  saveMeta(row.id, meta);
  if(oldName!==meta.username || row.channel==="WhatsApp" && !meta.phone)automaticLinks.reconcile({...row,meta:JSON.stringify(meta)});
  const m = {
    id: mid,
    side: v.outgoing ? "out" : "in",
    ...(v.history ? {historical:true} : {}),
    ...incomingQuote,
    ...(forwarded?{forwarded}:{}),
    text: attachments.length && v.text==="[Вложение]" ? "" : incoming.text,
    ...(incoming.formats.length?{formats:incoming.formats}:{}),
    ...(content.length?{content}:{}),
    at: v.at,
    ...(v.outgoing ? { status: readReceipts.forMessage(v.channel,v.peer,v.remoteId,v.at) || "sent" } : {}),
    ...(attachments.length?{files:attachments,file:attachments[0]}:{}),
  };

  if (v.media) {
    const f = v.media,
      fid = id();
    run(
      "INSERT INTO files VALUES(?,?,?,?,?,?,?,?)",
      fid,
      "",
      row.id,
      f.name,
      f.mime,
      f.size,
      f.remote,
      null,
    );
  }
  if (v.media) {
    const f = one(
      "SELECT id,name,size FROM files WHERE chat=? AND remote=? ORDER BY rowid DESC LIMIT 1",
      row.id,
      v.media.remote,
    );
    m.file = f;
  }
  put(row.id, m, v.remoteId);
  if (!v.accountId) job(mid, scopePath, importMessage(metadata(row), m));
  return true;
}
const smsService = createSmsService(db, {
  sharedOwner: corporateOwner,
  hasCrmPhone,
  getChat,
  put,
  update,
  ingest,
  report(m, chat) {
    signal(chat);
    if (
      !m.amoId ||
      !["delivered", "failed", "expired", "cancelled"].includes(m.status)
    )
      return;
    const delivered = m.status === "delivered";
    job(
      m.id + "-" + m.status,
      scopePath + "/" + encodeURIComponent(m.amoId) + "/delivery_status",
      {
        status_code: delivered ? 1 : -1,
        ...(delivered
          ? {}
          : { error_code: 903, error: smsCore.labels[m.status] }),
      },
    );
  },
  importSent(saved) {
    const row = one("SELECT * FROM chats WHERE id=?", saved.chat),
      m = JSON.parse(saved.body);
    clearAnswered(row,m);
    if (!m.amoId) job(m.id, scopePath, importMessage(metadata(row), m));
  },
});
const unreadPosition = db.prepare("SELECT position FROM chat_reads WHERE login=? AND chat=?");
const readThrough = db.prepare(`INSERT INTO chat_reads VALUES(?,?,?) ON CONFLICT(login,chat)
  DO UPDATE SET position=excluded.position WHERE excluded.position>chat_reads.position`);
const inboundAfter = db.prepare(`SELECT count(*) AS count FROM messages
  WHERE chat=? AND rowid>? AND json_extract(body,'$.side')='in' AND COALESCE(json_extract(body,'$.historical'),0)=0`);
const newestInbound = db.prepare(`SELECT id,rowid FROM messages
  WHERE chat=? AND json_extract(body,'$.side')='in' AND COALESCE(json_extract(body,'$.historical'),0)=0
  ORDER BY rowid DESC LIMIT 1`);

function acknowledgeRead(login,chat,position) {
  if (!position || !readThrough.run(login,chat,position).changes) return;
  revisions.set(login,++sequence);
  for (const notify of listeners) notify();
}

function clearAnswered(row, message) {
  const {rowid:sentPosition}=one("SELECT rowid FROM messages WHERE id=?",message.id);
  const unread=inboundAfter.get(row.id,sentPosition).count;
  const meta=JSON.parse(row.meta);
  meta.unanswered=Math.min(meta.unanswered||0,unread);
  delete meta.unansweredManual;
  saveMeta(row.id,meta);
  const inbound=one(`SELECT rowid FROM messages WHERE chat=? AND rowid<? AND json_extract(body,'$.side')='in'
    ORDER BY rowid DESC LIMIT 1`,row.id,sentPosition);
  if (message.authorId && inbound) {
    const login=one("SELECT login FROM amo_staff WHERE uid=?",message.authorId)?.login;
    if (login) acknowledgeRead(login,row.id,inbound.rowid);
  }
}
async function sendMessage(u, row, input, amoId = "") {
  requireWrite(u);
  const mid = trim(input.id, 120);
  if (!/^[\w-]{8,120}$/.test(mid)) bad(400, "Некорректный ID сообщения");
  const batchRow = input.broadcast || mid.startsWith("batch-")
    ? broadcasts.check(broadcastOwner(u), row, { ...input, id: mid }) : null;
  const existing = one("SELECT * FROM messages WHERE id=?", mid);
  if (existing) {
    if (existing.chat !== row.id) bad(409, "ID занят");
    const m = JSON.parse(existing.body);
    if (m.status === "failed" || m.status === "unknown")
      bad(
        409,
        m.status === "unknown"
          ? "Доставка не подтверждена. Проверьте переписку перед повтором."
          : "Провайдер отклонил сообщение. Исправьте его перед повтором.",
      );
    return m;
  }
  const isNote = input.side === "note",
    text = trim(input.text, 4000),
    file = input.file
      ? one(
          "SELECT * FROM files WHERE id=? AND owner=? AND (chat IS NULL OR chat=?)",
          String(input.file.id),
          u.login,
          row.id,
        )
      : null;
  const formats=messageContent.formats(text,input.formats,isNote?"Telegram":row.channel);
  if (input.file && !file) bad(400, "Файл недоступен");
  const card = input.card ? {...makeCard(input.card),owner:u.login} : null;
  if (card && (file || row.channel==="SMS" && !isNote)) bad(400,"Этот канал не поддерживает карточки");
  if (!text && !file && !card) bad(400, "Введите текст");
  if (!isNote && file && text.length > 1000)
    bad(400, "Подпись к файлу ограничена 1000 символами");
  const kind = input.file?.kind;
  if (kind && (!file || !((kind==="audio" && file.mime==="audio/ogg") ||
      (kind==="photo" && ["image/jpeg","image/png","image/webp"].includes(file.mime)) ||
      (kind==="music" && file.mime.startsWith("audio/")) || (kind==="video" && file.mime.startsWith("video/")) ||
      (["gif","sticker"].includes(kind) && file.mime==="image/gif")))) bad(400,"Неверный формат медиа");
  const accountId=JSON.parse(row.meta).accountId;
  const nativeReply = !isNote && ["MAX","Telegram","WhatsApp"].includes(row.channel);
  let quote = trim(input.quote, 220), quoteAuthor = "", replyRemote = "";
  let providerReply;
  if (nativeReply && (input.replyTo || quote)) {
    if (!input.replyTo) bad(409, "Обновите BeChat и заново выберите сообщение для ответа");
    const previous = one("SELECT remote,body FROM messages WHERE id=? AND chat=?", String(input.replyTo), row.id);
    const source = previous && JSON.parse(previous.body);
    const validId=row.channel==="WhatsApp" ? /^[\w.=-]{6,220}$/ : /^-?\d{1,20}$/;
    if (!source || source.side === "note" || !validId.test(previous.remote || ""))
      bad(409, "Исходное сообщение недоступно для ответа.");

    replyRemote = previous.remote;
    quote = trim(source.text || source.file?.name, 220) || "Вложение";
    providerReply = row.channel==="WhatsApp" && accountId ? {id:replyRemote,text:quote,outgoing:source.side==="out"} : replyRemote;
    quoteAuthor = trim(source.author || (source.side === "out" ? "Вы" : JSON.parse(row.meta).name), 120);
  }
  const m = {
    id: mid,
    text:card ? [text,card.title].filter(Boolean).join("\n") : text,
    ...(card ? {card} : {}),
    quote,
    ...(quoteAuthor ? { quoteAuthor } : {}),
    side: isNote ? "note" : "out",
    author: u.name,
    authorId: String(u.uid),
    ...(formats.length ? {formats} : {}),
    at: stamp(),
    status: isNote ? "saved" : "sending",
    ...(amoId ? { amoId } : {}),
    ...(file
      ? { file: { id: file.id, name: file.name, size: file.size, ...(kind ? {kind,mime:file.mime,duration:Math.max(0,Math.min(600000,Number(input.file.duration)||0))} : {}) } }
      : {}),
  };
  if (row.channel === "SMS" && !isNote) {
    if (String(input.text ?? "").length > 4000)
      bad(400, "Текст SMS слишком длинный");
    return transaction(() => {
      if (batchRow) broadcasts.claim(mid);
      return smsService.queue(row, m, { ...input, batch: null });
    });
  }
  if (input.template) {
    if (
      row.channel !== "WhatsApp" ||
      !waTemplates.some((t) => t.name === input.template)
    )
      bad(400, "Шаблон недоступен");
    m.template = input.template;
  }
  transaction(() => {
    if (batchRow) broadcasts.claim(mid);
    put(row.id, m);
    if (file) run("UPDATE files SET chat=? WHERE id=?", row.id, file.id);
  });
  if (isNote) return m;
  try {
    const prefix=m.quote && !replyRemote ? "❝ "+m.quote+"\n\n" : "";
    const quoted=prefix ? {...m,text:prefix+m.text,
      formats:formats.map(range=>({...range,start:range.start+prefix.length,end:range.end+prefix.length}))} : m;
    const outbound=card ? {...quoted,text:cardAnnouncement(card,quoted.text,authSettings.origin,row.channel),formats:[],nativeCard:true} : quoted;
    const providerId = JSON.parse(row.meta).accountId
      ? await accounts.send(row, outbound, file, providerReply)
      : await sendProvider(row, outbound, file, undefined, replyRemote);
    if (!(typeof providerId === "string" && providerId.trim()) && !Number.isSafeInteger(providerId))
      throw Error("Провайдер не вернул ID сообщения");
    const remote = String(providerId);
    transaction(() => {
      m.status = "sent";
      if (providerDeleted(accountId,row.peer,remote)) {
        run("DELETE FROM message_views WHERE message=?",m.id);
        run("DELETE FROM messages WHERE id=?",m.id);
        m.status="removed";
        signal(row.id);
        return;
      }
      update(m, remote);
      const now = one("SELECT * FROM chats WHERE id=?", row.id);
      const meta = JSON.parse(now.meta);
      clearAnswered(now,m);
      if (!amoId && !meta.accountId)
        job(m.id, scopePath, importMessage(metadata(now), m));
      if (meta.accountId && remote) {
        const echoId = createHash("sha256")
          .update(JSON.stringify([row.channel, row.peer, String(remote)]))
          .digest("hex");
        if (echoId !== m.id) {
          run(
            "DELETE FROM message_views WHERE message=? AND EXISTS(SELECT 1 FROM messages WHERE id=? AND chat=? AND remote=?)",
            echoId,
            echoId,
            row.id,
            String(remote),
          );
          run(
            "DELETE FROM messages WHERE id=? AND chat=? AND remote=?",
            echoId,
            row.id,
            String(remote),
          );
        }
      }
      const observed = readReceipts.forMessage(row.channel,row.peer,remote,m.at);
      if (observed) setStatus(m,observed);
      signal(row.id);
      if (row.channel === "WhatsApp") {
        const account = JSON.parse(row.meta).accountId;
        const s = one(
          "SELECT status FROM wa_receipts WHERE remote=?",
          account ? account + ":" + remote : remote,
        );
        if (s) setStatus(m, s.status);
      }
    });
    return m;
  } catch (e) {
    m.status = e.definite ? "failed" : "unknown";
    update(m);
    if (amoId && e.definite)
      job(
        m.id + "failed",
        scopePath + "/" + encodeURIComponent(amoId) + "/delivery_status",
        {
          status_code: -1,
          error_code: 903,
          error: "Провайдер отклонил отправку",
        },
      );
    bad(
      502,
      e.definite
        ? "Провайдер отклонил сообщение"
        : "Подтверждение доставки не получено",
    );
  }
}
async function readBody(req, limit = 1024 * 1024) {
  const chunks = [];
  let n = 0;
  for await (const b of req) {
    n += b.length;
    if (n > limit) bad(413, "Превышен размер запроса");
    chunks.push(b);
  }
  return Buffer.concat(chunks);
}
function parse(raw) {
  try {
    return JSON.parse(raw.toString() || "{}");
  } catch {
    bad(400, "Некорректный JSON");
  }
}
async function cloudflareCompletion({accountId, apiToken}, messages, maxTokens) {
  const url = "https://api.cloudflare.com/client/v4/accounts/" + accountId + "/ai/v1/chat/completions";
  const response = await fetch(url, {
    method: "POST",
    headers: {Authorization: "Bearer " + apiToken, "Content-Type": "application/json"},
    body: JSON.stringify({model: draftModel, messages, max_tokens: maxTokens}),
    signal: AbortSignal.timeout(30000),
    redirect: "error",
  }).catch(() => null);
  if (!response) bad(502, "Не удалось связаться с Cloudflare");
  if (response.status === 401 || response.status === 403) bad(422, "Проверьте Account ID и права токена Workers AI");
  if (response.status === 429) bad(429, "Достигнут лимит Cloudflare. Попробуйте позже");
  if (!response.ok) bad(502, "Cloudflare временно не может подготовить ответ");
  const result = await response.json().catch(() => null);
  if (!result?.choices?.length) bad(502, "Cloudflare вернул пустой ответ");
  return result;
}
function json(res, data, status = 200) {
  res.writeHead(status, {
    "Content-Type": "application/json; charset=utf-8",
    "Cache-Control": "no-store",
  });
  res.end(JSON.stringify(data));
}
function visibleChat(cid, u, card) {
  const row = one("SELECT * FROM chats WHERE id=?", cid);
  if (!canSee(u, row, card)) bad(404, "Диалог недоступен");
  return row;
}
const mime = {
  ".apk": "application/vnd.android.package-archive",
  ".wasm": "application/wasm",
  ".ttf": "font/ttf",
  ".pdf": "application/pdf",
  ".jpg": "image/jpeg",
  ".webp": "image/webp",
  ".png": "image/png",
  ".jpeg": "image/jpeg",
  ".woff2": "font/woff2",
  ".mov": "video/quicktime",
  ".webm": "video/webm",
  ".m4a": "audio/mp4",
  ".wav": "audio/wav",
  ".txt": "text/plain",
  ".json": "application/json; charset=utf-8",
  ".ogg": "audio/ogg",
  ".gif": "image/gif",
  ".mp3": "audio/mpeg",
  ".mp4": "video/mp4",
  ".docx":
    "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  ".xlsx": "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
  ".svg": "image/svg+xml",
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8",
};
async function attachmentSource(f,row,res,range="") {
      if(row?.channel==="MAX" && f.remote?.startsWith("{") && JSON.parse(f.remote).provider==="MAX") {
        const value = await accounts.media(row,JSON.parse(f.remote));
        let target;
        try { target=new URL(value); } catch { bad(410,"Мессенджер больше не предоставляет файл"); }
        const cdns=["max.ru","oneme.ru","okcdn.ru","mycdn.me","vkuser.net","userapi.com","ok.ru","vkvideo.ru"];
        const safe = u=>u.protocol==="https:" && !u.username && !u.password && (!u.port || u.port==="443") && cdns.some(d=>u.hostname===d || u.hostname.endsWith("."+d));
        const abort = new AbortController();
        res.once("close",()=>abort.abort());
        let upstream;
        for(let n=0;n<4;n++) {
          if(!safe(target)) bad(422,"Адрес вложения не принадлежит хранилищу MAX");
          try {
            upstream=await maxDownload(target,AbortSignal.any([abort.signal,AbortSignal.timeout(240000)]),range?{Range:range}:undefined);
          } catch(error) {
            console.warn("MAX content host:",target.hostname,error.cause?.code||error.name);throw error;
          }
          if (![301,302,303,307,308].includes(upstream.status)) break;
          const dest=upstream.headers.get("location"); await upstream.body?.cancel();
          if(!dest) break;
          target=new URL(dest,target);
        }
        if(!upstream?.ok) {
          await upstream?.body?.cancel();
          if(upstream?.status===429 || upstream?.status>=500)bad(503,"Хранилище MAX временно недоступно. Повторите открытие файла.");
          bad(410,"MAX не предоставил вложение");
        }
        const source=Readable.fromWeb(upstream.body);
      const size=Number(upstream.headers.get("content-length"));
      if(size>0 && !upstream.headers.get("content-encoding"))source.mediaLength=size;
      if(upstream.status===206)source.mediaRange=upstream.headers.get("content-range");
      if(upstream.headers.get("accept-ranges")==="bytes")source.mediaRanges=true;
      return source;
      }
      const bytes = f.bytes
        ? Buffer.from(f.bytes)
        : await fetchMedia(
            row.channel,
            f.remote,
            JSON.parse(row.meta).accountId
              ? legacyMedia(db, JSON.parse(row.meta).accountId)
              : undefined,
          );
      return bytes;
}
async function route(req, res) {
  const url = new URL(req.url, "http://localhost"),
    path = url.pathname,
    method = req.method;
  res.setHeader("X-Content-Type-Options", "nosniff");
  res.setHeader("Referrer-Policy", "no-referrer");
  res.setHeader(
    "Content-Security-Policy",
    `default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' blob: data: https://upload.wikimedia.org https://fonts.gstatic.com; media-src 'self' blob:; connect-src 'self'; frame-ancestors 'self' ${crmOrigin || ""}; object-src 'none'; base-uri 'none'; form-action 'self'`,
  );
  if (path.startsWith("/share/")) return cards.serve(req,res,url);
  if (path === "/docx-frame.html")
    res.setHeader(
      "Content-Security-Policy",
      `default-src 'none'; script-src 'self'; style-src 'unsafe-inline'; img-src blob: data:; font-src blob: data:; frame-ancestors 'self' ${crmOrigin || ""}; form-action 'none'; base-uri 'none'`,
    );
  if (path === "/assets/pdf-worker.js")
    res.setHeader(
      "Content-Security-Policy",
      "default-src 'self'; script-src 'self' 'wasm-unsafe-eval'; connect-src 'self'",
    );
  if (path === "/personal/vk/callback" && method === "GET") {
    await accounts.vkCallback(url.searchParams);
    res.writeHead(200, {
      "Content-Type": "text/plain; charset=utf-8",
      "Cache-Control": "no-store",
    });
    return res.end(
      "Подтверждение VK ID получено. Вернитесь в окно BeChat, чтобы проверить подключение.",
    );
  }
  if (path.startsWith("/hooks/sms/") && method === "POST") {
    const [, , , rid, proof] = path.split("/");
    const ack = smsService.hook(
      rid,
      decodeURIComponent(proof || ""),
      await readBody(req),
      req.headers,
    );
    res.writeHead(200, { "Content-Type": "text/plain" });
    return res.end(ack);
  }
  if (path === "/hooks/whatsapp" && method === "GET") {
    if (
      !configured.WhatsApp ||
      url.searchParams.get("hub.mode") !== "subscribe" ||
      !equal(env.WA_VERIFY_TOKEN, url.searchParams.get("hub.verify_token"))
    )
      bad(403, "Проверка отклонена");
    res.end(url.searchParams.get("hub.challenge") || "");
    return;
  }
  if (path.startsWith("/hooks/") && method === "POST") {
    const raw = await readBody(req);
    let entries = [];
    if (
      path === "/hooks/telegram" &&
      configured.Telegram &&
      equal(
        env.TG_WEBHOOK_SECRET,
        req.headers["x-telegram-bot-api-secret-token"],
      )
    )
      entries = parseTelegram(parse(raw));
    else if (
      path === "/hooks/whatsapp" &&
      configured.WhatsApp &&
      equal(
        "sha256=" + signature("sha256", env.WA_APP_SECRET, raw),
        req.headers["x-hub-signature-256"],
      )
    )
      entries = parseWhatsApp(parse(raw));
    else if (
      path === "/hooks/amo/" + encodeURIComponent(env.AMO_SCOPE_ID || "") &&
      chatsReady &&
      equal(
        signature("sha1", env.AMO_CHANNEL_SECRET, raw),
        req.headers["x-signature"],
      )
    ) {
      const data = parse(raw);
      if (!env.AMO_ACCOUNT_ID || data.account_id !== env.AMO_ACCOUNT_ID)
        bad(403, "Другой аккаунт");
      const ev = data.message;
      if (!ev) return json(res, { ok: true });
      const row = one(
        "SELECT * FROM chats WHERE id=?",
        ev.conversation?.client_id || "",
      );
      if (!row) bad(422, "Диалог не связан");
      if (!ev.message?.text || ev.message.type !== "text")
        bad(422, "Поддерживается текстовое сообщение");
      if (JSON.parse(row.meta).accountId)
        bad(403, "Ответьте из виджета под своей учётной записью amoCRM");
      await sendMessage(
        { name: ev.sender?.name || "amoCRM", login: "amo", role: "admin" },
        row,
        { id: "amo-" + ev.message.id, text: ev.message.text },
        ev.message.id,
      );
      return json(res, { ok: true });
    } else bad(403, "Проверка вебхука не пройдена");
    transaction(() => entries.forEach(ingest));
    return json(res, { ok: true });
  }
  if (path.startsWith("/auth/")) return auth.route(req, res, url);
  if (path === "/sms-device/pair" || path === "/sms-device/sync") {
    if (method !== "POST") bad(405,"Требуется POST");
    const device = path.endsWith("/sync") && smsService.devices.authenticate(req.headers.authorization);
    const input = parse(await readBody(req, 256000));
    if (!input || typeof input !== "object" || Array.isArray(input)) bad(400,"Проверьте данные телефона");
    if (path.endsWith("/pair")) return json(res,smsService.devices.pair(input));
    return json(res,await smsService.devices.sync(device,input));
  }
  if (path === "/livez" && method === "GET")
    return json(res, { service: "BeChat", status: "live" });
  if (path === "/healthz" && method === "GET") {
    if (storageCheck(db, dbPath).status !== "ok") bad(503, "Хранилище недоступно");
    return json(res, { service: "BeChat", version: release.version, status: "ok" });
  }
  if (path==="/internal/analytics" && method==="GET") {
    if(!equal(env.BECHAT_ANALYTICS_TOKEN, req.headers.authorization?.replace(/^Bearer /,"")))bad(404,"Страница недоступна");
    const since=Number(url.searchParams.get("since"));
    if(!Number.isSafeInteger(since)||since<0||since>Date.now())bad(400,"Неверный период");
    const day=new Date(since+10800000).toISOString().slice(0,10);
    return json(res,{
      registered:one("SELECT count(*) AS n FROM amo_staff").n,
      visits:many("SELECT day,count(*) AS count FROM analytics_visits WHERE day>=? GROUP BY day ORDER BY day",day),
      feedback:many("SELECT kind,count(*) AS count FROM feedback WHERE at>=? GROUP BY kind",since),
      connections:many("SELECT a.channel,a.status,s.name FROM direct_accounts a JOIN amo_staff s ON s.login=a.owner WHERE a.status IN ('online','offline') ORDER BY s.name,a.channel"),
    });
  }
  if (path === "/internal/cloudflare-ai") {
    const secret = env.BECHAT_ANALYTICS_TOKEN;
    const key = secret && createHmac("sha256", secret).update("bechat:cloudflare-ai-settings:v1").digest("hex");
    if (!equal(key, req.headers.authorization?.replace(/^Bearer /, ""))) bad(404, "Страница недоступна");
    res.setHeader("Cache-Control", "no-store");
    if (method === "GET") return json(res,{configured:Boolean(one("SELECT slot FROM cloudflare_ai_credentials"))});
    if (method === "DELETE") {
      run("DELETE FROM cloudflare_ai_credentials");
      return json(res,{configured:false});
    }
    if (method !== "PUT") bad(405,"Метод недоступен");
    const {accountId, apiToken} = parse(await readBody(req,2048)) || {};
    if (typeof accountId !== "string" || !/^[a-f0-9]{32}$/i.test(accountId))
      bad(400, "Проверьте Account ID Cloudflare");
    if (typeof apiToken !== "string" || !/^[A-Za-z0-9._-]{20,500}$/.test(apiToken))
      bad(400, "Проверьте токен Workers AI");
    const credentials = {accountId, apiToken};
    const probe = await cloudflareCompletion(credentials, [{role: "user", content: "Reply OK."}], 8);
    if (!probe.choices[0]?.message?.content?.trim()) bad(422, "Не удалось проверить доступ к модели");
    run("INSERT OR REPLACE INTO cloudflare_ai_credentials VALUES (1,?)",
      seal(Buffer.from(env.BECHAT_ACCOUNT_KEY,"base64"), credentials));
    return json(res,{configured:true});
  }
  if (path === "/internal/corporate-channels") {
    const secret = env.BECHAT_ANALYTICS_TOKEN;
    const key = secret && createHmac("sha256", secret).update("bechat:corporate-channels:v1").digest("hex");
    if (!equal(key, req.headers.authorization?.replace(/^Bearer /, ""))) bad(404, "Страница недоступна");
    const roster = await readStaff();
    const checkedAt = Math.floor(Date.now()/1000);
    const logins = new Map(many(`SELECT u.uid,u.name,u.login,EXISTS(
      SELECT 1 FROM auth_sessions s WHERE s.uid=u.uid AND s.until>?) AS active FROM amo_staff u`, checkedAt)
      .map(row => [row.uid,row]));
    const staff = (roster || Array.from(logins.values())).filter(person=>person.eligible !== false).map(person => ({
      uid: person.uid, name: person.name || logins.get(person.uid)?.name || "",
      status: logins.get(person.uid)?.active ? "active" : logins.has(person.uid) ? "expired" : "new",
    })).sort((a,b)=>a.name.localeCompare(b.name,"ru"));
    const sharedAccounts = () => accounts.list(corporateOwner).filter(a => ["WhatsApp","MAX","Telegram"].includes(a.channel));
    const accessChannels = () => [
      ...sharedAccounts().filter(a=>a.id && (a.ready || a.status === "offline")).map(a=>({
        id:a.id, channel:a.channel, label:a.label, messenger:true, connected:true,
      })),
      ...smsService.devices.routes().map(p=>({
        id:p.id, channel:"SMS", label:p.name === p.sender ? p.sender : p.name + " · " + p.sender, connected:Boolean(p.device),
      })),
      ...(smsService.active() ? [{ id:smsService.active().id, channel:"SMS", label:smsService.active().sender, autoSend:true, connected:true }] : []),
    ];
    const snapshot = (sms = smsService.overview(true)) => ({
      staff, crm:crmOrigin, rosterChecked: Boolean(roster),
      sms,
      personalAccess: { members:grants.members(personalGrant), leadership:[...leadership] },
      accessChannels: accessChannels().map(ch=>({
        id:ch.id, channel:ch.channel, label:ch.label, connected:ch.connected, autoSend:Boolean(ch.autoSend),
        members:grants.members(ch.id,ch.messenger), observers:grants.observers(ch.id),
      })),
      accounts: sharedAccounts().map(a => ({ ...a, members: a.id ? accounts.corporateMembers(a.id) : [] })),
    });
    if (method === "GET") return json(res, snapshot());
    if (method !== "POST") bad(405, "Требуется POST");
    const input = parse(await readBody(req, 48000));
    if (input.op === "sms") {
      if (!["validate","register","settings","pair-phone","disconnect-phone"].includes(input.settings?.op)) bad(400, "Выберите настройку SMS");
      const result = smsService.manage({ role: "founder" }, input.settings);
      return json(res, input.settings.op === "validate" ? result : snapshot(result));
    }
    if (["access","employee-access","personal-access"].includes(input.op)) {
      const personal = input.op === "personal-access";
      const target = personal ? { id:personalGrant, connected:true } : accessChannels().find(ch=>ch.id === input.accountId);
      if (!target) bad(404,"Выберите общий канал.");
      const changes = input.op === "employee-access" ? [{ uid:String(input.uid ?? ""), mode:"send", enabled:input.enabled }] : input.changes;
      if (personal && (!Array.isArray(changes) || changes.some(change => change?.mode !== "send" ||
          leadership.has(change.uid) || authSettings.roles.get(change.uid) === "observer")))
        bad(400,"Укажите сотрудника, которому можно выдать доступ к личным аккаунтам.");
      const affected = grants.apply(target,changes,roster);
      for (const uid of affected) if (logins.has(uid)) revisions.set(logins.get(uid).login, ++sequence);
      if (affected.length) for (const notify of listeners) notify();
      return json(res,snapshot());
    }
    if (!["WhatsApp","MAX","Telegram"].includes(input.channel)) bad(400, "Выберите мессенджер");
    const account = sharedAccounts().find(a => a.channel === input.channel);
    if (input.op === "connect") {
      await accounts.connect({ login: corporateOwner }, input);
    } else if (input.op === "answer") {
      await accounts.answer(corporateOwner, input.channel, input.answer);
    } else if (input.op === "disconnect" && account.id) {
      await accounts.remove(corporateOwner, account.id);
    } else bad(400, "Неизвестная операция");
    return json(res, snapshot());
  }
  if (path.startsWith("/api/")) {
    const u = method==="GET" && path.startsWith("/api/files/") && url.searchParams.has("download")
      ? auth.fileUser(path.slice(11),url.searchParams.get("download")) : auth.current(req);
    const context = cardContext(req, url);
    let cardPromise;
    const card = () => cardPromise ||= context ? loadCardFor(u, context.type, context.id, context.phone) : Promise.resolve(null);
    const scopedChat = async (id) => visibleChat(id, u, await card());
    if (path === "/api/broadcasts" && method === "GET") {
      const owner = broadcastOwner(u);
      return json(res, { batch: broadcasts.read(owner, url.searchParams.get("id") || ""), history: broadcasts.history(owner) });
    }
    if (path.startsWith("/api/workbook/") && method==="GET") {
      const file=one("SELECT * FROM files WHERE id=?",decodeURIComponent(path.slice("/api/workbook/".length)));
      if(!file?.chat)bad(404,"Книга недоступна");
      const row=await scopedChat(file.chat);
      if(file.size>16*1024*1024)bad(413,"Книга слишком большая для предпросмотра");
      const result=await workbookPreview(file,()=>attachmentSource(file,row,res));
      res.writeHead(200,{"Content-Type":"application/pdf","Content-Length":result.pdf.length,
        "Cache-Control":"private, no-store","X-Workbook-Sheets":result.sheets});
      return res.end(result.pdf);
    }
    if (path.startsWith("/api/voice-text/") && method==="POST") {
      const f=one("SELECT * FROM files WHERE id=?",path.slice("/api/voice-text/".length));
      if(!f || !f.chat)bad(404,"Файл недоступен");
      const row=await scopedChat(f.chat);
      if(!(f.mime||"").startsWith("audio/") || f.size>8388608)bad(422,"Выберите голосовое сообщение до 8 МБ");
      const result=await voiceText(f.id,async()=>{
        const src=await attachmentSource(f,row,res);
        return Buffer.isBuffer(src)?src:readBody(src,8388608);
      });
      return json(res,result);
    }
    if(path==="/api/feedback" && method==="GET"){
      return json(res,{available:feedbackConfigured,items:many("SELECT id,kind,body,at,delivered,lead,lead_name AS leadName FROM feedback WHERE uid=? ORDER BY at DESC LIMIT 25",u.uid).reverse()});
    }
    if(path==="/api/feedback" && method==="POST"){
      const report=parse(await readBody(req,8192));
      const body=trim(report.body,2200);
      if(!["bug","idea"].includes(report.kind)||!body||!/^[a-f0-9-]{36}$/i.test(report.id||""))bad(400,"Заполните сообщение");
      const deal=report.kind==="bug" && context?.type==="leads" && env.AMO_TOKEN ? await card() : null;
      const lead=deal?.id || null;
      const previous=one("SELECT uid,kind,body,lead FROM feedback WHERE id=?",report.id);
      if (previous) {
        if (previous.uid!==u.uid || previous.kind!==report.kind || previous.body!==body || previous.lead!==lead)
          bad(409,"Номер обращения уже занят");
        return json(res,{ok:true},202);
      }
      if (!feedbackConfigured) bad(503,"Отправка обращений временно недоступна");
      if(one("SELECT count(*) AS n FROM feedback WHERE uid=? AND at>?",u.uid,Date.now()-3600000).n>=10)bad(429,"Слишком много обращений. Попробуйте позже.");
      run("INSERT INTO feedback(id,uid,kind,body,at,lead,lead_name) VALUES(?,?,?,?,?,?,?)",report.id,u.uid,report.kind,body,Date.now(),
        lead,deal?.name ? trim(deal.name,240) : null);
      void deliverFeedback();
      return json(res,{ok:true},202);
    }
    const chatHistory=path.match(/^\/api\/chats\/([^/]+)\/(search|media)$/);
    if (chatHistory && method==="GET") {
      const chat=await scopedChat(decodeURIComponent(chatHistory[1]));
      const from="FROM messages m LEFT JOIN message_views v ON v.message=m.id AND v.login=? WHERE m.chat=? AND COALESCE(v.hidden,0)=0";
      const order=" ORDER BY json_extract(m.body,'$.at') DESC,m.rowid DESC";
      if (chatHistory[2]==="search") {
        const query=trim(url.searchParams.get("q"),200);
        const index=Math.max(0,Number.parseInt(url.searchParams.get("hit"),10)||0);
        if (!query) return json(res,{count:0,id:null,index:0});
        const where=from+" AND instr(chat_fold(COALESCE(v.edited_text,json_extract(m.body,'$.text'))),chat_fold(?))>0";
        const {count}=one("SELECT count(*) AS count "+where,u.login,chat.id,query);
        const offset=Math.min(index,Math.max(0,count-1));
        const match=count && one("SELECT m.id "+where+order+" LIMIT 1 OFFSET ?",u.login,chat.id,query,offset);
        return json(res,{count,id:match?.id||null,index:offset});
      }
      const kind=url.searchParams.get("kind")||"documents";
      if(!["visual","documents","voice"].includes(kind))bad(400,"Неизвестный тип вложений");
      const page=Math.max(0,Math.min(100000,Number.parseInt(url.searchParams.get("page"),10)||0));
      const match = kind==="visual" ? "f.mime LIKE 'image/%' OR f.mime LIKE 'video/%' OR f.name LIKE '%.tgs'" :
        kind==="voice" ? "f.mime LIKE 'audio/%'" : "f.mime NOT LIKE 'image/%' AND f.mime NOT LIKE 'video/%' AND f.mime NOT LIKE 'audio/%' AND f.name NOT LIKE '%.tgs'";
      const rows=many(`SELECT m.id AS message,m.body
        ${from} AND EXISTS (SELECT 1 FROM files f WHERE f.chat=m.chat AND (${match}) AND
        f.id IN (SELECT value FROM json_each(CASE WHEN json_type(m.body,'$.files')='array'
          THEN (SELECT json_group_array(json_extract(value,'$.id')) FROM json_each(m.body,'$.files'))
          ELSE json_array(json_extract(m.body,'$.file.id')) END)))
        ${order} LIMIT 41 OFFSET ?`,
        u.login,chat.id,page*40);
      const more=rows.length>40;
      const scope=new URLSearchParams(context ? {entity:context.type,entityId:context.id,...(context.phone?{phone:context.phone}:{})} : {}).toString();
      const items=rows.slice(0,40).flatMap(({message,body})=>{
        const m=JSON.parse(body);
        return (m.files?.length?m.files:m.file?[m.file]:[]).filter(file=>{
          const mime=file.mime||"";
          const category = /^(image|video)\//.test(mime)||/\.tgs$/i.test(file.name) ? "visual" : mime.startsWith("audio/") ? "voice" : "documents";
          return category===kind;
        }).map(file=>({...file,message,at:m.at,download:auth.fileLink(req,file.id)+(scope?"&"+scope:"")}));
      });
      return json(res,{items,more});
    }
    if (path === "/api/my-polls" && method==="GET") {
      const mine=await loadWorkspace(u.uid,[String(u.uid)]);
      return json(res,{polls:cards.results(u,id=>{
        const row=one("SELECT * FROM chats WHERE id=?",id);
        return row && chatKeys(row).some(key=>mine.get(key)?.some(lead=>canSee(u,row,lead)));
      })});
    }
    if (path === "/api/library" && method === "GET") return json(res,await searchGifs(url.searchParams));
    if (path === "/api/library/file" && method === "GET") {
      const bytes=await getAnimation(url.searchParams);
      res.writeHead(200,{"Content-Type":"image/gif","Cache-Control":"private, max-age=3600"});
      return res.end(bytes);
    }
    if (path === "/api/changes" && method === "GET") return listenChanges(u.login,url.searchParams.get("since"),res);
    if (path === "/api/contact-match") {
      // Older frames poll this route. Never send unmatched identifiers to the browser.
      if (method==="GET") return json(res,{key:null,phone:null});
      bad(403,"Проверка контактов доступна только через сделку.");
    }
    if (path === "/api/contact-photos" && method === "POST") {
      const {contacts,lead} = parse(await readBody(req,65536));
      if (!Array.isArray(contacts) || contacts.length>100) bad(400,"Проверьте контакты сделки");
      const deal=await loadCardFor(u,"leads",String(lead));
      const byContact=new Map();
      for(const [key,id] of deal.contactByKey) {
        if (!id) continue;
        if (!byContact.has(id)) byContact.set(id,{id,phones:[],usernames:[],messengerIds:[],photos:[]});
        const item=byContact.get(id);
        if (key.startsWith("+")) item.phones.push(key);
        else if (key.startsWith("tg:")) item.usernames.push(key.slice(3));
        else item.messengerIds.push(key);
      }
      if (deal.assigned && u.role!=="observer") {
        transaction(()=>automaticLinks.card(u.login,deal.id,[...byContact.values()]));
        matchMaxCard(u.login,deal.id);
        for(const row of many("SELECT c.* FROM chats c JOIN avatars a ON a.chat=c.id WHERE c.owner=?",u.login)){
          if(!canSee(u,row,deal)) continue;
          const ids=new Set(chatKeys(row).map(k=>deal.contactByKey.get(k)).filter(Boolean));
          if(ids.size!==1) continue;
          const photo=one("SELECT jpeg FROM avatars WHERE chat=?",row.id);
          if(photo) byContact.get([...ids][0]).photos.push({channel:row.channel,src:"data:image/jpeg;base64,"+photo.jpeg});
        }
      }
      return json(res,contacts.filter(c=>crmId(c?.id)).map(c=>({id:String(c.id),photos:byContact.get(String(c.id))?.photos||[]})));
    }
    if (path.startsWith("/api/sender-photo/") && method==="GET") {
      const chat=await scopedChat(decodeURIComponent(path.slice("/api/sender-photo/".length)));
      const {accountId}=JSON.parse(chat.meta);
      if(!accountId)bad(404,"Нет аккаунта отправителя");
      const {photo}=await accounts.profile(chat.owner,chat.channel,accountId);
      return json(res,{accountId,photo:photo||""});
    }
    if (path.startsWith("/api/avatar/") && method==="GET") {
      const chat=await scopedChat(path.slice(12));
      const pic=one("SELECT jpeg FROM avatars WHERE chat=?",chat.id);
      if (!pic) bad(404,"Фото недоступно");
      let photo;
      if (url.searchParams.get("size")==="large") {
        if (!pendingContactPhotos.has(chat.id)) {
          const loading=accounts.contactPhoto(chat).catch(()=>null).finally(()=>pendingContactPhotos.delete(chat.id));
          pendingContactPhotos.set(chat.id,loading);
        }
        photo=await pendingContactPhotos.get(chat.id);
      }
      const bytes=photo || Buffer.from(pic.jpeg,"base64");
      res.writeHead(200,{"Content-Type":"image/jpeg","Content-Length":bytes.length,"Cache-Control":"private, no-store",
        "X-BeChat-Avatar":photo?"large":"thumbnail"});
      return res.end(bytes);
    }
    if (path === "/api/deal-dialogs") {
      if (method === "GET") return json(res,[]);
      bad(403,"Привязка возможна только через контакт сделки в amoCRM.");
    }
    if (path === "/api/logout" && method === "POST") {
      auth.logout(req,res);
      return json(res, { ok: true });
    }
    if (path === "/api/accounts") {
      const allowed = personalAllowed(u);
      const visibleAccounts = list => allowed ? list : list.map(account => ({
        channel:account.channel, id:account.id, label:account.label, ready:account.ready,
        status:account.ready ? account.status : "unavailable", description:personalRestriction, personalBlocked:true,
      }));
      if (method === "GET") return json(res, visibleAccounts(accounts.list(u.login)));
      requireWrite(u);
      if (method === "POST") {
        const input = parse(await readBody(req, 16384));
        if (input.op === "disconnect")
          return json(res, visibleAccounts(await accounts.remove(u.login, input.id)));
        if (!allowed) bad(403,personalRestriction);
        if (input.op === "answer")
          return json(
            res,
            await accounts.answer(u.login, input.channel, input.answer),
          );
        if (input.op === "connect") {
          await accounts.connect(u, input);
          return json(res, accounts.list(u.login));
        }
        bad(400, "Неизвестное действие");
      }
    }
    if (path === "/api/account-profile" && method === "GET")
      return json(res, await accounts.profile(u.login, url.searchParams.get("channel")));
    if (path === "/api/sms" && method === "GET")
      return json(res, smsService.overview(u.role === "founder"));
    if (path === "/api/sms" && method === "POST")
      return json(res, smsService.manage(u, parse(await readBody(req))));
    if ((path === "/api/deal-channels" && method === "GET") || (path === "/api/deal-open" && method === "POST")) {
      if (context?.type !== "leads" || !context.phone) bad(400, "Выберите номер в сделке");
      const deal = await card();
      const phone = phoneNumber(context.phone);
      if (!phone || !deal.keys.has(phone)) bad(404,"Этот номер отсутствует в открытой сделке.");
      const options = phoneOptions(u,deal,phone);
      const publicOption = ({id,channel,label,corporate,writable}) => ({id,channel,label,corporate,writable});
      if (method === "GET") {
        let emptyReason = "";
        if (!options.length) {
          if (!env.AMO_TOKEN) emptyReason = "Администратору нужно подключить amoCRM в настройках BeChat.";
          else if (!deal.assigned) emptyReason = "Общие каналы доступны ответственному за сделку. Попросите его написать клиенту или проверьте ответственного в amoCRM.";
          else emptyReason = "Для вашего аккаунта нет доступных каналов. Попросите руководителя включить доступ «Переписка» в настройках BeQuick.";
        }
        return json(res,{
          channels:[...new Set(options.map(option => option.channel))], options:options.map(publicOption),
          contact:{ name:deal.keys.get(phone) || phone, phone }, emptyReason,
        });
      }
      const input = parse(await readBody(req,2048));
      const selected = options.find(option => option.id === input?.accountId);
      if (!selected) bad(403,"Этот аккаунт недоступен для сделки. Выберите другой номер отправителя.");
      const chatId = selected.chatId || await openDealChat(u,deal,{
        channel:selected.channel, accountId:selected.id, peer:selected.recipient.address,
      });
      return json(res,{ id:chatId, sender:publicOption(selected) });
    }
    if (path === "/api/deal-timeline" && method === "GET") {
      const lead=url.searchParams.get("lead"), after=Number(url.searchParams.get("after")||0);
      if (!/^[1-9]\d*$/.test(lead||"") || !Number.isSafeInteger(after) || after<0)
        bad(400,"Неверная страница истории");
      const deal=await loadCardFor(u,"leads",lead);
      const staff=deal.responsibleId ? await readStaff() : null;
      const chats=many("SELECT * FROM chats").filter(r=>canSee(u,r,deal));
      syncTelegramDeal(u,deal,chats);
      updatePeerStates(chats.slice(0,4));
      const byId=new Map(chats.map(r=>[r.id,metadata(r)]));
      const presence=Object.fromEntries(chats.map(row=>[row.id,presenceByChat.get(row.id)||null]));
      if (!chats.length) return json(res,{items:[],next:null,presence});
      const page=many("SELECT m.rowid AS cursor,m.chat,m.body,v.edited_text FROM messages m LEFT JOIN message_views v ON v.message=m.id AND v.login=? WHERE m.rowid>? AND m.chat IN (SELECT value FROM json_each(?)) AND COALESCE(v.hidden,0)=0 AND json_extract(m.body,'$.side') IN ('in','out') ORDER BY m.rowid LIMIT 251",u.login,after,JSON.stringify([...byId.keys()]));
      const more=page.length>250;
      if(more)page.pop();
      const items=page.map(r=>{
        const m=JSON.parse(r.body), c=byId.get(r.chat);
        const files=m.files?.length?m.files:(m.file?[m.file]:[]);
      return {id:m.id,chat:r.chat,channel:c.channel,name:c.name,side:m.side,at:m.at,status:m.status,
          author:m.side==="out"?(m.author||staffName(deal.responsibleId,staff)):c.name,
          text:[r.edited_text??m.text,...(m.content||[]).map(content=>[content.title,content.detail].filter(Boolean).join(" · "))].filter(Boolean).join("\n"),
          files:files.map(f=>f.name)};
      });
      return json(res,{items,next:more?page.at(-1).cursor:null,presence});
    }
    if (path === "/api/state" && method === "GET") {
      const avatarQuery=url.searchParams.get("avatars");
      const avatarIds=avatarQuery===null ? null : [...new Set(avatarQuery.split(","))];
      if (avatarIds && (avatarIds.length>24 || avatarIds.some(id=>!(/^[\w.-]{1,120}$/).test(id))))
        bad(400,"Неверный список фотографий");
      const batch=url.searchParams.get("threads");
      const threadIds=batch===null ? null : [...new Set(batch.split(","))];
      if (threadIds && (avatarIds || threadIds.length>8 || threadIds.some(id=>!/^[\w.-]{1,120}$/.test(id))))
        bad(400,"Некорректный запрос истории");
      const subset=threadIds || avatarIds;
      if(!subset && url.searchParams.get("view")!=="feed"){
        const day=new Date(Date.now()+10800000).toISOString().slice(0,10);
        if(!one("SELECT 1 FROM analytics_visits WHERE uid=? AND day=?",u.uid,day))
          run("INSERT OR IGNORE INTO analytics_visits VALUES(?,?)",u.uid,day);
      }
      const deal = await card();
      if (!deal && url.searchParams.get("view")==="direct") bad(404,"Откройте диалог из сделки.");
      const requestedChannel = deal ? url.searchParams.get("channel") : null;
      const direct = deal && url.searchParams.get("view")==="direct";
      const requested = url.searchParams.get("active");
      const scope = deal ? null : (url.searchParams.get("workspace") ?? "mine");
      const team = canReviewTeam(u);
      if (scope !== null && !["mine","team"].includes(scope)) bad(400,"Неизвестный список диалогов.");
      if (scope === "team" && !team) bad(403,"Руководитель может выдать право «Контроль» для общего канала.");
      const [staff,mine] = await Promise.all([
        scope || deal?.responsibleId ? readStaff() : null,
        scope==="mine" ? loadWorkspace(u.uid,[String(u.uid)]) : null,
      ]);
      const group = staff?.find(person=>person.uid===String(u.uid) && person.eligible)?.group;
      const owners = scope === "team" ? (group ? staff.filter(person=>person.eligible && person.group===group && person.uid!==String(u.uid)).map(person=>person.uid) : []) : [String(u.uid)];
      const workspace = mine || (scope ? await loadWorkspace(u.uid,owners) : null);
      const baseQuery="SELECT * FROM chats WHERE owner IN (?,?)";
      const candidates=many(baseQuery+(subset ? " AND id IN (SELECT value FROM json_each(?))" :
        direct ? " AND id=?" : " ORDER BY rowid DESC"),u.login,corporateOwner,
        ...(subset ? [JSON.stringify(subset)] : direct ? [requested] : []));
      const ownerNames = new Map();
      const rows = candidates
        .flatMap((r) => {
          if (direct && r.id!==requested) return [];
          if (requestedChannel && r.channel!==requestedChannel) return [];
          if (!ownerNames.has(r.owner)) ownerNames.set(r.owner,auth.nameFor(r.owner));
          const m = metadata(r,ownerNames.get(r.owner));
          if (scope === "team" && (r.owner!==corporateOwner ||
              !grants.granted(r.channel==="SMS"?m.smsRoute:m.accountId,u.uid,"observe"))) return [];
          const keys = workspace || deal ? chatKeys(r) : [];
          const matching = workspace ? [...new Set(keys.flatMap(key=>workspace.get(key)||[]))].filter(card=>canSee(u,r,card)) : [];
          const contextDeal = workspace ? matching[0] : deal;
          if (workspace ? !contextDeal : !canSee(u,r,deal)) return [];
          const sim = r.channel === "SMS" && m.smsRoute && smsService.devices.route(m.smsRoute);
          const identity = contextDeal && keys.find(key => contextDeal.keys.has(key));
          const contacts = new Set(keys.filter(key=>contextDeal.keys.has(key) && contextDeal.contactByKey.has(key))
            .map(key=>contextDeal.contactByKey.get(key)));
          const contactId = contacts.size===1 ? [...contacts][0] : null;
          return [{ r, contextDeal, matching:workspace ? matching : [contextDeal], m: { ...m,
            ...(contextDeal ? {contactId} : {}),
            ...(identity ? { name:contextDeal.keys.get(identity) || m.name } : {}),
            ...(sim ? { simId:sim.id, smsSender:sim.sender, smsOnline:smsService.devices.online(sim) } : {}),
            ...(contextDeal ? { currentDeal:contextDeal.id,currentDealName:contextDeal.name,
              responsibleName:staffName(contextDeal.responsibleId,staff) } : {}),
            readOnly: r.owner === corporateOwner ? !canSendCorporate(u,r,contextDeal) : Boolean(m.accountId && !personalAllowed(u)),
            corporate: r.owner === corporateOwner } }];
        });
      if (avatarIds) {
        const ids=rows.map(({r})=>r.id);
        return json(res,{avatars:many("SELECT chat AS id,digest,jpeg FROM avatars WHERE chat IN (SELECT value FROM json_each(?))",JSON.stringify(ids))});
      }

      if (!threadIds && (!requestedChannel || requestedChannel==="Telegram")) {
        if (deal) syncTelegramDeal(u,deal,rows.map(({r})=>r));
        else if (scope==="mine") {
          const selected=rows.find(({r})=>r.id===requested);
          if (selected) syncTelegramDeal(u,selected.contextDeal,rows
            .filter(({contextDeal})=>contextDeal.id===selected.contextDeal.id).map(({r})=>r));
        }
      }
      const compact = direct || url.searchParams.get("view")==="inbox", feedOnly = url.searchParams.get("view")==="feed";
      const activeId = rows.find(({m})=>m.id===requested)?.m.id || rows[0]?.m.id;
      const options = deal && !threadIds && !feedOnly && !direct ? accountOptions(u, deal).filter(item=>!requestedChannel || item.channel===requestedChannel) : [];
      if(!feedOnly && !threadIds){
        const selected=rows.find(({m})=>m.id===activeId)?.r;
        updatePeerStates([selected]);
        recoverProviderHistory(selected);
        refreshProviderReactions(selected);
      }
      if (deal && !feedOnly && !threadIds) {
        const relatedByContact=new Map();
        await Promise.all(rows.map(async row=>{
          const contact=deal.contacts?.find(item=>String(item.id)===row.m.contactId);
          if (!contact) return;
          if (!relatedByContact.has(contact.id)) {
            relatedByContact.set(contact.id,loadRelatedDeals(String(u.uid),contact).catch(()=>[]));
          }
          const related=await relatedByContact.get(contact.id);
          row.matching.push(...related.filter(card=>card.id!==deal.id && canSee(u,row.r,card)));
        }));
      }
      const dealIds=[...new Set(rows.flatMap(row=>row.matching.map(card=>card.id)))];
      const openTasks=feedOnly || threadIds ? new Map() : getOpenDealTasks(String(u.uid),dealIds);
      const nowSeconds=Math.floor(Date.now()/1000);
      const overdueByLead=new Map([...openTasks].map(([id,tasks])=>[
        id,tasks.filter(task=>task.deadline<nowSeconds).length,
      ]));
      const size = Math.max(100,Math.min(2000,Number.parseInt(url.searchParams.get("limit")) || 100));
      const senderNames=new Map(many("SELECT id,label FROM direct_accounts WHERE status!='removed'").map(a=>[a.id,a.label]));
      const messageTime="json_extract(m.body,'$.at')";
      const history="SELECT m.body,m.remote,v.edited_text,v.reaction FROM messages m LEFT JOIN message_views v ON v.message=m.id AND v.login=? WHERE m.chat=? AND COALESCE(v.hidden,0)=0";
      const recentMessages=db.prepare(`${history} ORDER BY ${messageTime} DESC,m.rowid DESC LIMIT ?`);
      const chats = rows.map(({ m, contextDeal, matching }) => {
        const limit = threadIds ? Math.min(size,threadIds.length===1 ? 300 : 200) : feedOnly && url.searchParams.get("timeline")==="1" ? 0 : feedOnly ? 6 : compact ? (activeId===m.id ? size : 1) : -1;
        const anchorId = !threadIds && compact && activeId===m.id ? trim(url.searchParams.get("around"),120) : "";
        const anchor=anchorId && one(`SELECT m.rowid,${messageTime} AS at FROM messages m
          LEFT JOIN message_views v ON v.message=m.id AND v.login=? WHERE m.chat=? AND m.id=? AND COALESCE(v.hidden,0)=0`,u.login,m.id,anchorId);
        const data = limit===0 ? [] : anchor ?
          many(`${history} AND (${messageTime},m.rowid)<=(?,?) ORDER BY ${messageTime} DESC,m.rowid DESC LIMIT ?`,u.login,m.id,anchor.at,anchor.rowid,limit+1) :
          recentMessages.all(u.login,m.id,limit<0?limit:limit+1);
        const hasEarlier = limit>0 && data.length>limit;
        if (hasEarlier) data.pop();
        const after=anchor ? many(`${history} AND (${messageTime},m.rowid)>(?,?) ORDER BY ${messageTime},m.rowid LIMIT 41`,u.login,m.id,anchor.at,anchor.rowid) : [];
        const hasLater=after.length>40;
        const position=unreadPosition.get(u.login,m.id)?.position;
        const inbound=(m.unanswered>0 || position!==undefined) ? newestInbound.get(m.id) : null;
        const lastOut=position===undefined && m.unanswered>0 && !m.unansweredManual && one(`SELECT rowid
          FROM messages WHERE chat=? AND json_extract(body,'$.side')='out'
          AND json_extract(body,'$.status') IN ('sent','delivered','read')
          ORDER BY json_extract(body,'$.at') DESC,rowid DESC LIMIT 1`,m.id);
        const unread=position!==undefined ? (inbound?.rowid>position ? inboundAfter.get(m.id,position).count : 0) :
          !inbound ? 0 : lastOut ? Math.min(m.unanswered,inboundAfter.get(m.id,lastOut.rowid).count) : m.unanswered||0;
        return {
        ...m,
        unread,
        accountLabel: senderNames.get(m.accountId),
        linkedLeads:matching.map(card=>card.id),
        linkedLeadNames:Object.fromEntries(matching.map(card=>[card.id,card.name])),
        ...(feedOnly ? {} : {
          overdueCount:matching.reduce((n,card)=>n+(overdueByLead.get(card.id)||0),0),
          overdueByDeal:Object.fromEntries(matching.filter(card=>overdueByLead.get(card.id)>0)
            .map(card=>[card.id,overdueByLead.get(card.id)])),
          ...(activeId===m.id ? {
            crmTasks:matching.flatMap(card=>(openTasks.get(card.id)||[]).map(task=>({
              ...task,overdue:task.deadline<nowSeconds,
            }))).sort((a,b)=>a.deadline-b.deadline),
            tasksPending:matching.some(card=>!openTasks.has(card.id)),
          } : {}),
        }),
        ...(typingUntil.get(m.id)>Date.now()?{typingMs:typingUntil.get(m.id)-Date.now()}:{}),
        ...(presenceByChat.has(m.id)
          ? {presence:presenceByChat.get(m.id)} : {}),
        hasEarlier, hasLater,
        searchMatch: !threadIds && url.searchParams.get("q") ? !!one("SELECT 1 FROM messages m LEFT JOIN message_views v ON v.message=m.id AND v.login=? WHERE m.chat=? AND COALESCE(v.hidden,0)=0 AND instr(chat_fold(COALESCE(v.edited_text,json_extract(m.body,'$.text'))),chat_fold(?))>0 LIMIT 1",u.login,m.id,trim(url.searchParams.get("q"),200)) : false,
        messages: data.reverse().concat(after.slice(0,40)).map(r => {
          const original=JSON.parse(r.body);
          const reactions=displayProviderReactions(m.id,r.remote);
          if (reactions.length) original.providerReactions=reactions;
          if(original.content) original.content=normalizedCallContent(m.channel,original.content);
          if(original.card) {
            const id=original.card.id;
            original.card={kind:original.card.kind,title:original.card.title,href:"/share/"+id+(original.side==="note" ? "?lead="+contextDeal.id+"&access="+auth.fileLink(req,"card-"+id).split("download=")[1] : "")};
          }
          for (const file of [original.file,...(original.files||[])]) if(file) {
            const fileScope = contextDeal ? (contextDeal.type === "leads" ? {lead:contextDeal.id} : {entity:contextDeal.type,entityId:contextDeal.id}) : {};
            const extra = new URLSearchParams({ ...fileScope, ...(context?.phone ? { phone: context.phone } : {}) }).toString();
            file.download=auth.fileLink(req,file.id)+(extra?"&"+extra:"");
          }
          return {...original,
          ...(r.edited_text !== null
            ? { text: r.edited_text, formats:[], edited: true }
            : {}),
          ...(r.reaction ? { reaction: r.reaction } : {})};
        }),
      }; });
      if (threadIds) return json(res,{
        revision:revision(u.login),
        chats:chats.map(({id,currentDeal,messages,hasEarlier,hasLater})=>({id,currentDeal,messages,hasEarlier,hasLater})),
      });
      return json(res, {
        uiBuild, selected:activeId, revision:revision(u.login), chats, options, team,
        templates: many("SELECT * FROM templates ORDER BY title"),
        sharedSms: organizationSms(smsService,u,grants),
        channels: [
          ...new Set([
            ...(personalAllowed(u) ? accounts.available(u.login) : []),
            ...(smsService.active() ? ["SMS"] : []),
          ]),
        ],
        profile: {
          crmUserId: u.uid,
          name: u.name,
          role: roleName[u.role],
          founder: u.role === "founder",
          aiDrafts: u.role!=="observer" && Boolean(one("SELECT slot FROM cloudflare_ai_credentials")),
        },
        crm: true,
        crmOrigin,
      });
    }
    if (path === "/api/wa-templates" && method === "GET")
      return json(
        res,
        waTemplates.map((t) => ({ name: t.name })),
      );
    if (path.startsWith("/api/files/") && method === "GET") {
      const f = one("SELECT * FROM files WHERE id=?", path.slice(11));
      if (!f || (!f.chat && f.owner !== u.login)) bad(404, "Файл недоступен");
      const row = f.chat ? await scopedChat(f.chat) : null;
      const range=typeof req.headers.range==="string" && /^bytes=(?:\d{1,15}-\d{0,15}|-\d{1,15})$/.test(req.headers.range)?req.headers.range:"";
      let content=await attachmentSource(f,row,res,range);
      let size=Buffer.isBuffer(content)?content.length:content.mediaLength, mediaRange=content.mediaRange;
      const canRange=Buffer.isBuffer(content)||content.mediaRanges||Boolean(mediaRange);
      if(Buffer.isBuffer(content) && range){
        const [start,end]=range.slice(6).split("-");
        const first=start?Number(start):Math.max(0,size-Number(end));
        const last=start&&end?Math.min(size-1,Number(end)):size-1;
        if(first>=size||last<first){
          res.writeHead(416,{"Content-Range":"bytes */"+size});
          return res.end();
        }
        mediaRange="bytes "+first+"-"+last+"/"+size;
        content=content.subarray(first,last+1);
        size=content.length;
      }
      const inline=url.searchParams.get("inline")==="1" && /^(video\/(mp4|webm)|audio\/(ogg|mpeg|mp4|aac|opus|wav|webm))$/.test(f.mime);
      res.writeHead(mediaRange?206:200, {
        ...(Number.isSafeInteger(size)?{"Content-Length":size}:{}),
        ...(canRange?{"Accept-Ranges":"bytes"}:{}),
        ...(mediaRange?{"Content-Range":mediaRange}:{}),
        "Content-Type": f.mime || "application/octet-stream",
        "Content-Disposition":
          (inline?"inline":"attachment")+"; filename*=UTF-8''" + encodeURIComponent(f.name),
        "Cache-Control": "no-store",
      });
      if(Buffer.isBuffer(content))return res.end(content);
      return pipeline(content,res);
    }
    requireWrite(u);
    if (path === "/api/files" && method === "POST") {
      let bytes = await readBody(req, 8 * 1024 * 1024),
        name =
          trim(decodeURIComponent(req.headers["x-filename"] || "file"), 200) ||
          "file",
        fid = id();
      const kind = req.headers["x-bechat-media"];
      let duration;
      if (kind === "voice") {
        const normalized=await normalizeVoice(bytes); bytes=normalized.bytes; duration=normalized.duration;
        name="Голосовое сообщение.ogg";
      } else if (kind === "gif" || kind === "sticker") {
        if (!/^GIF8[79]a$/.test(bytes.toString("ascii",0,6))) bad(400,"Ожидалась анимация GIF");
        name=name.replace(/\.gif$/i,"")+".gif";
      }
      run(
        "INSERT INTO files(id,owner,name,mime,size,bytes) VALUES(?,?,?,?,?,?)",
        fid,
        u.login,
        name,
        mime[extname(name).toLowerCase()] || "application/octet-stream",
        bytes.length,
        bytes,
      );
      return json(res, { id: fid, name, size: bytes.length, duration });
    }
    const v = parse(await readBody(req));
    if (path === "/api/broadcasts" && method === "POST")
      return json(res, { batch: broadcasts.start(broadcastOwner(u), v) });
    if (path === "/api/broadcasts/finish" && method === "POST") {
      broadcasts.finish(broadcastOwner(u), v?.id);
      return json(res, { ok: true });
    }
    if (path === "/api/chats" && method === "POST") {
      if (context || v.entity || v.entityId) {
        const deal = context ? await card() : await loadCardFor(u, v.entity, String(v.entityId));
        return json(res, { id: await openDealChat(u, deal, v) });
      }
      bad(403,"Начните переписку из сделки amoCRM.");
    }
    if (path === "/api/templates" && method === "POST") {
      const tid = trim(v.id, 100),
        title = trim(v.title),
        text = trim(v.text, 4000);
      if (!tid || !title || !text) bad(400, "Заполните шаблон");
      run("INSERT OR REPLACE INTO templates VALUES(?,?,?)", tid, title, text);
      return json(res, { ok: true });
    }
    const aiRoute = path.match(/^\/api\/chats\/([^/]+)\/draft-suggestion$/);
    if (aiRoute && method === "POST") {
      const row = await scopedChat(aiRoute[1]);
      if (u.role === "observer" || (row.owner === corporateOwner
          ? !canSendCorporate(u,row,await card())
          : JSON.parse(row.meta).accountId && !personalAllowed(u))) bad(403,"Нет права писать в этот диалог");
      const credentials = one("SELECT encrypted FROM cloudflare_ai_credentials WHERE slot=1");
      if (!credentials) bad(503,"Администратору нужно подключить Workers AI в BeQuick");
      const account = unseal(Buffer.from(env.BECHAT_ACCOUNT_KEY,"base64"),credentials.encrypted);
      const rows = many(`SELECT m.body,v.edited_text FROM messages m
        LEFT JOIN message_views v ON v.message=m.id AND v.login=?
        WHERE m.chat=? AND COALESCE(v.hidden,0)=0
          AND json_extract(m.body,'$.side') IN ('in','out')
          AND COALESCE(json_extract(m.body,'$.status'),'') NOT IN ('failed','scheduled','queued','sending')
        ORDER BY json_extract(m.body,'$.at') DESC,m.rowid DESC LIMIT 50`,u.login,row.id);
      if (!rows.length) bad(409,"В переписке пока нет сообщений");
      const history = rows.reverse().map(({body,edited_text})=>{
        const m=JSON.parse(body);
        return {...m,text:edited_text ?? m.text,transcript:m.transcript || cachedVoiceText(m.file?.id)};
      });
      const { messages, statementOnly } = prepareDraft(history);
      for (let attempt = 0; attempt < 2; attempt++) {
        const result = await cloudflareCompletion(account, messages, 800);
        await scopedChat(row.id);
        let text;
        try { text = readDraft(result); }
        catch { break; }
        if (!statementOnly || !asksClient(text)) return json(res,{text});
        if (attempt === 0) messages[0].content += "\nПерепиши в одном повествовательном предложении, что сделаешь после получения ответа.";
      }
      bad(502,"Не удалось подготовить подходящий текст. Попробуйте ещё раз");
    }
    const readRoute=path.match(/^\/api\/chats\/([^/]+)\/read$/);
    if (readRoute && method==="POST") {
      const row=await scopedChat(decodeURIComponent(readRoute[1]));
      const seen=v?.all===true ? newestInbound.get(row.id) : one(`SELECT rowid FROM messages WHERE chat=? AND id=? AND json_extract(body,'$.side')='in'`,
        row.id,trim(v?.message,120));
      if (seen) acknowledgeRead(u.login,row.id,seen.rowid);
      return json(res,{ok:true});
    }
    const match = /^\/api\/chats\/([^/]+)(?:\/(messages|tasks))?$/.exec(path);
    if (match) {
      const row = await scopedChat(match[1]),
        meta = JSON.parse(row.meta);
      if (row.owner === corporateOwner && !canSendCorporate(u,row,await card()))
        bad(403, "Этот корпоративный диалог доступен вам только для чтения");
      if (row.owner !== corporateOwner && meta.accountId && !personalAllowed(u)) bad(403,personalRestriction);
      if (row.owner === corporateOwner && (match[2] !== "messages" || v.side === "note" || v.card))
        bad(403, "Этот вид действия недоступен для общего канала");
      if (match[2] === "messages" && method === "POST")
        return json(res, await sendMessage(u, row, v));
      if (match[2] === "messages" && method === "PATCH") {
        const messageId = trim(v.id, 120);
        if (
          !one(
            "SELECT id FROM messages WHERE id=? AND chat=?",
            messageId,
            row.id,
          )
        )
          bad(404, "Сообщение недоступно");
        if (v.op === "edit") {
          const value = trim(v.value, 4000);
          if (!value) bad(400, "Введите текст");
          run(
            "INSERT INTO message_views(message,login,edited_text) VALUES(?,?,?) ON CONFLICT(message,login) DO UPDATE SET edited_text=excluded.edited_text",
            messageId,
            u.login,
            value,
          );
        } else if (v.op === "reaction") {
          const allowed = [
            "",
            "❤️",
            "🤝",
            "🔥",
            "❤️‍🔥",
            "🤣",
            "🤯",
            "👌",
            "👍",
            "👎",
            "👏",
            "🎉",
            "🥰",
            "😁",
            "🤔",
            "💯",
            "🙏",
            "💙",
            "✨",
            "👀",
          ];
          if (!allowed.includes(v.value)) bad(400, "Неизвестная реакция");
          run(
            "INSERT INTO message_views(message,login,reaction) VALUES(?,?,?) ON CONFLICT(message,login) DO UPDATE SET reaction=excluded.reaction",
            messageId,
            u.login,
            v.value,
          );
        } else if (v.op === "hide") {
          run(
            "INSERT INTO message_views(message,login,hidden) VALUES(?,?,1) ON CONFLICT(message,login) DO UPDATE SET hidden=1",
            messageId,
            u.login,
          );
        } else bad(400, "Неизвестное действие");
        return json(res, { ok: true });
      }
      if (match[2] === "tasks" && method === "POST") {
        if (!trim(v.text)) bad(400, "Введите задачу");
        meta.tasks.push({ id: id(), text: trim(v.text), done: false });
        saveMeta(row.id, meta);
        return json(res, { ok: true });
      }
      if (match[2] === "tasks" && method === "PATCH") {
        const t = meta.tasks.find((x) => x.id === v.id);
        if (!t) bad(404, "Задача не найдена");
        t.done = !!v.done;
        saveMeta(row.id, meta);
        return json(res, { ok: true });
      }
      if (!match[2] && method === "PATCH") {
        const changes = {};
        for (const k of [
          "pinned",
          "pinMessage",
          "archived",
          "unanswered",
          "deal",
          "amount",
          "stage",
          "company",
          "tags",
          "leadId",
          "contactId",
        ]) {
          if (!(k in v)) continue;
          if (["pinned", "archived"].includes(k)) changes[k] = !!v[k];
          else if (k === "tags")
            changes.tags = (Array.isArray(v.tags) ? v.tags : [])
              .slice(0, 30)
              .map((t) => trim(t, 50));
          else if (["stage", "amount", "unanswered"].includes(k))
            changes[k] = Math.min(
              k === "stage" ? 4 : 1e12,
              Math.max(0, Math.floor(Number(v[k])) || 0),
            );
          else changes[k] = trim(v[k]);
        }
        for (const [k, type] of [
          ["leadId", "leads"],
          ["contactId", "contacts"],
        ])
          if (changes[k]) {
            if (!/^[1-9]\d*$/.test(changes[k]))
              bad(400, "Нужен числовой ID amoCRM");
            const e = await readEntity(type, changes[k], u.uid);
            if (e && k === "leadId") {
              changes.deal = e.name;
              changes.amount = e.price;
            }
          }
        if (typeof changes.unanswered==="number") changes.unansweredManual=changes.unanswered>0;
        const fresh = one("SELECT meta FROM chats WHERE id=?", row.id);
        saveMeta(row.id, { ...JSON.parse(fresh.meta), ...changes });
        return json(res, { ok: true });
      }
    }
    bad(404, "Метод не найден");
  }
  if (method !== "GET" && method !== "HEAD")
    bad(405, "Метод не поддерживается");
  if (path === "/config.js") {
    res.writeHead(200, {
      "Content-Type": "text/javascript",
      "Cache-Control": "no-store",
    });
    return res.end(
      "window.BECHAT_CONFIG=" +
        JSON.stringify({
          crmOrigin: authSettings.crm,
          accountId:authSettings.tenant,
          serviceOrigin: authSettings.origin,
          version: release.version,
        }) +
        ";",
    );
  }
  if (
    path !== "/" && path!=="/assets/animated-emoji.json" && path!=="/assets/emoji-catalogue.json" && path!=="/downloads/BeChat-SMS.apk" &&
    !/^\/(?:[a-z][\w-]*\.(?:html|css|js|svg)|assets\/(?:[\w-][\w.-]*\.(?:jpg|jpeg|png|webp|pdf|js|bcmap|pfb|ttf|woff2|wasm|icc|txt)|channels\/[\w-]+\.png|file-types\/[\w-]+\.svg|wallpaper\/[a-z]+\.webp))$/.test(
      path,
    )
  )
    bad(404, "Страница не найдена");
  const file = resolve(dist, path === "/" ? "index.html" : path.slice(1));
  let data;
  try {
    data = await readFile(file);
  } catch {
    bad(404, "Файл не найден");
  }
  if(file===resolve(dist,"index.html")) {
    data=data.toString().replace("<html ", '<html data-build="'+uiBuild+'" ')
      .replace(/(src|href)="([\w-]+\.(?:js|css))"/g, (all,key,name)=>key+'="'+name+'?build='+uiBuild+'"');
  }
  const asset = path.startsWith("/assets/");
  const cacheControl = asset ? (url.searchParams.get("build") === uiBuild ? "public, max-age=31536000, immutable" : "public, max-age=86400") : "no-cache";
  const etag = '"' + createHash("sha256").update(data).digest("base64url") + '"';
  if ((method === "GET" || method === "HEAD") && req.headers["if-none-match"] === etag)
    return res.writeHead(304,{"Cache-Control":cacheControl,ETag:etag}).end();
  res.writeHead(200, {
    "Content-Type": mime[extname(file)] || "application/octet-stream",
    ...(path === "/downloads/BeChat-SMS.apk" ? { "Content-Disposition": 'attachment; filename="BeChat-SMS.apk"' } : {}),
    "Cache-Control": cacheControl,
    "Content-Length":Buffer.byteLength(data),
    ETag:etag,
  });
  res.end(method === "HEAD" ? undefined : data);
}
const cards=cardPages(db,{origin:authSettings.origin,secret:authSettings.clientSecret,readBody,notify:signal,canWrite:requireWrite,
  privateUser:async(id,url,chat)=>{const u=auth.fileUser("card-"+id,url.searchParams.get("access"));visibleChat(chat,u,await loadCardFor(u,"leads",url.searchParams.get("lead")));return u;}});
createServer((req, res) =>
  route(req, res).catch((e) => {
    if (req.url?.startsWith("/api/files/")) console.warn("File retrieval:",e.http||500, e.http ? e.message : [e.name,e.cause?.code,String(e.stack||"").match(/main\.mjs:(\d+):\d+/)?.[1]]);
    if (req.url?.split("?")[0]==="/auth/widget" && e.http)
      console.warn("Widget SSO:",e.http,e.message);
    if (!res.headersSent)
      json(
        res,
        { error: e.http ? e.message : "Ошибка обработки запроса" },
        e.http || 500,
      );
    else res.end();
  }),
).listen(Number(env.PORT || 3010), env.HOST || "127.0.0.1", () =>
  console.log("BeChat готов на порту " + (env.PORT || 3010)),
);
