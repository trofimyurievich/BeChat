// Explicit local benchmark. All HTTP targets and databases are created inside httpFixture.
import assert from "node:assert/strict";
import { resolve } from "node:path";
import { readFileSync } from "node:fs";
import { setTimeout as delay } from "node:timers/promises";
import { httpFixture } from "./http-fixture.mjs";

const employees = Array.from({length:8},(_,i)=>101+i), chats = 100, messages = 125;
function seed(db) {
  const addChat = db.prepare("INSERT INTO chats VALUES(?,?,?,?,?)");
  const addMessage = db.prepare("INSERT INTO messages VALUES(?,?,?,?)");
  db.exec("BEGIN IMMEDIATE");
  for (const uid of employees) for (let i=0;i<chats;i++) {
    const id = uid+"-"+i;
    addChat.run(id,"Telegram",id,"amo:501:"+uid,JSON.stringify({
      name:"Контакт "+i, stage:0, tags:[], tasks:[], unanswered:i%3, archived:i%10===0, pinned:i===1,
    }));
    for (let n=0;n<messages;n++) {
      const mid = id+"-"+n;
      addMessage.run(mid,id,mid,JSON.stringify({
        id:mid, at:new Date(Date.UTC(2026,0,1,0,n)).toISOString(), side:n%2 ? "out" : "in",
        text:"Тестовая история "+mid+" · ".repeat(32), status:"read",
      }));
    }
  }
  db.exec("COMMIT");
  db.exec("PRAGMA wal_checkpoint(TRUNCATE)");
}
function stats(samples) {
  const ordered = [...samples].sort((a,b)=>a-b);
  const percentile = p => +ordered[Math.ceil(p*ordered.length)-1].toFixed(2);
  return { n:samples.length, min:percentile(1/samples.length), p50:percentile(.5), p95:percentile(.95), max:percentile(1) };
}
async function measure(root) {
  const { db, close, login, stop, boot, events } = await httpFixture(resolve(root),{crm:true});
  try {
    seed(db);
    const sessions = await Promise.all(employees.map(uid=>login(uid)));
    async function state(user, page) {
      const uid = employees[user], id = uid+"-"+(1+page%3);
      const start = performance.now();
      const result = await sessions[user]("state?view=inbox&limit=100&active="+id);
      const elapsed = performance.now()-start;
      assert.equal(result.selected,id);
      assert.equal(result.profile.crmUserId,String(uid));
      assert.equal(result.chats.length,chats);
      for (const chat of result.chats) {
        assert.ok(chat.id.startsWith(uid+"-"));
        assert.equal(chat.messages.length,chat.id===id ? 100 : 1);
        assert.equal(chat.messages.at(-1).id,chat.id+"-"+(messages-1));
      }
      return elapsed;
    }
    const first = [];
    for (const i of sessions.keys()) first.push(await state(i,0));
    const results = { firstPerEmployee:stats(first) };
    for (const concurrency of [1,8]) {
      const samples = [], start = performance.now();
      await Promise.all(Array.from({length:concurrency}, async (_,i) => {
        for (let n=0;n<64/concurrency;n++) samples.push(await state(i,n));
      }));
      results["state"+concurrency] = {...stats(samples), rps:+(samples.length*1000/(performance.now()-start)).toFixed(2)};
    }
    // Align the phase of the five-second queue worker across builds.
    await stop();
    await boot();
    db.exec(`CREATE TABLE benchmark_jobs(id TEXT PRIMARY KEY, added INTEGER);
      CREATE TRIGGER job_added AFTER INSERT ON jobs BEGIN
        INSERT INTO benchmark_jobs VALUES(NEW.id,round(unixepoch('subsec')*1000));
      END;`);
    const sent = [];
    for (let n=0;n<24;n++) {
      const id = "bench-send-"+n;
      const start = performance.now();
      const reply = await sessions[0]("chats/101-1/messages",{id,side:"out",text:"bench"});
      sent.push(performance.now()-start);
      assert.equal(reply.id,id);
      assert.equal(reply.status,"sent");
    }
    results.localAcknowledgement = stats(sent);
    const deadline = Date.now()+20000;
    const pending = db.prepare("SELECT count(*) AS n FROM jobs");
    while (pending.get().n && Date.now()<deadline) await delay(50);
    assert.equal(pending.get().n,0);
    const jobs = db.prepare("SELECT * FROM benchmark_jobs ORDER BY rowid").all();
    const posts = readFileSync(events,"utf8").trim().split("\n").filter(line=>line.startsWith("crm:"));
    assert.equal(jobs.length,sent.length);
    assert.equal(posts.length,jobs.length);
    results.queueToCRM = stats(posts.map((line,i)=>{
      const [,id,time] = line.split(":");
      assert.equal(id,jobs[i].id);
      return Number(time)-jobs[i].added;
    }));
    return results;
  } finally { await close(); }
}
const roots = process.argv.length>2 ? process.argv.slice(2) : ["."];
console.log(JSON.stringify({node:process.version,users:employees.length,chats,messages,unit:"ms"}));
for (const root of roots) console.log(JSON.stringify({root,...await measure(root)}));
