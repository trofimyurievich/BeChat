import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { randomUUID } from "node:crypto";
import { httpFixture } from "./http-fixture.mjs";
import { setTimeout as delay } from "node:timers/promises";

test("broadcast journal survives a lost response, process death and a second client", {timeout:30000}, async t => {
  const { db, boot, stop, close, login, events } = await httpFixture(undefined,{deals:true});
  t.after(close);
  const manager = await login(33), other = await login(32), observer = await login(34);
  for (const id of ["one","two"]) db.prepare("INSERT INTO chats VALUES(?,?,?,?,?)")
    .run(id,"Telegram",id,"amo:501:33",JSON.stringify({name:id,phone:id==="one"?"+79990000001":"+79990000002"}));
  const plan = (text, chats=["one"]) => ({
    id:randomUUID(), text, rows:chats.map(chat => ({chat,account:""})),
  });
  const send = (api,batch,index=0,status=200,extra={}) => {
    const {chat,id} = batch.rows[index];
    return api("chats/"+chat+"/messages?lead=102",{id,broadcast:batch.id,text:batch.text,side:"out",...extra},status);
  };
  const statuses = async api => (await api()).batch.rows.map(r=>r.status);
  const log = () => readFileSync(events,"utf8").trim().split("\n");
  const input = plan("normal",["one","two"]);
  await observer("broadcasts",input,403);
  await manager("broadcasts",plan("repeat",["one","one"]),400);
  const {batch} = await manager("broadcasts",input);
  assert.deepEqual((await manager("broadcasts",input)).batch,batch);
  await manager("broadcasts",plan("conflict"),409);
  await send(manager,batch,0,409,{text:"changed"});
  await send(other,batch,0,404);
  await manager("chats/one/messages?entity=leads&entityId=101",{
    id:batch.rows[0].id,broadcast:batch.id,text:batch.text,side:"out",
  },404);
  assert.deepEqual(await statuses(manager),["pending","pending"]);
  await send(manager,batch);
  assert.equal((await other()).batch,null);
  assert.equal((await other("broadcasts?id="+batch.id)).batch,null);
  await other("broadcasts/finish",{id:batch.id},409);
  // No request reached the server for row two. Reopen after process restart.
  await stop();
  await boot();
  const secondClient = await login(33);
  assert.deepEqual(await statuses(secondClient),["sent","pending"]);
  // Discard a successful response, then retry the same id concurrently.
  await Promise.all([send(secondClient,batch,1),send(manager,batch,1)]);
  await stop();
  await boot();
  assert.deepEqual(await statuses(manager),["sent","sent"]);
  await send(manager,batch,1);
  assert.deepEqual(log(),["normal:one","normal:two"]);
  await manager("broadcasts/finish",{id:batch.id});
  assert.equal((await secondClient()).history[0].total,2);
  assert.equal((await secondClient("broadcasts?id="+batch.id)).batch.rows[1].status,"sent");
  await send(manager,batch,1,409);
  const wrongAccount = plan("different");
  wrongAccount.rows[0].account = "retired";
  const blocked = (await manager("broadcasts",wrongAccount)).batch;
  // A late retry of a lost finish response cannot close a newer plan.
  await secondClient("broadcasts/finish",{id:batch.id});
  assert.equal((await secondClient()).batch.id,blocked.id);
  await send(manager,blocked,0,409);
  assert.deepEqual(await statuses(manager),["pending"]);
  await manager("broadcasts/finish",{id:blocked.id});
  for (const text of ["lost","malformed","rejected","crash"]) {
    const row = (await manager("broadcasts",plan(text))).batch;
    if (text === "crash") {
      const interrupted = assert.rejects(send(manager,row),/fetch failed|aborted/i);
      for (let n=0;n<100 && !log().includes("crash:one");n++) await delay(20);
      assert.ok(log().includes("crash:one"));
      await stop();
      await interrupted;
      await boot();
    } else await send(manager,row,0,502);
    assert.deepEqual(await statuses(secondClient),[text==="rejected" ? "failed" : "unknown"]);
    await send(secondClient,row,0,409);
    assert.equal(log().filter(x=>x===text+":one").length,1);
    await manager("broadcasts/finish",{id:row.id});
  }
  assert.equal(log().length,6);
  assert.equal(db.prepare("SELECT count(*) n FROM messages").get().n,6);
  assert.equal(db.prepare("PRAGMA integrity_check").get().integrity_check,"ok");
});
