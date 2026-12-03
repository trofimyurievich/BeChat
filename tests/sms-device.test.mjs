import test from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { createHash, createHmac, randomBytes, randomUUID } from "node:crypto";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import net from "node:net";
import { DatabaseSync } from "node:sqlite";

test("Android SMS is SIM-scoped, deduplicated and read-only for a supervisor with CRM access", async t => {
  const dir = mkdtempSync(join(tmpdir(),"bechat-sms-"));
  const probe = net.createServer().listen(0,"127.0.0.1");
  await once(probe,"listening");
  const port = probe.address().port;
  await new Promise(resolve=>probe.close(resolve));
  const apiKey = randomBytes(32).toString("base64"), adminSecret = randomBytes(32).toString("hex");
  const client = randomUUID(), origin = "https://bechat.onbequick.ru", crm = "https://testcrmsms.amocrm.ru";
  const stub = join(dir,"crm.mjs");
  writeFileSync(stub,`
    globalThis.fetch=async (input,params) => {
      const url = new URL(input);
      if(url.origin !== "${crm}") throw Error("Unexpected destination");
      if(params.headers.Authorization!=="Bearer fixture") return new Response(null,{status:401});
      if(url.pathname==="/api/v4/users") return Response.json({_embedded:{users:[31,32,33,34].map(id=>({
        id,name:"Сотрудник "+id,rights:{is_active:id!==34,is_free:false,group_id:id===31?9:5}
      }))}});
      if(url.pathname==="/api/v4/contacts") return Response.json({_embedded:{contacts:[]}});
      const uid=params.headers["X-Context-User-ID"];
      const card={
        id:100,responsible_user_id:33,name:"Сделка",custom_fields_values:[{field_code:"PHONE",values:[{value:"+79990000001"}]}]
      };
      if(url.pathname==="/api/v4/leads/100" && uid!=="31") return Response.json(card);
      if(url.pathname==="/api/v4/leads" && uid!=="31")return Response.json({_embedded:{leads:[card]}});
      return new Response(null,{status:403});
    };
  `);
  const child = spawn(process.execPath,["--import",pathToFileURL(stub).href,"server/main.mjs"],{
    cwd:new URL("../",import.meta.url),
    env:{ ...process.env, HOST:"127.0.0.1",PORT:String(port),BECHAT_DB:join(dir,"test.db"),AMO_SUBDOMAIN:"testcrmsms",
      AMO_TOKEN:"fixture",AMO_TENANT_ID:"501",AMO_CLIENT_ID:client,AMO_CLIENT_SECRET:apiKey,BECHAT_FOUNDER_ID:"31",
      BECHAT_ADMIN_IDS:"",BECHAT_OBSERVER_IDS:"",BECHAT_INBOX_OWNER_ID:"",BECHAT_LEGACY_LOGINS:"{}",
      BECHAT_ACCOUNT_KEY:randomBytes(32).toString("base64"),PUBLIC_ORIGIN:origin,BECHAT_ANALYTICS_TOKEN:adminSecret,BECHAT_FEEDBACK_BOT_TOKEN:"123:fixture",BECHAT_FEEDBACK_CHAT_ID:"-101" },
    stdio:["ignore","pipe","pipe"],
  });
  t.after(async () => {
    if (child.exitCode === null && child.signalCode === null) {
      child.kill();
      await once(child,"exit");
    }
    rmSync(dir,{recursive:true,force:true});
  });
  let diagnostics = "";
  child.stderr.setEncoding("utf8").on("data",chunk => { diagnostics += chunk; });
  await Promise.race([once(child.stdout,"data"),once(child,"exit").then(()=>{ throw Error(diagnostics); })]);
  function request(path,method="GET",body,headers={}) {
    return fetch("http://127.0.0.1:"+port+path,{method,headers:{ "Content-Type":"application/json",...headers },
      body:body===undefined?undefined:JSON.stringify(body)});
  }
  const ok = async (...args) => {
    const response = await request(...args), result = await response.json();
    assert.equal(response.status,200,JSON.stringify(result));
    return result;
  };
  const bearer = token => ({Authorization:"Bearer "+token});
  const admin = bearer(createHmac("sha256",adminSecret).update("bechat:corporate-channels:v1").digest("hex"));
  const panel = "/internal/corporate-channels";
  async function login(uid) {
    const proof=randomBytes(32).toString("base64url"), now=Math.floor(Date.now()/1000);
    const packed = [{alg:"HS256",typ:"JWT"},{iss:crm,aud:origin,client_uuid:client,account_id:501,user_id:uid,jti:randomUUID(),
      iat:now,nbf:now,exp:now+1800}].map(v=>Buffer.from(JSON.stringify(v)).toString("base64url")).join(".");
    const jwt = packed+"."+createHmac("sha256",apiKey).update(packed).digest("base64url");
    const { ticket } = await ok("/auth/widget","POST",{challenge:createHash("sha256").update(proof).digest("base64url")},
      {"X-Auth-Token":jwt,Origin:crm});
    return bearer((await ok("/auth/exchange","POST",{ticket,verifier:proof,client:"widget"})).token);
  }
  const [unrelated, supervisor, manager] = await Promise.all([31,32,33].map(login));
  const createPairing = async () => {
    const now = Date.now();
    const { sms: { pairing } } = await ok(panel,"POST",{op:"sms",settings:{op:"pair-phone"}},admin);
    assert.match(`bechat-sms:${pairing.code}`,/^bechat-sms:[A-Za-z0-9_-]{43}$/);
    assert.ok(pairing.expires >= now + 600000 && pairing.expires <= Date.now() + 600000);
    return pairing.code;
  };
  assert.equal((await request(panel)).status,404);
  assert.equal((await request("/api/sms","POST",{op:"pair-phone"},manager)).status,403);
  const roster = await ok(panel,"GET",undefined,admin);
  assert.deepEqual(roster.staff.map(s=>s.uid),["31","32","33"]);
  const personalAccess = (uid, enabled) => ({op:"personal-access", changes:[{ uid, mode:"send", enabled }]});
  const personalAccounts = () => ok("/api/accounts","GET",undefined,manager);
  assert.ok((await personalAccounts()).every(account=>account.personalBlocked));
  assert.equal((await request("/api/accounts","POST",{op:"connect",channel:"MAX"},manager)).status,403);
  assert.equal((await request(panel,"POST",personalAccess("34",true),admin)).status,409);
  await ok(panel,"POST",personalAccess("33",true),admin);
  assert.ok((await personalAccounts()).every(account=>!account.personalBlocked));
  await ok(panel,"POST",personalAccess("33",false),admin);
  assert.ok((await personalAccounts()).every(account=>account.personalBlocked));
  const pairBody = { code:await createPairing(),label:"Тестовый Android",credential:randomBytes(32).toString("base64url"),
    sims:[{slot:12,number:"+79990000200"},{slot:11,number:"+79990000100"}] };
  const expiredCode = await createPairing();
  const db = new DatabaseSync(join(dir,"test.db"),{timeout:1000});
  try {
    const digest = createHash("sha256").update(expiredCode).digest("base64url");
    assert.equal(db.prepare("UPDATE sms_pairings SET expires=? WHERE proof=?").run(Date.now()-1,digest).changes,1);
  } finally { db.close(); }
  assert.equal((await request("/sms-device/pair","POST",{...pairBody,code:expiredCode})).status,410);
  assert.equal((await request("/sms-device/pair","POST",{...pairBody,sims:[]})).status,400);
  assert.equal((await request("/sms-device/sync","POST",{slots:[11]})).status,401);
  const phone = await ok("/sms-device/pair","POST",pairBody);
  assert.deepEqual(phone.sims.map(sim=>sim.slot),[11,12]);
  assert.deepEqual(await ok("/sms-device/pair","POST",pairBody),phone);
  assert.equal((await request("/sms-device/pair","POST",{...pairBody,credential:randomBytes(32).toString("base64url")})).status,410);
  const [sim, second] = phone.sims;
  const deviceAuth = bearer(phone.credential);
  const sync = (slots,events=[])=>ok("/sms-device/sync","POST",{slots,events},deviceAuth);
  const conflicting = {code:await createPairing(),credential:randomBytes(32).toString("base64url"),
    sims:[{slot:21,number:"+79990000300"},{slot:22,number:second.number}]};
  assert.equal((await request("/sms-device/pair","POST",conflicting)).status,409);
  assert.equal((await request("/sms-device/sync","POST",{slots:[21]},bearer(conflicting.credential))).status,401);
  const beforeHeartbeat = await ok(panel,"GET",undefined,admin);
  assert.equal(beforeHeartbeat.sms.phones.length,1);
  assert.deepEqual(beforeHeartbeat.sms.simRoutes.map(s=>s.online),[false,false]);
  assert.equal((await ok("/sms-device/pair","POST",{...conflicting,sims:[conflicting.sims[0]]})).sims.length,1);
  const pairedSecondPhone = (await ok(panel,"GET",undefined,admin)).sms.phones[1];
  await ok(panel,"POST",{op:"sms",settings:{op:"disconnect-phone",id:pairedSecondPhone.id}},admin);
  assert.deepEqual(await sync([]),{acknowledged:[],jobs:[]});
  const setAccess = (id,uid,mode,enabled=true)=>({op:"access",accountId:id,changes:[{uid,mode,enabled}]});
  assert.equal((await request(panel,"POST",setAccess(sim.id,"34","send"),admin)).status,409);
  await ok(panel,"POST",{op:"access",accountId:sim.id,changes:[
    {uid:"33",mode:"send",enabled:true},{uid:"32",mode:"observe",enabled:true},
  ]},admin);
  await sync([11]);
  const live = await ok(panel,"GET",undefined,admin);
  assert.deepEqual(live.sms.simRoutes.map(s=>s.online),[true,false,false]);
  assert.equal(live.sms.pairing,undefined);
  assert.ok(!JSON.stringify(live).includes(phone.credential));
  const context = "?lead=100&phone=%2B79990000001";
  const state = user => ok("/api/state"+context,"GET",undefined,user);
  assert.deepEqual((await state(manager)).options.map(a=>a.id),[sim.id]);
  assert.equal((await state(supervisor)).options.length,0);
  const open = (id,user,scope=context) => request("/api/deal-open"+scope,"POST",{accountId:id},user);
  const menu = await ok("/api/deal-channels"+context,"GET",undefined,manager);
  assert.deepEqual(menu.options.map(o=>[o.id,o.writable]),[[sim.id,true]]);
  assert.equal(menu.emptyReason,"");
  assert.deepEqual(menu.contact,{name:"Сделка",phone:"+79990000001"});
  const unavailable = await ok("/api/deal-channels"+context,"GET",undefined,supervisor);
  assert.deepEqual(unavailable.options,[]);
  assert.match(unavailable.emptyReason,/ответственному за сделку/);
  assert.equal((await open(second.id,manager)).status,403);
  assert.equal((await open(sim.id,manager,"?lead=100&phone=%2B79990000005")).status,404);
  const opened = await open(sim.id,manager);
  assert.equal(opened.status,200);
  const { id:chat } = await opened.json();
  assert.equal((await (await open(sim.id,manager)).json()).id,chat);
  await ok(panel,"POST",setAccess(second.id,"33","send"),admin);
  const alternate = await (await open(second.id,manager)).json();
  assert.notEqual(alternate.id,chat);
  const direct = await ok("/api/state"+context+"&view=direct&active="+chat,"GET",undefined,manager);
  assert.deepEqual(direct.chats.map(c=>c.id),[chat]);
  assert.deepEqual(direct.chats[0].messages,[]);
  assert.deepEqual((await ok("/api/state"+context+"&view=direct","GET",undefined,manager)).chats,[]);
  const send = {id:randomUUID(),text:"Подтверждаю встречу завтра."};
  assert.equal((await ok("/api/chats/"+chat+"/messages"+context,"POST",send,manager)).status,"queued");
  assert.equal((await sync([12])).jobs.length,0);
  const queued = await state(manager);
  assert.equal(queued.chats.find(row=>row.id===chat).smsOnline,false);
  const pulled = await sync([11,12]);
  assert.deepEqual(pulled.jobs,[{id:send.id,to:"+79990000001",text:send.text,slot:11,route:sim.id}]);
  const handingOff = await state(manager);
  assert.notEqual(handingOff.revision,queued.revision);
  assert.equal(handingOff.chats.find(row=>row.id===chat).smsOnline,true);
  assert.equal(handingOff.chats.find(row=>row.id===chat).messages[0].status,"sending");
  assert.deepEqual((await sync([11])).jobs,pulled.jobs);
  const statusEvent = (type,id=send.id) => ({type,id,event:randomUUID(),route:sim.id});
  await sync([11],[statusEvent("sent"),statusEvent("delivered")]);
  const delivered = await state(manager);
  assert.notEqual(delivered.revision,handingOff.revision);
  assert.equal(delivered.chats.find(row=>row.id===chat).messages[0].status,"delivered");
  const incoming = {
    type:"incoming",id:"a".repeat(64),event:randomUUID(),route:sim.id,from:"+79990000001",
    text:"Спасибо, буду.",at:Date.now(),
  };
  await sync([11],[incoming,{...incoming,event:randomUUID()},{
    ...incoming,id:"b".repeat(64),event:randomUUID(),from:"+79990000005",text:"Этот номер в сделке отсутствует.",
  }]);
  const view = (await state(supervisor)).chats[0];
  assert.deepEqual(view.messages.map(m=>m.text),[send.text,incoming.text]);
  assert.equal(view.messages[0].status,"delivered");
  assert.equal(view.readOnly,true);
  assert.equal(view.responsibleName,"Сотрудник 33");
  const workspace = (who, scope) => ok("/api/state?workspace="+scope+"&view=inbox","GET",undefined,who);
  const ownState=await workspace(manager,"mine");
  assert.equal(ownState.chats.find(row=>row.id===chat).currentDeal,"100");
  assert.equal(ownState.team,false);
  const team=(await workspace(supervisor,"team")).chats;
  assert.deepEqual(team.map(row=>[row.id,row.readOnly,row.responsibleName]),[[chat,true,"Сотрудник 33"]]);
  assert.equal((await workspace(supervisor,"mine")).chats.length,0);
  assert.equal((await request("/api/state?workspace=team","GET",undefined,manager)).status,403);
  const search="/api/chats/"+chat+"/search"+context+"&q="+encodeURIComponent("ПОДТВЕРЖДАЮ");
  assert.deepEqual(await ok(search,"GET",undefined,supervisor),{count:1,id:send.id,index:0});
  assert.equal((await request(search,"GET",undefined,unrelated)).status,404);
  const report={id:randomUUID(),kind:"bug",body:"Описание ошибки"};
  assert.equal((await request("/api/feedback"+context,"POST",report,manager)).status,202);
  assert.equal((await request("/api/feedback"+context,"POST",report,manager)).status,202);
  assert.equal((await request("/api/feedback","POST",report,manager)).status,409);
  const reports=(await ok("/api/feedback","GET",undefined,manager)).items;
  assert.equal(reports.length,1);
  assert.equal(reports[0].leadName,"Сделка");
  assert.equal((await request("/api/chats/"+chat+"/messages"+context,"POST",{...send,id:randomUUID()},supervisor)).status,403);
  assert.equal((await request("/api/state"+context,"GET",undefined,unrelated)).status,404);
  assert.equal((await ok("/api/state","GET",undefined,supervisor)).chats.length,0);
  assert.deepEqual((await ok("/api/deal-channels"+context,"GET",undefined,supervisor)).channels,["SMS"]);
  const inspected = await (await open(sim.id,supervisor)).json();
  assert.equal(inspected.id,chat);
  assert.equal(inspected.sender.writable,false);
  await ok(panel,"POST",setAccess(sim.id,"32","observe",false),admin);
  assert.equal((await open(sim.id,supervisor)).status,403);
  assert.equal((await state(supervisor)).chats.length,0);
  await ok(panel,"POST",{op:"sms",settings:{op:"disconnect-phone",id:live.sms.phones[0].id}},admin);
  assert.equal((await request("/sms-device/sync","POST",{slots:[11]},deviceAuth)).status,401);
  const renewed = await ok("/sms-device/pair","POST",{...pairBody,code:await createPairing(),credential:randomBytes(32).toString("base64url")});
  assert.deepEqual(renewed.sims.map(s=>s.id),[sim.id,second.id]);
  assert.equal((await state(manager)).chats.find(c=>c.id===chat).messages.length,2);
});
