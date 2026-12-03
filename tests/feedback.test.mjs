import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { randomUUID } from "node:crypto";
import { setTimeout as delay } from "node:timers/promises";
import { httpFixture } from "./http-fixture.mjs";

test("feedback without a delivery channel stays unavailable",async t=>{
  const {db,close,login}=await httpFixture();
  t.after(close);
  const api=await login(31);
  assert.deepEqual(await api("feedback"),{available:false,items:[]});
  await api("feedback",{id:randomUUID(),kind:"bug",body:"Fixture"},503);
  assert.equal(db.prepare("SELECT count(*) AS total FROM feedback").get().total,0);
});

test("feedback retries acknowledge the same submission without forwarding twice",async t=>{
  const {db,close,login,events}=await httpFixture(undefined,{feedback:true});
  t.after(close);
  const owner=await login(31), other=await login(32);
  assert.equal((await owner("feedback")).available,true);
  const data={id:randomUUID(),kind:"bug",body:"Fixture"};
  await Promise.all([owner("feedback",data,202),owner("feedback",data,202)]);
  await owner("feedback",{...data,body:"Changed"},409);
  await other("feedback",data,409);
  for(let n=0;n<40 && !(await owner("feedback")).items[0].delivered;n++)await delay(50);
  assert.equal((await owner("feedback")).items[0].delivered,1);
  assert.equal(db.prepare("SELECT count(*) AS total FROM feedback").get().total,1);
  assert.equal(readFileSync(events,"utf8").trim(),"feedback forwarded");
});
