import { scheduleDatabaseTask } from "./maintenance.mjs";
import {
  createHash,
  createHmac,
  randomBytes,
  timingSafeEqual,
} from "node:crypto";

const digest = (value) =>
  createHash("sha256").update(value).digest("base64url");
const secret = () => randomBytes(32).toString("base64url");
const seconds = () => Math.floor(Date.now() / 1000);
const deny = (status, message) => {
  throw Object.assign(new Error(message), { http: status });
};
const uuid = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i;
const numberId = (value) =>
  /^[1-9]\d{0,15}$/.test(String(value)) && Number.isSafeInteger(Number(value));
const challengeFormat = /^[A-Za-z0-9_-]{43}$/;
const verifierFormat = /^[A-Za-z0-9_.~-]{43,128}$/;
function same(a, b) {
  if (typeof a !== "string" || typeof b !== "string") return false;
  const x = Buffer.from(a),
    y = Buffer.from(b);
  return x.length === y.length && timingSafeEqual(x, y);
}
export function authConfig(env) {
  const origin = new URL(env.PUBLIC_ORIGIN || "https://bechat.onbequick.ru");
  if (
    origin.protocol !== "https:" ||
    origin.username ||
    origin.password ||
    origin.href !== origin.origin + "/"
  )
    throw Error(
      "PUBLIC_ORIGIN должен быть полным HTTPS-адресом выделенного домена BeChat",
    );
  const subdomain = env.AMO_SUBDOMAIN || "lcns";
  if (!/^[a-z0-9][a-z0-9-]{0,61}[a-z0-9]$|^[a-z0-9]$/.test(subdomain))
    throw Error("Проверьте AMO_SUBDOMAIN");
  for (const name of ["AMO_TENANT_ID", "BECHAT_FOUNDER_ID"])
    if (!numberId(env[name]))
      throw Error("Заполните " + name + " числовым ID из amoCRM");
  if (
    !uuid.test(env.AMO_CLIENT_ID || "") ||
    !(env.AMO_CLIENT_SECRET || "").trim()
  )
    throw Error(
      "Заполните AMO_CLIENT_ID и AMO_CLIENT_SECRET приватной интеграции",
    );
  if (Buffer.from(env.BECHAT_ACCOUNT_KEY || "", "base64").length !== 32)
    throw Error("Заполните BECHAT_ACCOUNT_KEY ключом из 32 байт в Base64");
  const roles = new Map([[String(env.BECHAT_FOUNDER_ID), "founder"]]);
  for (const [key, role] of [
    ["BECHAT_ADMIN_IDS", "admin"],
    ["BECHAT_OBSERVER_IDS", "observer"],
  ])
    for (const id of (env[key] || "")
      .split(",")
      .map((x) => x.trim())
      .filter(Boolean)) {
      if (!numberId(id) || roles.has(id))
        throw Error("Проверьте списки ролей: " + key);
      roles.set(id, role);
    }
  const inbox = env.BECHAT_INBOX_OWNER_ID || env.BECHAT_FOUNDER_ID;
  if (!numberId(inbox) || roles.get(String(inbox)) === "observer")
    throw Error("Проверьте BECHAT_INBOX_OWNER_ID");
  const aliases = JSON.parse(env.BECHAT_LEGACY_LOGINS || "{}");
  if (
    !aliases ||
    typeof aliases !== "object" ||
    Array.isArray(aliases) ||
    Object.entries(aliases).some(
      ([id, v]) =>
        !numberId(id) ||
        typeof v !== "string" ||
        !v.trim() ||
        v.startsWith("amo:"),
    ) ||
    new Set(Object.values(aliases)).size !== Object.keys(aliases).length
  )
    throw Error("Проверьте BECHAT_LEGACY_LOGINS");
  return {
    origin: origin.origin,
    crm: "https://" + subdomain + ".amocrm.ru",
    tenant: String(env.AMO_TENANT_ID),
    client: env.AMO_CLIENT_ID.toLowerCase(),
    clientSecret: env.AMO_CLIENT_SECRET,
    callback: origin.origin + "/auth/callback",
    roles,
    inbox: String(inbox),
    aliases,
  };
}
function widgetClaims(token, cfg) {
  if (typeof token !== "string" || token.length > 8192)
    deny(401, "Требуется подтверждение от amoCRM");
  const parts = token.split(".");
  if (
    parts.length !== 3 ||
    parts.some((p) => !p || !/^[a-zA-Z0-9_-]+$/.test(p))
  )
    deny(401, "Некорректное подтверждение amoCRM");
  let header, payload;
  try {
    header = JSON.parse(Buffer.from(parts[0], "base64url"));
    payload = JSON.parse(Buffer.from(parts[1], "base64url"));
  } catch {
    deny(401, "Некорректное подтверждение amoCRM");
  }
  const expected = createHmac("sha256", cfg.clientSecret)
    .update(parts[0] + "." + parts[1])
    .digest("base64url");
  if (
    header?.alg !== "HS256" ||
    !same(parts[2], expected) ||
    !payload ||
    payload.iss !== cfg.crm ||
    payload.aud !== cfg.origin ||
    String(payload.account_id) !== cfg.tenant ||
    String(payload.client_uuid).toLowerCase() !== cfg.client ||
    !numberId(payload.user_id) ||
    !uuid.test(payload.jti || "")
  )
    deny(403, "Подтверждение выдано другому аккаунту или приложению");
  const now = seconds();
  if (
    ![payload.iat, payload.exp, payload.nbf].every(Number.isSafeInteger) ||
    payload.exp <= now ||
    payload.nbf > now + 30 ||
    payload.iat > now + 30 ||
    payload.iat >= payload.exp ||
    payload.nbf >= payload.exp
  )
    deny(401, "Истёк срок подтверждения. Откройте BeChat в CRM ещё раз");
  return payload;
}
function redirect(res, dest, headers = {}) {
  res.writeHead(302, {
    Location: dest,
    "Cache-Control": "no-store",
    "Referrer-Policy": "no-referrer",
    ...headers,
  });
  res.end();
}
async function crmJson(url, opt = {}) {
  let r;
  try {
    r = await fetch(url, {
      ...opt,
      redirect: "error",
      signal: AbortSignal.timeout(12000),
    });
  } catch {
    deny(502, "Нет ответа от amoCRM. Повторите вход позже");
  }
  if (!r.ok)
    deny(
      r.status === 401 || r.status === 403 ? 403 : 502,
      "amoCRM отклонила запрос. Проверьте доступ и настройки интеграции",
    );
  return r.json();
}
export function createAuth(db, cfg, { readBody, json, browserStaffStatus = async () => null }) {
  db.exec(`CREATE TABLE IF NOT EXISTS amo_staff(uid TEXT PRIMARY KEY,login TEXT NOT NULL UNIQUE,name TEXT NOT NULL);
 CREATE TABLE IF NOT EXISTS auth_used(jti TEXT PRIMARY KEY,until INTEGER NOT NULL);
 CREATE TABLE IF NOT EXISTS auth_popup_results(
   nonce TEXT PRIMARY KEY, proof TEXT NOT NULL, uid TEXT, error TEXT, until INTEGER NOT NULL
 );
 CREATE TABLE IF NOT EXISTS widget_assertion_audit(key TEXT PRIMARY KEY,digest TEXT,issued INTEGER,until INTEGER);
 CREATE TABLE IF NOT EXISTS auth_pending(state TEXT PRIMARY KEY, lane TEXT NOT NULL, proof TEXT NOT NULL, browser TEXT NOT NULL, nonce TEXT NOT NULL, until INTEGER NOT NULL);
 CREATE TABLE IF NOT EXISTS auth_tickets(hash TEXT PRIMARY KEY, uid TEXT NOT NULL, lane TEXT NOT NULL, proof TEXT NOT NULL, until INTEGER NOT NULL);
 CREATE TABLE IF NOT EXISTS auth_sessions(hash TEXT PRIMARY KEY, uid TEXT NOT NULL, until INTEGER NOT NULL);
 CREATE TABLE IF NOT EXISTS auth_browsers(hash TEXT PRIMARY KEY, uid TEXT NOT NULL, until INTEGER NOT NULL);
 CREATE INDEX IF NOT EXISTS auth_sessions_exp ON auth_sessions(until);`);
  if(!db.prepare("PRAGMA table_info(auth_tickets)").all().some(x=>x.name==="session_until"))
    db.exec("ALTER TABLE auth_tickets ADD COLUMN session_until INTEGER");
  if(!db.prepare("PRAGMA table_info(auth_sessions)").all().some(x=>x.name==="browser"))
    db.exec("ALTER TABLE auth_sessions ADD COLUMN browser TEXT");
  db.exec("CREATE INDEX IF NOT EXISTS auth_sessions_browser ON auth_sessions(browser)");
  const q = (sql) => db.prepare(sql);
  const browserLifetime=180*86400;
  const browserCookieName="__Host-bechat-remember";
  function embedCookie(name,value,maxAge) {
    return name+"="+value+"; Path=/; Secure; HttpOnly; SameSite=None; Partitioned; Max-Age="+maxAge;
  }
  function rememberBrowser(req,res,uid) {
    const saved=browserCookie(req,browserCookieName);
    const valid=challengeFormat.test(saved) && q("SELECT 1 FROM auth_browsers WHERE hash=? AND uid=? AND until>?").get(digest(saved),uid,seconds());
    const key=valid?saved:secret();
    const browser=digest(key);
    q("INSERT INTO auth_browsers VALUES(?,?,?) ON CONFLICT(hash) DO UPDATE SET until=excluded.until")
      .run(browser,uid,seconds()+browserLifetime);
    res.appendHeader("Set-Cookie",embedCookie(browserCookieName,key,browserLifetime));
    return browser;
  }
  const loginFor = (id) =>
    Object.hasOwn(cfg.aliases, String(id))
      ? cfg.aliases[String(id)]
      : "amo:" + cfg.tenant + ":" + id;
  const nameFor = (login) =>
    q("SELECT name FROM amo_staff WHERE login=?").get(login)?.name || login;
  function principal(uid, name) {
    const login = loginFor(uid),
      previous = q("SELECT name FROM amo_staff WHERE uid=?").get(uid);
    const label =
      (typeof name === "string" ? name.trim().slice(0, 160) : "") ||
      previous?.name ||
      "Сотрудник " + uid;
    q(
      "INSERT INTO amo_staff VALUES(?,?,?) ON CONFLICT(uid) DO UPDATE SET login=excluded.login,name=excluded.name",
    ).run(uid, login, label);
    return { uid, login, name: label, role: cfg.roles.get(uid) || "manager" };
  }
  function current(req) {
    const bearer = /^Bearer ([\w-]{43})$/.exec(
      req.headers.authorization || "",
    )?.[1];
    const row =
      bearer &&
      q(
        "SELECT s.uid,s.until,u.login,u.name FROM auth_sessions s JOIN amo_staff u ON u.uid=s.uid WHERE s.hash=? AND s.until>?",
      ).get(digest(bearer), seconds());
    if (!row) deny(401, "Требуется вход через amoCRM");
    return { ...row, role: cfg.roles.get(row.uid) || "manager" };
  }
  function fileLink(req, file) {
    const key=digest(req.headers.authorization.slice(7));
    const until=(Math.floor(seconds()/300)+2)*300;
    const proof=createHmac("sha256",cfg.clientSecret).update(["file",file,key,until].join("|")).digest("base64url");
    return "/api/files/"+encodeURIComponent(file)+"?download="+[key,until,proof].join(".");
  }
  function fileUser(file, grant) {
    const [key,until,signature,...extra]=String(grant).split(".");
    const expected=createHmac("sha256",cfg.clientSecret).update(["file",file,key,until].join("|")).digest("base64url");
    if(extra.length || !challengeFormat.test(key) || !/^\d{1,12}$/.test(until) || Number(until)<=seconds() ||
       Number(until)>seconds()+600 || !same(signature,expected)) deny(403,"Ссылка истекла. Откройте файл из переписки ещё раз");
    const s=q("SELECT s.uid,u.login,u.name FROM auth_sessions s JOIN amo_staff u ON u.uid=s.uid WHERE s.hash=? AND s.until>?").get(key,seconds());
    if(!s) deny(401,"Сессия истекла");
    return {...s,role:cfg.roles.get(s.uid)||"manager"};
  }
  function ticket(uid, lane, proof, ceiling=null) {
    const val = secret();
    q("INSERT INTO auth_tickets VALUES(?,?,?,?,?,?)").run(
      digest(val),
      uid,
      lane,
      proof,
      seconds() + 90, ceiling,
    );
    return val;
  }
  const read = async (req) => {
    try {
      const raw = await readBody(req, 8192);
      const data = JSON.parse(raw.toString());
      if (data && typeof data === "object" && !Array.isArray(data)) return data;
    } catch (e) {
      if (e.http) throw e;
    }
    deny(400, "Некорректный запрос");
  };
  function browserCookie(req, name) {
    return (
      (req.headers.cookie || "")
        .split(";")
        .map((p) => p.trim())
        .find((p) => p.startsWith(name + "="))
        ?.slice(name.length + 1) || ""
    );
  }
  function closeSession(req,res) {
    const bearer = (req.headers.authorization || "").slice(7);
    if (bearer) {
      const session=q("SELECT browser FROM auth_sessions WHERE hash=?").get(digest(bearer));
      if (session?.browser) {
        q("DELETE FROM auth_browsers WHERE hash=?").run(session.browser);
        q("DELETE FROM auth_sessions WHERE browser=?").run(session.browser);
      } else {
        q("DELETE FROM auth_sessions WHERE hash=?").run(digest(bearer));
      }
    }
    res.setHeader("Set-Cookie",[embedCookie(browserCookieName,"",0),embedCookie("__Host-bechat-embed","",0)]);
  }
  function sweep() {
    for (const table of [
      "auth_used",
      "widget_assertion_audit",
      "auth_pending",
      "auth_tickets",
      "auth_popup_results",
      "auth_browsers",
    ])
      q("DELETE FROM " + table + " WHERE until<=?").run(seconds());
    q("DELETE FROM auth_sessions WHERE until<=? OR (browser IS NULL AND until<=?)")
      .run(seconds()-browserLifetime,seconds());
  }
  const timer = scheduleDatabaseTask("sessions", 60000, sweep);
  async function route(req, res, url) {
    const path = url.pathname,
      method = req.method,
      params = url.searchParams;
    if (path === "/auth/browser-session" && method==="POST") {
      if (req.headers.origin!==cfg.origin) deny(403,"Недопустимый источник входа");
      const {uid}=await read(req);
      if (!numberId(uid)) deny(400,"Не определён сотрудник amoCRM");
      const key=browserCookie(req,browserCookieName);
      const remembered=challengeFormat.test(key) &&
        q("SELECT uid FROM auth_browsers WHERE hash=? AND until>?").get(digest(key),seconds());
      const legacy=browserCookie(req,"__Host-bechat-embed");
      const bearer=/^Bearer ([\w-]{43})$/.exec(req.headers.authorization||"")?.[1];
      const saved=bearer || legacy;
      const session=challengeFormat.test(saved) &&
        q("SELECT uid,until,browser FROM auth_sessions WHERE hash=?").get(digest(saved));
      if (remembered ? remembered.uid!==String(uid)
        : !session || session.browser || session.until<=seconds() || session.uid!==String(uid))
        deny(401,"Требуется вход через amoCRM");
      const status=await browserStaffStatus(String(uid));
      if (status===null) deny(503,"Не удалось проверить доступ сотрудника. Повторяем подключение.");
      if (!status) deny(403,"У сотрудника нет доступа к BeChat.");
      if (remembered && !q("SELECT 1 FROM auth_browsers WHERE hash=? AND until>?").get(digest(key),seconds()))
        deny(401,"Сессия BeChat завершена");
      if (!remembered && !q("SELECT 1 FROM auth_sessions WHERE hash=? AND until>? AND browser IS NULL").get(digest(saved),seconds()))
        deny(401,"Сессия BeChat завершена");
      const browser=rememberBrowser(req,res,String(uid));
      const reuse=session?.uid===String(uid) && (session.browser===browser || !remembered);
      const token=reuse?saved:secret();
      const until=seconds()+8*3600;
      q("INSERT INTO auth_sessions(hash,uid,until,browser) VALUES(?,?,?,?) ON CONFLICT(hash) DO UPDATE SET until=excluded.until,browser=excluded.browser")
        .run(digest(token),String(uid),until,browser);
      res.appendHeader("Set-Cookie",embedCookie("__Host-bechat-embed",token,8*3600));
      return json(res,{token,expiresAt:new Date(until*1000).toISOString()});
    }
    if (path === "/auth/widget-resume" && method==="POST") {
      if (req.headers.origin !== cfg.origin) deny(403,"Недопустимый источник входа");
      const {assertion,challenge}=await read(req);
      if (!challengeFormat.test(challenge||"") || typeof assertion!=="string") deny(400,"Сессия требует подтверждения");
      const pieces=assertion.split(".");
      const [mode,uid,expires,proof,mac]=pieces;
      const sig=createHmac("sha256",cfg.clientSecret).update(pieces.slice(0,4).join(".")).digest("base64url");
      if(pieces.length!==5 || mode!=="resume" || !numberId(uid) || !/^\d{1,12}$/.test(expires) ||
        Number(expires)<=seconds() || proof!==challenge || !same(sig,mac)) deny(403,"Подтверждение недействительно");
      const existing=req.headers.authorization || "Bearer "+browserCookie(req,"__Host-bechat-embed");
      const who=current({headers:{authorization:existing}});
      if(who.uid!==uid) deny(403,"В CRM выбран другой сотрудник");
      return json(res,{ticket:ticket(uid,"widget",proof,who.until)});
    }
    if (path === "/auth/widget-ticket" && method==="POST") {
      if (req.headers.origin !== cfg.origin) deny(403,"Недопустимый источник входа");
      const user=current(req);
      const {challenge,uid}=await read(req);
      if (String(uid)!==String(user.uid) || !challengeFormat.test(challenge||"")) deny(403,"Проверьте активного сотрудника amoCRM");
      return json(res,{ticket:ticket(user.uid,"widget",challenge,user.until)});
    }
    if (path === "/auth/widget") {
      if (req.headers.origin !== cfg.crm)
        deny(403, "Откройте виджет из своего аккаунта amoCRM");
      res.setHeader("Access-Control-Allow-Origin", cfg.crm);
      res.setHeader("Vary", "Origin");
      if (method === "OPTIONS") {
        res.writeHead(204, {
          "Access-Control-Allow-Methods": "POST",
          "Access-Control-Allow-Headers":
            "Content-Type, X-Auth-Token, X-Requested-With",
          "Access-Control-Max-Age": "600",
        });
        res.end();
        return;
      }
      if (method !== "POST") deny(405, "Требуется POST");
      const { challenge,allowResume } = await read(req);
      if (!challengeFormat.test(challenge || "")) deny(400, "Обновите виджет");
      const p = widgetClaims(req.headers["x-auth-token"], cfg);
      const sourceKey=digest([p.account_id,p.user_id,p.client_uuid,p.jti].join("/"));
      const fingerprint=digest(req.headers["x-auth-token"]);
      const previous=q("SELECT digest,issued FROM widget_assertion_audit WHERE key=?").get(sourceKey);
      if (previous) console.info("Widget confirmation:", previous.digest===fingerprint?"identical":"new signature",previous.issued===p.iat?"same issue time":"updated issue time");
      q("INSERT OR REPLACE INTO widget_assertion_audit VALUES(?,?,?,?)").run(sourceKey,fingerprint,p.iat,p.exp);
      if (
        !q("INSERT OR IGNORE INTO auth_used VALUES(?,?)").run(p.jti, p.exp)
          .changes
      ) {
        if (allowResume===true) {
          const value=["resume",p.user_id,Math.min(p.exp,seconds()+60),challenge].join(".");
          const sig=createHmac("sha256",cfg.clientSecret).update(value).digest("base64url");
          return json(res,{ticket:value+"."+sig});
        }
        deny(401, "Подтверждение уже использовано. Откройте виджет ещё раз");
      }
      const uid = String(p.user_id);
      principal(uid);
      json(res, { ticket: ticket(uid, "widget", challenge) });
      return;
    }
    if (path === "/auth/popup-result" && method === "POST") {
      if (req.headers.origin !== cfg.origin) deny(403,"Недопустимый источник входа");
      const {nonce,verifier}=await read(req);
      if (!challengeFormat.test(nonce||"") || !verifierFormat.test(verifier||""))
        deny(400,"Неполная попытка входа");
      const result=q("DELETE FROM auth_popup_results WHERE nonce=? AND proof=? AND until>? RETURNING uid,error")
        .get(digest(nonce),digest(verifier),seconds());
      if (!result) return json(res,{pending:true},202);
      if (result.error) {
        const warning = result.error==="account" ? "Выберите корпоративный аккаунт amoCRM."
          : "amoCRM не подтвердила доступ к BeChat. Повторите вход.";
        return json(res,{error:warning},403);
      }
      return json(res,{ticket:ticket(result.uid,"embed",digest(verifier))});
    }
    if (path === "/auth/start" && method === "GET") {
      const lane = params.get("client"),
        proof = params.get("challenge"),
        nonce = params.get("nonce");
      if (
        !["ios", "web", "embed"].includes(lane) ||
        !challengeFormat.test(proof || "") ||
        !challengeFormat.test(nonce || "")
      )
        deny(400, "Начните вход из BeChat");
      sweep();
      if (q("SELECT COUNT(*) AS n FROM auth_pending").get().n >= 5000)
        deny(429, "Повторите через несколько минут");
      const state = secret(),
        binder = secret(),
        cookieName = "__Host-bechat-" + state;
      q("INSERT INTO auth_pending VALUES(?,?,?,?,?,?)").run(
        digest(state),
        lane,
        proof,
        digest(binder),
        nonce,
        seconds() + 600,
      );
      const auth = new URL("https://www.amocrm.ru/oauth");
      auth.search = new URLSearchParams({
        client_id: cfg.client,
        state,
        mode: lane === "embed" ? "post_message" : "popup",
      }).toString();
      redirect(res, auth.href, {
        "Set-Cookie":
          cookieName +
          "=" +
          binder +
          "; Path=/; Secure; HttpOnly; SameSite=Lax; Max-Age=600",
      });
      return;
    }
    if (path === "/auth/callback" && method === "GET") {
      const state = params.get("state") || "",
        code = params.get("code");
      if (!state && params.get("from_widget") === "1") {
        res.writeHead(200, {
          "Content-Type": "text/plain; charset=utf-8",
          "Cache-Control": "no-store",
        });
        res.end("BeChat установлен. Откройте переписку из карточки amoCRM.");
        return;
      }
      if (!challengeFormat.test(state))
        deny(400, "Начните вход из приложения BeChat");
      const cookieName = "__Host-bechat-" + state,
        binder = browserCookie(req, cookieName);
      const pending = q(
        "DELETE FROM auth_pending WHERE state=? AND browser=? AND until>? RETURNING *",
      ).get(digest(state), digest(binder), seconds());
      if (!pending) deny(401, "Срок попытки входа истёк. Вернитесь в BeChat");
      res.setHeader(
        "Set-Cookie",
        cookieName + "=; Path=/; Secure; HttpOnly; SameSite=Lax; Max-Age=0",
      );
      const dest =
        pending.lane === "ios"
          ? new URL("bechat-auth://oauth/complete")
          : new URL(cfg.origin + "/");
      const finish = (fields, uid) => {
        if (pending.lane==="embed") {
          q("INSERT INTO auth_popup_results VALUES(?,?,?,?,?)")
            .run(digest(pending.nonce),pending.proof,uid??null,fields.error??null,seconds()+120);
          res.writeHead(200,{"Content-Type":"text/plain; charset=utf-8","Cache-Control":"no-store","Referrer-Policy":"no-referrer"});
          res.end(fields.error ? "Вход не завершён. Вернитесь в BeChat." : "Вход подтверждён. Вернитесь в BeChat.");
          return;
        }
        const returned = new URLSearchParams({
          ...fields,
          nonce: pending.nonce,
        });
        if (pending.lane === "ios") dest.search = returned.toString();
        else dest.hash = returned.toString();
        redirect(res, dest.href);
      };
      if (params.has("error") || !code || code.length > 8192) {
        finish({ error: "denied" });
        return;
      }
      const referer = params.get("referer");
      if (
        referer &&
        ![cfg.crm, new URL(cfg.crm).hostname, cfg.crm + "/"].includes(referer)
      ) {
        finish({ error: "account" });
        return;
      }
      try {
        const grant = await crmJson(cfg.crm + "/oauth2/access_token", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            client_id: cfg.client,
            client_secret: cfg.clientSecret,
            grant_type: "authorization_code",
            code,
            redirect_uri: cfg.callback,
          }),
        });
        if (!grant.access_token) deny(403, "amoCRM не подтвердила вход");
        const headers = { Authorization: "Bearer " + grant.access_token };
        const info = await crmJson(cfg.crm + "/api/v4/account", { headers });
        if (String(info.id) !== cfg.tenant || !numberId(info.current_user_id)) {
          finish({ error: "account" });
          return;
        }
        const uid = String(info.current_user_id);
        let name;
        try {
          const self = await crmJson(cfg.crm + "/api/v4/users/" + uid, {
            headers,
          });
          if (String(self.id) === uid) name = self.name;
        } catch {}
        principal(uid, name);
        if(pending.lane==="embed") finish({},uid);
        else finish({ ticket: ticket(uid, pending.lane, pending.proof) });
      } catch {
        finish({ error: "access" });
      }
      return;
    }
    if (path === "/auth/exchange" && method === "POST") {
      if (req.headers.origin && req.headers.origin !== cfg.origin)
        deny(403, "Недопустимый источник входа");
      const { ticket: code, verifier, client } = await read(req);
      if (
        !challengeFormat.test(code || "") ||
        !verifierFormat.test(verifier || "") ||
        !["ios", "web", "widget", "embed"].includes(client)
      )
        deny(400, "Неполная попытка входа");
      const token = secret();
      let until = seconds() + 8 * 3600;
      db.exec("BEGIN IMMEDIATE");
      try {
        const row = q(
          "DELETE FROM auth_tickets WHERE hash=? AND proof=? AND lane=? AND until>? RETURNING uid,session_until",
        ).get(digest(code), digest(verifier), client, seconds());
        if (!row) deny(401, "Разрешение истекло. Повторите вход");
        if (row.session_until!==null) {
          until=Math.min(until,row.session_until);
          if(until<=seconds()) deny(401,"Сессия amoCRM истекла");
        }
        const browser=(client==="widget" || client==="embed") ? rememberBrowser(req,res,row.uid) : null;
        q("INSERT INTO auth_sessions(hash,uid,until,browser) VALUES(?,?,?,?)").run(digest(token),row.uid,until,browser);
        db.exec("COMMIT");
      } catch (e) {
        db.exec("ROLLBACK");
        throw e;
      }
      if (client==="widget" || client==="embed") res.appendHeader("Set-Cookie",embedCookie("__Host-bechat-embed",token,Math.max(0,until-seconds())));
      json(res, { token, expiresAt: new Date(until * 1000).toISOString() });
      return;
    }
    deny(404, "Маршрут авторизации не найден");
  }
  return {
    route,
    current,fileLink,fileUser,
    logout: closeSession,
    nameFor,
    firstOwner: () => loginFor(cfg.inbox),
    close: () => clearInterval(timer),
  };
}
