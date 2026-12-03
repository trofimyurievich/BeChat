import test from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { DatabaseSync } from "node:sqlite";
import { createSmsService } from "../server/sms.mjs";

function fixture(t) {
  const db = new DatabaseSync(":memory:");
  db.exec("CREATE TABLE messages(id TEXT PRIMARY KEY, body TEXT); CREATE TABLE chats(channel TEXT,peer TEXT)");
  const imports = [], received = [], lookups = [];
  const service = createSmsService(db, {
    getChat() {}, report() {},
    ingest(m) { received.push(m); return true; },
    importSent(m) { imports.push(m.id); },
    put(_,m) { db.prepare("INSERT INTO messages VALUES(?,?)").run(m.id,JSON.stringify(m)); },
    update(m) { db.prepare("UPDATE messages SET body=? WHERE id=?").run(JSON.stringify(m),m.id); },
    async hasCrmPhone(phone) { lookups.push(phone); return null; }
  });
  t.after(()=>{ service.close(); db.close(); });
  const d = service.devices;
  const {code} = d.manage({op:"pair-phone"}).pairing;
  const sims = [{slot:1,number:"+79990000100",name:"Продажи"}];
  const linked = d.pair({code,sims});
  const route = linked.sims[0].id;
  const device = d.authenticate("Bearer "+linked.credential);
  const phone = "+79990000001";
  db.prepare("INSERT INTO chats VALUES('SMS',?)").run(route+":"+phone);
  const enqueue = () => {
    const id = randomUUID();
    service.queue({id:"test",meta:JSON.stringify({smsRoute:route,smsNumber:phone})},{id,text:"Проверка"},{});
    return id;
  };
  const id = enqueue();
  const event = type=>({type,id,route,event:randomUUID()});
  const incoming = (text,from=phone)=>({...event("incoming"),from,text,at:Date.now(),id:randomUUID().replaceAll("-","").repeat(2)});
  const sync = (...events)=>d.sync(device,{slots:[1],events});
  const phase = ()=>db.prepare("SELECT phase FROM sms_out").get().phase;
  return {db,d,linked,code,sims,sync,event,incoming,imports,received,lookups,phase,device,route,enqueue,id};
}

test("a missing handset report does not block the next message and both can be retried", async t => {
  const {db,sync,enqueue,id} = fixture(t);
  assert.equal((await sync()).jobs[0].id,id);
  const next = enqueue();
  assert.equal((await sync()).jobs[0].id,id);
  db.prepare("UPDATE sms_device_attempts SET started=started-10001,last_offered=last_offered-10001 WHERE id=?").run(id);
  assert.equal((await sync()).jobs[0].id,next);
  assert.equal((await sync()).jobs[0].id,id);
  db.prepare("UPDATE sms_device_attempts SET last_offered=last_offered-20000 WHERE id=?").run(next);
  assert.equal((await sync()).jobs[0].id,next);
});

test("SIM labels survive pairing and retry",t=>{
  const {d,linked,code,sims}=fixture(t);
  assert.equal(linked.sims[0].name,"Продажи");
  assert.deepEqual(d.pair({code,sims,credential:linked.credential}),linked);
});

test("only the first successful receipt imports a message",async t=>{
  const {sync,event,imports,phase}=fixture(t);
  await sync();
  const sent=event("sent");
  await sync(sent,sent,event("delivered"),event("sent"));
  assert.equal(phase(),"delivered");
  assert.equal(imports.length,1);
});

test("late success after definitive failure does not import a message",async t=>{
  const {sync,event,imports,phase}=fixture(t);
  await sync();
  await sync(event("failed"),event("sent"));
  assert.equal(phase(),"failed");
  assert.equal(imports.length,0);
});

test("expired handoff is never reissued and still accepts a late receipt",async t=>{
  const {db,sync,event,phase}=fixture(t);
  assert.equal((await sync()).jobs.length,1);
  db.exec("UPDATE sms_out SET expires=0");
  assert.equal((await sync()).jobs.length,0);
  assert.equal(phase(),"unknown");
  await sync(event("delivered"));
  assert.equal(phase(),"delivered");
});

test("STOP in a known chat takes effect even behind a backlog during CRM outage",async t=>{
  const {sync,incoming,received,lookups,phase}=fixture(t);
  await sync();
  const pending=Array.from({length:12},(_,i)=>incoming("Проверка","+799900002"+String(i).padStart(2,"0")));
  const stop=incoming("СТОП");
  const result=await sync(...pending,stop);
  assert.deepEqual(result.acknowledged,[stop.event]);
  assert.equal(received.length,1);
  assert.ok(lookups.length<=5);
  assert.deepEqual(result.jobs,[]);
  assert.equal(phase(),"unknown");
});
test("STOP before first pickup cancels the queue without handing off",async t=>{
  const {sync,incoming,phase}=fixture(t);
  assert.deepEqual((await sync(incoming("stop"))).jobs,[]);
  assert.equal(phase(),"cancelled");
});

test("delivery first, then late and repeated reports preserve the final state",async t=>{
  const {sync,event,phase,imports}=fixture(t);
  await sync();
  await sync(event("delivered"));
  await sync(event("sent"),event("failed"),event("unknown"));
  assert.equal(phase(),"delivered");
  assert.equal(imports.length,1);
});

test("a delayed CRM lookup cannot release a job that expired during sync",async t=>{
  const {db,sync,incoming,phase}=fixture(t);
  await sync();
  const pending = sync(incoming("Вопрос","+79990000055"));
  db.exec("UPDATE sms_out SET expires=0");
  assert.deepEqual((await pending).jobs,[]);
  assert.equal(phase(),"unknown");
});

test("permission loss stops issuing jobs and returning the SIM resumes the same queue",async t=>{
  const {d,device,route,phase}=fixture(t);
  for (const slots of [[],[10],[]]) {
    const reply=await d.sync(device,{slots});
    assert.equal(reply.jobs.length,0);
    assert.equal(d.online(d.route(route)),false);
    assert.equal(phase(),"queued");
  }
  const first=await d.sync(device,{slots:[1]});
  assert.equal(first.jobs.length,1);
  assert.equal(d.online(d.route(route)),true);
  assert.equal((await d.sync(device,{slots:[]})).jobs.length,0);
  assert.deepEqual((await d.sync(device,{slots:[1]})).jobs,first.jobs);
});

test("disconnect during CRM verification cannot relink a SIM or issue another job",async t=>{
  const {d,sync,device,route,incoming,phase}=fixture(t);
  const waiting=sync(incoming("Вопрос","+79990000155"));
  d.manage({op:"disconnect-phone",id:device});
  await assert.rejects(waiting,{http:401});
  assert.equal(d.route(route).device,null);
  assert.equal(phase(),"cancelled");
});

test("losing the pairing response does not create a duplicate when the phone retries", t=>{
  const {d,linked,code,sims}=fixture(t);
  const retry = {code,sims,credential:linked.credential};
  for(let i=0;i<3;i++) assert.deepEqual(d.pair(retry),linked);
  assert.equal(d.routes().length,1);
  assert.equal(d.snapshot().length,1);
});
