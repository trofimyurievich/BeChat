import { createHash, randomBytes, randomUUID } from "node:crypto";

const digest = value => createHash("sha256").update(value).digest("base64url");
const token = () => randomBytes(32).toString("base64url");
const secretFormat = /^[\w-]{43}$/;
const sessionTime = 10 * 60000;
const onlineTime = 30000;
const attemptTime = 120000;
const retryInterval = 15000;
const fail = (http, message) => { throw Object.assign(new Error(message), { http }); };
const slot = value => Number.isInteger(value) && value >= 0 && value <= 2147483647;

export function phoneSms(db, { transaction, normalize, blocked, transition, importSent, incoming, verifyInbound }) {
  const q = sql => db.prepare(sql);
  db.exec(`
    CREATE TABLE IF NOT EXISTS sms_pairings(proof TEXT PRIMARY KEY, expires INTEGER NOT NULL);
    CREATE TABLE IF NOT EXISTS sms_devices(id TEXT PRIMARY KEY, proof TEXT UNIQUE, label TEXT NOT NULL, last_seen INTEGER NOT NULL);
    CREATE TABLE IF NOT EXISTS sms_device_routes(id TEXT PRIMARY KEY, sender TEXT NOT NULL UNIQUE,
      device TEXT REFERENCES sms_devices(id), slot INTEGER NOT NULL, name TEXT NOT NULL, last_seen INTEGER NOT NULL);
    CREATE INDEX IF NOT EXISTS sms_device_slots ON sms_device_routes(device,slot);
    CREATE TABLE IF NOT EXISTS sms_device_attempts(id TEXT PRIMARY KEY REFERENCES sms_out(id), device TEXT NOT NULL, route TEXT NOT NULL, started INTEGER NOT NULL, last_offered INTEGER NOT NULL DEFAULT 0);
    CREATE INDEX IF NOT EXISTS sms_attempts_by_route ON sms_device_attempts(route,started);
  `);
  if (!q("PRAGMA table_info(sms_device_attempts)").all().some(column => column.name === "last_offered"))
    db.exec("ALTER TABLE sms_device_attempts ADD COLUMN last_offered INTEGER NOT NULL DEFAULT 0");
  const routeFields = "id,sender,device,slot,name,last_seen AS lastSeen,'android' AS transport,'long' AS kind,1 AS inbound";
  const route = id => q("SELECT " + routeFields + " FROM sms_device_routes WHERE id=?").get(id);
  const routes = () => q("SELECT " + routeFields + " FROM sms_device_routes ORDER BY rowid").all();

  function snapshot() {
    return q("SELECT id,label,last_seen AS lastSeen FROM sms_devices WHERE proof IS NOT NULL ORDER BY rowid").all();
  }

  function manage(input) {
    if (input.op === "pair-phone") {
      const code = token(), expires = Date.now() + sessionTime;
      transaction(() => {
        q("DELETE FROM sms_pairings WHERE expires<=?").run(Date.now());
        if (q("SELECT count(*) AS n FROM sms_pairings").get().n >= 15) fail(429, "Подождите, пока истечёт один из кодов подключения.");
        q("INSERT INTO sms_pairings VALUES(?,?)").run(digest(code),expires);
      });
      return { pairing: { code, expires } };
    }
    if (input.op === "disconnect-phone") {
      transaction(() => {
        if (!q("UPDATE sms_devices SET proof=NULL WHERE id=? AND proof IS NOT NULL").run(String(input.id || "")).changes)
          fail(404, "Телефон уже отключён.");
        const ids = q("SELECT id FROM sms_device_routes WHERE device=?").all(input.id).map(r=>r.id);
        for (const id of ids) {
          for (const item of q("SELECT id,phase FROM sms_out WHERE route=? AND phase IN ('queued','device-sending')").all(id))
            transition(item.id, item.phase === "queued" ? "cancelled" : "unknown");
        }
        q("UPDATE sms_device_routes SET device=NULL,last_seen=0 WHERE device=?").run(input.id);
      });
      return {};
    }
    fail(400, "Выберите действие с телефоном.");
  }

  function pair(input) {
    if (typeof input.code !== "string" || !secretFormat.test(input.code)) fail(400, "Введите код из настроек BeQuick.");
    if (!Array.isArray(input.sims) || !input.sims.length || input.sims.length > 4)
      fail(400, "Выберите хотя бы одну рабочую SIM.");
    const sims = input.sims.map(sim => {
      if (!slot(sim?.slot)) fail(400, "Проверьте выбранную SIM.");
      return { slot: sim.slot, sender: normalize(sim.number), name: String(sim.name || "").trim().slice(0, 80) };
    });
    if (new Set(sims.map(s=>s.slot)).size !== sims.length || new Set(sims.map(s=>s.sender)).size !== sims.length)
      fail(400, "Укажите отдельный номер для каждой SIM.");
    sims.sort((a,b) => a.slot - b.slot);
    const id = randomUUID(), credential = input.credential === undefined ? token() : input.credential, now = Date.now();
    if (typeof credential !== "string" || !secretFormat.test(credential)) fail(400,"Недействительный ключ телефона.");
    return transaction(() => {
      const current = q("SELECT id FROM sms_devices WHERE proof=?").get(digest(credential));
      if (current) {
        const linked = q("SELECT id,slot,sender AS number,name FROM sms_device_routes WHERE device=? ORDER BY slot").all(current.id);
        if (linked.length !== sims.length || !linked.every(row=>sims.some(sim=>sim.slot===row.slot && sim.sender===row.number)))
          fail(409,"Этот телефон уже подключён с другим набором SIM.");
        return { credential, sims:linked.map(row => ({...row})) };
      }
      if (!q("DELETE FROM sms_pairings WHERE proof=? AND expires>?").run(digest(input.code),now).changes)
        fail(410, "Срок действия кода истёк. Получите новый код в BeQuick.");
      q("INSERT INTO sms_devices VALUES(?,?,?,?)").run(id,digest(credential),String(input.label || "Android").trim().slice(0,80) || "Android",now);
      const ready = [];
      for (const sim of sims) {
        const previous = q("SELECT id,device FROM sms_device_routes WHERE sender=?").get(sim.sender);
        if (previous?.device) fail(409, "Номер уже подключён. Сначала отключите прежний телефон в BeQuick.");
        const channel = previous?.id || randomUUID();
        q(`INSERT INTO sms_device_routes VALUES(?,?,?,?,?,0)
          ON CONFLICT(sender) DO UPDATE SET device=excluded.device,slot=excluded.slot,name=excluded.name`).run(
          channel,sim.sender,id,sim.slot,sim.name || sim.sender);
        ready.push({ id: channel, slot: sim.slot, number: sim.sender, name: sim.name || sim.sender });
      }
      return { credential, sims: ready };
    });
  }

  function sweep() {
    const now = Date.now();
    transaction(() => {
      const overdue = q(`SELECT o.id,o.phase FROM sms_out o JOIN sms_device_routes s ON s.id=o.route
        LEFT JOIN sms_device_attempts a ON a.id=o.id
        WHERE (o.phase='queued' AND o.expires<=?) OR (o.phase='device-sending' AND a.started<=?) LIMIT 100`).all(now,now-attemptTime);
      for (const item of overdue) transition(item.id,item.phase === "queued" ? "expired" : "unknown");
    });
  }

  async function sync(device, input) {
    const ready = new Set((Array.isArray(input.slots) ? input.slots.slice(0,4) : []).filter(slot));
    const events = (Array.isArray(input.events) ? input.events.slice(0,24) : [])
      .filter(item => typeof item?.event === "string" && /^[\da-f-]{36}$/.test(item.event));
    const inbound = events.filter(item=>item.type==="incoming");
    // Limit external lookups only. Local conversations must still process STOP immediately.
    let remaining = 5;
    const reserveLookup = () => remaining-- > 0;
    const routesById = new Map(q("SELECT " + routeFields + " FROM sms_device_routes WHERE device=?").all(device).map(sim=>[sim.id,sim]));
    const verified = new Map(await Promise.all(inbound.map(async item=>{
      const sim = routesById.get(item.route);
      return [item,sim ? await verifyInbound(sim,item,reserveLookup) : false];
    })));
    return transaction(() => {
      const now = Date.now();
      if (!q("SELECT 1 FROM sms_devices WHERE id=? AND proof IS NOT NULL").get(device)) fail(401,"Телефон отключён.");
      q("UPDATE sms_devices SET last_seen=? WHERE id=?").run(now,device);
      const available = q("SELECT id,slot FROM sms_device_routes WHERE device=?").all(device);
      for (const sim of available) q("UPDATE sms_device_routes SET last_seen=? WHERE id=?").run(ready.has(sim.slot) ? now : 0,sim.id);
      const acknowledged = [];
      for (const item of events) {
        if (item.type === "incoming") {
          const sim = available.find(sim => sim.id === item.route);
          const content = verified.get(item);
          if (content == null) continue;
          if (sim && content) incoming(route(sim.id),item,content);
        } else if (["sent","delivered","failed","unknown"].includes(item.type)) {
          const attempt = q(`SELECT o.id,o.phase FROM sms_device_attempts a JOIN sms_out o ON o.id=a.id
            WHERE a.id=? AND a.device=? AND a.route=?`).get(String(item.id || ""),device,String(item.route || ""));
          if (attempt && !(item.type === "unknown" && attempt.phase === "sent")) {
            const changed = transition(attempt.id,item.type);
            if (changed && attempt.phase !== "sent" && ["sent","delivered"].includes(item.type))
              importSent(q("SELECT * FROM messages WHERE id=?").get(attempt.id));
          }
        }
        acknowledged.push(item.event);
      }
      const jobs = [];
      for (const sim of available.filter(sim=>ready.has(sim.slot))) {
        let retry = q(`SELECT o.id,o.phone,o.payload,o.expires,a.last_offered FROM sms_out o JOIN sms_device_attempts a ON a.id=o.id
          WHERE a.device=? AND o.route=? AND o.phase='device-sending' AND a.started>?
          ORDER BY a.last_offered,a.started,o.rowid LIMIT 1`).get(device,sim.id,now-attemptTime);
        if (retry && (retry.expires <= now || blocked(retry.phone))) {
          // Only the handset can confirm an earlier handoff.
          transition(retry.id,"unknown");
          retry = null;
        }
        let item;
        if (!retry || retry.last_offered > now - retryInterval) {
          const count = q("SELECT count(*) AS n,max(started) AS last FROM sms_device_attempts WHERE route=? AND started>?").get(sim.id,now-3600000);
          if (count.n < 30 && (count.last ?? 0) <= now - 10000) {
            item = q(`SELECT o.id,o.phone,o.payload FROM sms_out o LEFT JOIN sms_batches b ON b.id=o.batch
              WHERE o.route=? AND o.phase='queued' AND o.due<=? AND o.expires>? AND COALESCE(b.paused,0)=0 ORDER BY o.due,o.rowid LIMIT 1`).get(sim.id,now,now);
            if (item && blocked(item.phone)) {
              transition(item.id,"cancelled");
              item = null;
            }
          }
        }
        if (item) {
          q("INSERT INTO sms_device_attempts(id,device,route,started,last_offered) VALUES(?,?,?,?,?)").run(item.id,device,sim.id,now,now);
          transition(item.id,"sending",null,"device-sending");
        } else if (retry) {
          item = retry;
          q("UPDATE sms_device_attempts SET last_offered=? WHERE id=?").run(now,item.id);
        }
        if (item) jobs.push({ id:item.id, to:item.phone, text:item.payload, slot:sim.slot, route:sim.id });
      }
      return { acknowledged, jobs };
    });
  }

  function authenticate(authorization) {
    const credential = typeof authorization === "string" && authorization.match(/^Bearer ([\w-]{43})$/)?.[1];
    const device = credential && q("SELECT id FROM sms_devices WHERE proof=?").get(digest(credential));
    if (!device) fail(401, "Телефон не подключён. Получите новый QR-код.");
    return device.id;
  }

  return { pair, manage, authenticate, sync, sweep, route, routes, snapshot, online: route => Boolean(route?.device && route.lastSeen > Date.now() - onlineTime) };
}
