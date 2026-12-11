import {test} from "node:test";
import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {httpFixture} from "./http-fixture.mjs";

test("Gemini settings validate the key and generation reads only the 50 latest visible messages",async t=>{
  const {db,close,login,events,internalGemini}=await httpFixture(undefined,{deals:true,gemini:true});
  t.after(close);
  assert.equal((await internalGemini("GET",undefined,false)).status,404);
  assert.deepEqual(await (await internalGemini("GET")).json(),{configured:false});
  assert.equal((await internalGemini("PUT",{apiKey:"incorrect-synthetic-key"})).status,422);
  const apiKey="synthetic-gemini-key-for-ci";
  const saved=await internalGemini("PUT",{apiKey});
  assert.equal(saved.status,200);
  assert.deepEqual(await saved.json(),{configured:true});
  assert.ok(!db.prepare("SELECT encrypted FROM gemini_credentials").get().encrypted.includes(apiKey));

  const owner="amo:501:33";
  db.prepare("INSERT INTO chats VALUES(?,?,?,?,?)").run("gemini-qa","Telegram","qa",owner,JSON.stringify({name:"QA",phone:"+79990000001"}));
  const insert=db.prepare("INSERT INTO messages VALUES(?,?,?,?)");
  for(let i=0;i<52;i++){
    insert.run("qa-"+i,"gemini-qa",null,JSON.stringify({
      at:new Date(Date.UTC(2026,11,4,10,i)).toISOString(),side:i%2?"out":"in",status:"sent",text:"Вымышленное сообщение "+i,
    }));
  }
  db.prepare("INSERT INTO message_views(message,login,hidden) VALUES(?,?,1)").run("qa-51",owner);
  const endpoint="chats/gemini-qa/draft-suggestion?lead=102";
  const other=await login(34);
  await other(endpoint,{},403);
  const staff=await login(33);
  await staff("chats/gemini-qa/draft-suggestion",{},404);
  assert.deepEqual(await staff(endpoint,{}),{text:"Есть новости по договору?)"});
  const payload=JSON.parse(readFileSync(events,"utf8").trim());
  assert.equal(payload.history.length,50);
  assert.equal(payload.history[0].text,"Вымышленное сообщение 1");
  assert.equal(payload.history[49].text,"Вымышленное сообщение 50");
  assert.deepEqual(await (await internalGemini("DELETE")).json(),{configured:false});
  await staff(endpoint,{},503);
});
