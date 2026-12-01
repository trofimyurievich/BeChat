const statusOrder = { sending: 0, failed: 1, sent: 2, delivered: 3, read: 4 };
const attachments = (message) => message.files?.length ? message.files : message.file ? [message.file] : [];

function mergeMessage(current, duplicate) {
  const first = JSON.parse(current.body), second = JSON.parse(duplicate.body);
  const message = { ...second, ...first, id: current.id };
  if ((!first.text || /^\[Вложение(?: MAX)?\]$/.test(first.text)) && second.text) message.text = second.text;
  if ((statusOrder[second.status] ?? -1) > (statusOrder[first.status] ?? -1)) message.status = second.status;
  const oldFiles = attachments(first), imported = attachments(second);
  const files = Array.from({ length: Math.max(oldFiles.length, imported.length) }, (_, index) => {
    const original = oldFiles[index], other = imported[index];
    if (!original) return other;
    if (!other || original.name === other.name) return original;
    return [original, other];
  }).flat().filter(Boolean).filter((file, index, list) => list.findIndex(item => item.id === file.id) === index);
  if (files.length) { message.files = files; message.file = files[0]; }
  return message;
}

export function restoreMaxChats(db, account) {
  if (account.channel !== "MAX" || !account.external) return [];
  const q = (sql) => db.prepare(sql);
  const old = q("SELECT id FROM direct_accounts WHERE channel='MAX' AND owner=? AND external=? AND status='removed'").all(account.owner, account.external);
  if (!old.length) return [];
  const rows = q(`SELECT rowid, * FROM chats WHERE channel='MAX' AND owner=? AND json_extract(meta,'$.accountId')
    IN (SELECT value FROM json_each(?)) ORDER BY rowid`).all(account.owner, JSON.stringify([account.id, ...old.map(item => item.id)]));
  const byPeer = new Map(), changed = [];
  for (const row of rows) {
    const { remotePeer, accountId } = JSON.parse(row.meta);
    if (typeof remotePeer !== "string" || !remotePeer || row.peer !== accountId + ":" + remotePeer) continue;
    if (!byPeer.has(remotePeer)) byPeer.set(remotePeer, []);
    byPeer.get(remotePeer).push(row);
  }
  for (const [peer, rows] of byPeer) {
    const targetPeer = account.id + ":" + peer;
    const [main, ...duplicates] = rows;
    if (!duplicates.length && main.peer === targetPeer) continue;
    const occupant = q("SELECT id FROM chats WHERE channel='MAX' AND peer=?").get(targetPeer);
    if (occupant && !rows.some(row => row.id === occupant.id)) continue;
    const meta = { ...JSON.parse(main.meta), accountId: account.id };
    for (const row of duplicates) {
      const recentMeta = JSON.parse(row.meta);
      for (const field of ["name", "phone", "userId", "company", "deal", "leadId", "contactId"])
        if (!meta[field] && recentMeta[field]) meta[field] = recentMeta[field];
      if (/^\d+$/.test(meta.name || "") && recentMeta.name) meta.name = recentMeta.name;
      meta.pinned ||= recentMeta.pinned;
      meta.pinMessage ||= recentMeta.pinMessage;
      meta.archived = Boolean(meta.archived && recentMeta.archived);
      meta.unanswered = Math.max(meta.unanswered || 0, recentMeta.unanswered || 0);
      meta.tags = [...new Set([...(meta.tags || []), ...(recentMeta.tags || [])])].slice(0, 30);
      if (recentMeta.tasks?.length) {
        meta.tasks = [...(meta.tasks || []), ...recentMeta.tasks].filter((task, index, list) => list.findIndex(item => item.id === task.id) === index);
      }

      for (const duplicate of q("SELECT * FROM messages WHERE chat=? ORDER BY rowid").all(row.id)) {
        const current = duplicate.remote && q("SELECT * FROM messages WHERE chat=? AND remote=? ORDER BY rowid LIMIT 1").get(main.id, duplicate.remote);
        if (!current) {
          q("UPDATE messages SET chat=? WHERE id=?").run(main.id, duplicate.id);
          continue;
        }
        q("UPDATE messages SET body=? WHERE id=?").run(JSON.stringify(mergeMessage(current, duplicate)), current.id);
        q(`INSERT INTO message_views SELECT ?,login,edited_text,reaction,hidden FROM message_views WHERE message=?
          ON CONFLICT(message,login) DO UPDATE SET edited_text=COALESCE(message_views.edited_text,excluded.edited_text),
          reaction=COALESCE(message_views.reaction,excluded.reaction),hidden=MAX(message_views.hidden,excluded.hidden)`).run(current.id, duplicate.id);
        q("DELETE FROM message_views WHERE message=?").run(duplicate.id);
        q("DELETE FROM messages WHERE id=?").run(duplicate.id);
        if (meta.pinMessage === duplicate.id) meta.pinMessage = current.id;
      }
      q("UPDATE files SET chat=? WHERE chat=?").run(main.id, row.id);
      q("INSERT OR IGNORE INTO crm_chat_links SELECT owner,?,lead,contact FROM crm_chat_links WHERE chat=?").run(main.id, row.id);
      q("DELETE FROM crm_chat_links WHERE chat=?").run(row.id);
      q("INSERT OR REPLACE INTO avatars SELECT ?,digest,jpeg FROM avatars WHERE chat=?").run(main.id, row.id);
      q("DELETE FROM avatars WHERE chat=?").run(row.id);
      q("DELETE FROM chats WHERE id=?").run(row.id);
    }
    for (const { peer: formerPeer } of rows.filter(row => row.peer !== targetPeer)) {
      q(`INSERT INTO read_positions SELECT channel,?,basis,position FROM read_positions WHERE channel='MAX' AND peer=?
        ON CONFLICT(channel,peer,basis) DO UPDATE SET position=MAX(read_positions.position,excluded.position)`).run(targetPeer, formerPeer);
      q("DELETE FROM read_positions WHERE channel='MAX' AND peer=?").run(formerPeer);
      q(`INSERT INTO direct_receipts SELECT channel,?,remote,status FROM direct_receipts WHERE channel='MAX' AND peer=?
        ON CONFLICT(channel,peer,remote) DO UPDATE SET status='read' WHERE excluded.status='read'`).run(targetPeer, formerPeer);
      q("DELETE FROM direct_receipts WHERE channel='MAX' AND peer=?").run(formerPeer);
    }
    q("UPDATE chats SET peer=?,meta=? WHERE id=?").run(targetPeer, JSON.stringify(meta), main.id);
    changed.push(main.id);
  }
  return changed;
}
