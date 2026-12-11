import assert from "node:assert/strict";
import { createHash, randomBytes, randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";

const db = new DatabaseSync(process.env.BECHAT_DB, {timeout: 2000});
const tenant = process.env.AMO_TENANT_ID;
const owner = process.env.BECHAT_FOUNDER_ID;
const login = uid => "amo:" + tenant + ":" + uid;
function session(uid) {
  const token = randomBytes(32).toString("base64url");
  db.prepare("INSERT INTO amo_staff VALUES(?,?,?)").run(uid, login(uid), "QA " + uid);
  db.prepare("INSERT INTO auth_sessions(hash,uid,until) VALUES(?,?,?)").run(
    createHash("sha256").update(token).digest("base64url"), uid, Math.floor(Date.now()/1000) + 600,
  );
  return "Bearer " + token;
}
const authorized = session(owner);
const other = session("98");
const chat = randomUUID();
const accountId = randomUUID();
db.prepare("INSERT INTO direct_accounts(id,owner,channel,external,status) VALUES(?,?,?,?,?)")
  .run(accountId, login(owner), "Telegram", "compose-workbook-fixture", "failed");
db.prepare("INSERT INTO chats VALUES(?,?,?,?,?)").run(chat, "Telegram", "fixture", login(owner),
  JSON.stringify({name:"QA", phone:"+12025550101", accountId}));
db.close();

const get = (path, options) => fetch("http://127.0.0.1:3010" + path, { signal: AbortSignal.timeout(60000), ...options });
const file = await get("/api/files", {
  method: "POST",
  headers: { Authorization: authorized, "Content-Type": "application/octet-stream", "X-Filename": "Workbook.xlsx" },
  body: readFileSync("/tmp/bechat-qa.xlsx"),
});
assert.equal(file.status, 200);
const { id } = await file.json();
const note = await get("/api/chats/" + chat + "/messages?lead=42", {
  method: "POST",
  headers: { Authorization: authorized, "Content-Type": "application/json" },
  body: JSON.stringify({ id: randomUUID(), side: "note", file: { id } }),
});
assert.equal(note.status, 200, note.ok ? undefined : await note.text());
const url = "/api/workbook/" + id;
assert.equal((await get(url + "?lead=42")).status, 401, "anonymous user");
assert.equal((await get(url, { headers: { Authorization: authorized } })).status, 404, "missing card context");
assert.equal((await get(url + "?lead=42", { headers: { Authorization: other } })).status, 404, "unrelated user");
assert.equal((await get(url + "?lead=43", { headers: { Authorization: authorized } })).status, 404, "different deal");
const preview = await get(url + "?lead=42", { headers: { Authorization: authorized } });
assert.equal(preview.status, 200, preview.ok ? undefined : await preview.text());
assert.equal(preview.headers.get("content-type"), "application/pdf");
const sheets = JSON.parse(Buffer.from(preview.headers.get("x-workbook-sheets"), "base64url"));
assert.equal(sheets.length, 2);
const pdf = Buffer.from(await preview.arrayBuffer());
assert.match(pdf.subarray(0, 5).toString(), /^%PDF-/);
assert.match(pdf.subarray(-1024).toString(), /%%EOF\s*$/);
console.log("Authenticated workbook API rendered both sheets and rejected each unauthorized request.");
