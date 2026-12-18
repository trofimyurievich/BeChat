import {test} from "node:test";
import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {httpFixture} from "./http-fixture.mjs";

test("Workers AI settings validate the key and generation reads only the 50 latest visible messages",async t=>{
  const {db,close,login,events,internalCloudflare}=await httpFixture(undefined,{deals:true,cloudflare:true});
  t.after(close);
  assert.equal((await internalCloudflare("GET",undefined,false)).status,404);
  assert.deepEqual(await (await internalCloudflare("GET")).json(),{configured:false});
  const accountId = "a".repeat(32);
  assert.equal((await internalCloudflare("PUT",{accountId:"invalid",apiToken:"synthetic-cloudflare-token-for-ci"})).status,400);
  assert.equal((await internalCloudflare("PUT",{accountId,apiToken:"incorrect-synthetic-key"})).status,422);
  const apiToken="synthetic-cloudflare-token-for-ci";
  const saved=await internalCloudflare("PUT",{accountId,apiToken});
  assert.equal(saved.status,200);
  assert.deepEqual(await saved.json(),{configured:true});
  assert.ok(!db.prepare("SELECT encrypted FROM cloudflare_ai_credentials").get().encrypted.includes(apiToken));

  const owner="amo:501:33";
  db.prepare("INSERT INTO chats VALUES(?,?,?,?,?)").run("workers-qa","Telegram","qa",owner,JSON.stringify({name:"QA",phone:"+79990000001"}));
  const insert=db.prepare("INSERT INTO messages VALUES(?,?,?,?)");
  for(let i=0;i<52;i++){
    insert.run("qa-"+i,"workers-qa",null,JSON.stringify({
      at:new Date(Date.UTC(2026,11,4,10,i)).toISOString(),side:i%2?"out":"in",status:"sent",text:"Вымышленное сообщение "+i,
    }));
  }
  db.prepare("INSERT INTO message_views(message,login,hidden) VALUES(?,?,1)").run("qa-51",owner);
  const endpoint="chats/workers-qa/draft-suggestion?lead=102";
  const other=await login(34);
  await other(endpoint,{},403);
  const staff=await login(33);
  await staff("chats/workers-qa/draft-suggestion",{},404);
  assert.deepEqual(await staff(endpoint,{}),{text:"Есть новости по договору?)"});
  const payload=JSON.parse(readFileSync(events,"utf8").trim());
  assert.equal(payload.history.length,50);
  assert.equal(payload.history[0].text,"Вымышленное сообщение 1");
  assert.equal(payload.history[49].text,"Вымышленное сообщение 50");
  const add = (id,side,text) => insert.run(id,"workers-qa",null,JSON.stringify({
    at:"2026-12-04T20:00:00Z",side,text,status:"sent",
  }));
  add("promise","out","По формату экзамена уточняю у юриста. Как ответит, напишу вам.");
  add("ack","in","Ок");
  await staff(endpoint,{},502);
  const attempts = readFileSync(events,"utf8").trim().split("\n").map(line=>JSON.parse(line));
  assert.equal(attempts.length,3);
  assert.deepEqual(attempts[1],attempts[2]);
  add("ack2","in","Хорошо");
  assert.deepEqual(await staff(endpoint,{}),{text:"Напишу вам, как только юрист ответит."});
  add("follow-up","in","Узнаю по договору завтра, напомните мне.");
  assert.deepEqual(await staff(endpoint,{}),{text:"Есть новости по договору?)"});
  insert.run("quota","workers-qa",null,JSON.stringify({at:"2026-12-05T10:00:00Z",side:"in",text:"Проверка квоты"}));
  await staff(endpoint,{},429);
  assert.equal(db.prepare("SELECT COUNT(*) AS n FROM messages").get().n,57);
  assert.deepEqual(await (await internalCloudflare("DELETE")).json(),{configured:false});
  await staff(endpoint,{},503);
});
