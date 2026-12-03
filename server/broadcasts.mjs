import { randomUUID } from "node:crypto";

function fail(http, message) {
  throw Object.assign(Error(message), { http });
}

// Keep intent and dispatch identity here. Only messages owns delivery status.
// A deleted or merged message must never make a dispatched row eligible again.
export function createBroadcasts(db, transaction) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS broadcasts(
      id TEXT PRIMARY KEY, owner TEXT NOT NULL, text TEXT NOT NULL,
      created INTEGER NOT NULL, finished INTEGER
    );
    CREATE UNIQUE INDEX IF NOT EXISTS broadcast_active ON broadcasts(owner) WHERE finished IS NULL;
    CREATE INDEX IF NOT EXISTS broadcast_history ON broadcasts(owner,finished DESC);
    CREATE TABLE IF NOT EXISTS broadcast_rows(
      id TEXT PRIMARY KEY, batch TEXT NOT NULL REFERENCES broadcasts(id),
      chat TEXT NOT NULL, route TEXT NOT NULL, started INTEGER NOT NULL DEFAULT 0,
      UNIQUE(batch,chat)
    );
  `);
  const q = sql => db.prepare(sql);
  function read(owner, id = "") {
    const batch = id
      ? q("SELECT * FROM broadcasts WHERE owner=? AND id=?").get(owner,id)
      : q("SELECT * FROM broadcasts WHERE owner=? AND finished IS NULL").get(owner);
    if (!batch) return null;
    const rows = q(`SELECT r.id,r.chat,r.route AS account,
        CASE WHEN r.started=0 THEN 'pending'
          ELSE COALESCE(json_extract(m.body,'$.status'),'unknown') END AS status
        FROM broadcast_rows r LEFT JOIN messages m ON m.id=r.id
        WHERE r.batch=? ORDER BY r.rowid`).all(batch.id);
    return { id:batch.id, text:batch.text, created:batch.created, finished:batch.finished, rows };
  }
  function history(owner) {
    return q(`SELECT id,created,(SELECT count(*) FROM broadcast_rows WHERE batch=b.id) AS total
      FROM broadcasts b WHERE owner=? AND finished IS NOT NULL ORDER BY finished DESC LIMIT 20`).all(owner);
  }
  function start(owner, input) {
    const { id, rows } = input || {};
    const text = typeof input?.text === "string" && input.text.trim();
    if (!text || text.length > 4000 || typeof id !== "string" || !/^[\w-]{8,120}$/.test(id)
      || !Array.isArray(rows) || !rows.length || new Set(rows.map(r => r?.chat)).size !== rows.length
      || rows.some(r => typeof r?.chat !== "string" || !r.chat || r.chat.length > 220 ||
        typeof r.account !== "string" || r.account.length > 220))
      fail(400, "Проверьте текст и получателей рассылки");
    return transaction(() => {
      const existing = read(owner);
      if (existing?.id === id && existing.text === text && existing.rows.length === rows.length &&
          existing.rows.every((r,i) => r.chat === rows[i].chat && r.account === rows[i].account)) return existing;
      if (existing || q("SELECT 1 FROM broadcasts WHERE id=?").get(id))
        fail(409, "Откройте рассылку заново и проверьте её состояние");
      q("INSERT INTO broadcasts(id,owner,text,created) VALUES(?,?,?,?)").run(id,owner,text,Date.now());
      const add = q("INSERT INTO broadcast_rows(id,batch,chat,route) VALUES(?,?,?,?)");
      for (const row of rows) add.run("batch-" + randomUUID(),id,row.chat,row.account);
      return read(owner);
    });
  }
  function finish(owner, id) {
    if (typeof id !== "string" || !q(`UPDATE broadcasts SET finished=COALESCE(finished,?)
        WHERE owner=? AND id=?`).run(Date.now(),owner,id).changes)
      fail(409, "Рассылка недоступна. Обновите результаты.");
  }
  function check(owner, chat, input) {
    const row = q(`SELECT r.*,b.text FROM broadcast_rows r JOIN broadcasts b ON b.id=r.batch
      WHERE r.id=? AND b.owner=? AND b.finished IS NULL`).get(input.id,owner);
    const meta = JSON.parse(chat.meta);
    if (!row || row.batch !== input.broadcast || row.chat !== chat.id ||
        row.route !== (meta.accountId || meta.smsRoute || "") || row.text !== input.text ||
        input.side !== "out" || input.file || input.card || input.quote || input.template ||
        input.formats || input.replyTo || input.smsAt || input.smsTTL)
      fail(409, "Данные рассылки изменились. Проверьте получателей и аккаунты.");
    return row;
  }
  // Called inside the message insert transaction, before any provider I/O.
  function claim(id) {
    if (!q(`UPDATE broadcast_rows SET started=1 WHERE id=? AND started=0 AND
        EXISTS(SELECT 1 FROM broadcasts WHERE id=broadcast_rows.batch AND finished IS NULL)`).run(id).changes)
      fail(409, "Отправка уже началась или рассылка закрыта");
  }
  return { read, history, start, finish, check, claim };
}
