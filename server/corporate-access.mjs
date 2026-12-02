import { crmId } from "./deal-access.mjs";

export function corporateAccess(db, accounts, transaction) {
  db.exec(`CREATE TABLE IF NOT EXISTS corporate_channel_grants(
    channel TEXT NOT NULL, uid TEXT NOT NULL, mode TEXT NOT NULL CHECK(mode IN ('send','observe')),
    PRIMARY KEY(channel,uid,mode)
  );`);
  const q = sql => db.prepare(sql);
  const granted = (channel, uid, mode) => !!q(
    "SELECT 1 FROM corporate_channel_grants WHERE channel=? AND uid=? AND mode=?"
  ).get(channel,String(uid),mode);
  const list = (channel, mode) => q(
    "SELECT uid FROM corporate_channel_grants WHERE channel=? AND mode=? ORDER BY uid"
  ).all(channel,mode).map(entry => entry.uid);
  const members = (channel, messenger) => messenger ? accounts.corporateMembers(channel) : list(channel,"send");
  const observers = channel => list(channel,"observe");

  function apply(target, changes, roster) {
    const deny = (http, message) => { throw Object.assign(new Error(message), { http }); };
    if (!Array.isArray(changes) || !changes.length || changes.length > 500)
      deny(400,"Отметьте сотрудников в списке.");
    const roles = new Map((roster || []).map(person => [person.uid,person.eligible]));
    const seen = new Set();
    for (const change of changes) {
      if (!change || typeof change.uid !== "string" || !crmId(change.uid)
        || !["send","observe"].includes(change.mode) || typeof change.enabled !== "boolean"
        || (target.autoSend && change.mode === "send"))
        deny(400,"Проверьте доступы сотрудников.");
      const key = change.uid + ":" + change.mode;
      if (seen.has(key)) deny(400,"Проверьте повторяющиеся отметки.");
      seen.add(key);
      if (change.enabled && !roster) deny(503,"amoCRM не подтвердила список. Повторите позже.");
      if (change.enabled && roles.get(change.uid) !== true) deny(409,"Этот сотрудник отключён или не имеет доступа к amoCRM.");
      if (change.enabled && !target.connected) deny(409,"Сначала подключите общий канал.");
    }

    return transaction(() => {
      const affected = new Set();
      for (const { uid, mode, enabled } of changes) {
        const changed = mode === "send" && target.messenger
          ? accounts.setCorporateMember(target.id,uid,enabled)
          : enabled
            ? q("INSERT OR IGNORE INTO corporate_channel_grants VALUES(?,?,?)").run(target.id,uid,mode).changes
            : q("DELETE FROM corporate_channel_grants WHERE channel=? AND uid=? AND mode=?").run(target.id,uid,mode).changes;
        if (changed) affected.add(uid);
      }
      return [...affected];
    });
  }

  return { apply, granted, members, observers };
}
