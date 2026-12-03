import { randomUUID } from "node:crypto";
import { DatabaseSync } from "node:sqlite";
import { createSmsService } from "../server/sms.mjs";

export function fixture(t) {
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
