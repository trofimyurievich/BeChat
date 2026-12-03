import { statfsSync } from "node:fs";
import { resolve } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { workbookPreview } from "./workbook.mjs";

// Keep the public probe bounded. Queue scans and conversion belong to the local CLI.
export function storageCheck(db, file) {
  try {
    for (const table of ["chats", "messages", "jobs", "sms_out"])
      db.prepare("SELECT id FROM " + table + " LIMIT 1").get();
    const { bavail, bsize, files, ffree } = statfsSync(file);
    const freeBytes = bavail * bsize;
    return { status: freeBytes > 0 && !(files > 0 && ffree === 0) ? "ok" : "full", freeBytes };
  } catch {
    return { status: "unavailable" };
  }
}

export async function diagnose(db, file, env, now = Date.now()) {
  const storage = storageCheck(db, file);
  if (storage.status !== "ok") return { status: "error", storage };
  const alerts = [];
  if (storage.freeBytes < 256 * 1024 * 1024) alerts.push("disk_low");
  const late = now - 300000;
  const crm = db.prepare(`SELECT count(*) AS pending, count(*) FILTER(WHERE attempt>0) AS retrying,
    count(*) FILTER(WHERE due<=?) AS overdue FROM jobs`).get(late);
  if (crm.pending && !(env.AMO_SCOPE_ID && env.AMO_CHANNEL_SECRET)) alerts.push("crm_disabled");
  if (crm.retrying || crm.overdue) alerts.push("crm_queue");
  const sms = db.prepare(`SELECT count(*) FILTER(WHERE o.phase='queued') AS queued,
    count(*) FILTER(WHERE o.phase='queued' AND o.due<=? AND COALESCE(b.paused,0)=0) AS overdue,
    count(*) FILTER(WHERE o.phase IN ('sending','device-sending') AND o.due<=?) AS inFlightLate,
    count(*) FILTER(WHERE o.phase='unknown') AS unknown
    FROM sms_out o LEFT JOIN sms_batches b ON b.id=o.batch
    WHERE o.phase IN ('queued','sending','device-sending','unknown')`).get(late, late);
  if (sms.overdue || sms.inFlightLate) alerts.push("sms_queue");
  const providers = db.prepare(`SELECT channel,status,count(*) AS accounts FROM direct_accounts
    WHERE status IN ('offline','failed') GROUP BY channel,status ORDER BY channel,status`).all();
  if (providers.length) alerts.push("provider_offline");
  const recent = db.prepare(`SELECT count(*) FILTER(WHERE status='failed') AS failed,
    count(*) FILTER(WHERE status='unknown') AS unknown FROM
    (SELECT json_extract(body,'$.status') AS status, json_extract(body,'$.at') AS at
     FROM messages ORDER BY rowid DESC LIMIT 200) WHERE at>=?`).get(new Date(late).toISOString());
  if (recent.failed || recent.unknown) alerts.push("recent_delivery_errors");
  let workbook = "disabled";
  if (env.BECHAT_WORKBOOK_SOCKET) {
    try {
      await workbookPreview({ id: "diagnostic", name: "probe.csv" },
        async () => Buffer.from("a,b\n1,2\n"));
      workbook = "ok";
    } catch (error) {
      workbook = error.http === 422 ? "invalid" : "unavailable";
    }
    if (workbook !== "ok") alerts.push("workbook");
  }
  return { status: alerts.length ? "warning" : "ok", alerts, storage, crm, sms, providers, recent, workbook };
}

if (import.meta.main) {
  const file = resolve(process.env.BECHAT_DB || "data/bechat.sqlite");
  let db;
  try {
    db = new DatabaseSync(file, { readOnly: true, timeout: 2000 });
    const result = await diagnose(db, file, process.env);
    console.log(JSON.stringify(result));
    process.exitCode = result.status === "ok" ? 0 : result.status === "warning" ? 1 : 2;
  } catch {
    console.error(JSON.stringify({ status: "error", alerts: ["database_unavailable"] }));
    process.exitCode = 2;
  } finally {
    db?.close();
  }
}
