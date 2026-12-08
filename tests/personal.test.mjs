import test from "node:test";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { EventEmitter } from "node:events";
import { PassThrough, Writable } from "node:stream";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { randomBytes } from "node:crypto";
import { corporateOwner, createPersonal } from "../server/personal.mjs";

test("pairing, private messages, revocation and shared-account isolation", async (t) => {
  const dir = mkdtempSync(join(tmpdir(), "bechat-personal-"));
  const db = new DatabaseSync(":memory:"),
    events = [],
    processes = [],
    requests = [];
  t.after(() => {
    db.close();
    rmSync(dir, { recursive: true, force: true });
  });
  const env = {
    BECHAT_DB: join(dir, "db"),
    PUBLIC_ORIGIN: "https://bechat.example",
    BECHAT_ACCOUNT_KEY: randomBytes(32).toString("base64"),
    TG_API_ID: "12",
    TG_API_HASH: "sample",
    VK_APP_ID: "123",
  };
  function launch() {
    const child = new EventEmitter();
    child.stdout = new PassThrough();
    child.send = (msg) => child.stdout.write(JSON.stringify(msg) + "\n");
    child.stdin = new Writable({
      write(chunk, enc, done) {
        const req = JSON.parse(chunk);
        requests.push(req);
        child.send({
          type: "result",
          request: req.request,
          value:
            req.op === "resolve"
              ? req.peer
              : req.op === "send"
                ? "remote-reply"
                : req.op === "contact_photo" ? "/9j/2Q==" : true,
        });
        done();
      },
    });
    child.kill = () => {
      child.stdout.end();
      child.emit("close", 0);
    };
    processes.push(child);
    return child;
  }
  const a = createPersonal(db, (e) => events.push(e), { env, launch, checkPeer:async(a,event)=>event.peer==="123" });
  const own = { login: "amo:11" },
    other = { login: "amo:12" };
  await assert.rejects(
    a.connect(own, { channel: "Telegram", token: "not-accepted" }),
  );
  for (const channel of ["Telegram", "WhatsApp", "MAX", "ВКонтакте"]) {
    const list = await a.connect(own, { channel });
    const id = list.find((r) => r.channel === channel).id;
    const child = processes.at(-1);
    child.send({ type: "prompt", mode: "qr", image: "dGVzdA==" });
    assert.equal(
      a.list(other.login).find((r) => r.channel === channel).qr,
      undefined,
    );
    assert.equal(
      a.list(own.login).find((r) => r.channel === channel).status,
      "qr",
    );
    child.send({
      type: "message",
      peer: "123",
      remote: "too-early",
      text: "ignored",
    });
    assert.ok(!events.find((e) => e.remoteId === "too-early"));
    child.send({ type: "ready", identity: "111", label: "My profile" });
    for(const peer of ["123","456"]){
      child.send({type:"deal_check",check:1,peer});
      await new Promise(resolve=>setImmediate(resolve));
      assert.deepEqual(requests.at(-1),{op:"deal_checked",check:1,allowed:peer==="123"});
    }
    if(channel==="Telegram"){
      child.send({type:"typing",peer:"123",active:true});
      assert.equal(events.at(-1).peer,a.pick(own.login,channel)+":123");
      assert.equal(events.at(-1).typing,true);
      child.send({type:"typing",peer:"123",active:false});
      assert.equal(events.at(-1).active,false);
    }
    const replyRemote = {MAX:"9223372036854771234",Telegram:"123456",WhatsApp:"3EB0123456789ABDEF"}[channel];
    child.send({
      type: "message",
      peer: "123",
      remote: "mid-1",
      outgoing: false,
      text: "hello",
      reply: { remote: replyRemote, text: "original", author: "Sender" },
    });
    const msg = events.at(-1);
    assert.equal(msg.accountId, id);
    assert.equal(msg.owner, own.login);
    assert.equal(msg.peer, id + ":123");
    assert.deepEqual(msg.reply, replyRemote
      ? { remote: replyRemote, text: "original", author: "Sender" }
      : undefined);
    assert.equal(a.pick(other.login, channel), null);
    assert.equal(await a.resolvePeer(id, "123"), "123");
    const chat = {
      channel,
      owner: own.login,
      meta: JSON.stringify({ accountId: id, remotePeer: "123" }),
    };
    assert.deepEqual(await a.contactPhoto(chat), Buffer.from([255, 216, 255, 217]));
    assert.equal(requests.at(-1).op,"contact_photo");
    assert.equal(requests.at(-1).peer,"123");
    assert.equal(await a.contactPhoto({ ...chat, owner:other.login }),null);
    const reply = channel==="WhatsApp" ? {id:replyRemote,text:"original",outgoing:false} : replyRemote;
    assert.equal(await a.send(chat, { text: "reply" }, null, reply), "remote-reply");
    assert.equal(requests.at(-1).text, "reply");
    assert.deepEqual(requests.at(-1).replyTo, reply);
    if(replyRemote){
      child.send({type:"message_deleted",peer:"123",remote:replyRemote});
      assert.deepEqual(events.at(-1),{providerDelete:true,channel,owner:own.login,accountId:id,peer:id+":123",remoteId:replyRemote});
    }
    await assert.rejects(
      a.send({ ...chat, owner: other.login }, { text: "deny" }, null),
    );
    await assert.rejects(a.remove(other.login, id));
    await a.connect(other, { channel });
    const duplicate = processes.at(-1);
    duplicate.send({ type: "ready", identity: "111", label: "Duplicate" });
    await Promise.resolve();
    assert.equal(a.pick(other.login, channel), null);
    assert.equal(a.pick(own.login, channel), id);
    await a.remove(own.login, id);
    assert.equal(a.pick(own.login, channel), null);
    assert.equal(
      a.list(own.login).find((r) => r.channel === channel).status,
      "new",
    );
  }
  await a.connect({ login: corporateOwner }, { channel:"MAX" });
  processes.at(-1).send({ type:"ready", identity:"113", label:"Corporate" });
  const account = a.pick(corporateOwner, "MAX");
  await a.connect(own,{channel:"MAX"});
  const personal=processes.at(-1);
  personal.send({type:"ready",identity:"114",label:"Personal"});
  const second=a.pick(own.login,"MAX");
  assert.equal((await a.profile(own.login,"MAX",second)).name,"Personal");
  assert.equal((await a.profile(corporateOwner,"MAX",account)).name,"Corporate");
  await assert.rejects(a.profile(own.login,"MAX",account));
  t.mock.timers.enable({apis:["setTimeout"]});
  personal.kill();
  assert.equal(a.list(own.login).find(r=>r.channel==="MAX").status,"offline");
  t.mock.timers.tick(2000);
  const resumed=processes.at(-1);
  assert.notEqual(resumed,personal);
  resumed.send({type:"ready",identity:"114",label:"Personal"});
  assert.equal(a.pick(own.login,"MAX"),second);
  resumed.send({type:"revoked"});
  t.mock.timers.tick(61000);
  assert.equal(processes.at(-1),resumed);
  assert.equal(a.pick(own.login,"MAX"),null);
  assert.equal(a.setCorporateMember(account, "21", true), true);
  assert.equal(a.setCorporateMember(account, "22", true), true);
  assert.equal(a.setCorporateMember(account, "21", true), false);
  assert.equal(a.setCorporateMember(account, "21", false), true);
  assert.deepEqual(a.corporateMembers(account), ["22"]);
  assert.equal(a.choices({ login:"amo:21", uid:"21" }, true).length, 0);
  assert.equal(a.choices({ login:"amo:22", uid:"22" }, false).length, 0);
  assert.equal(a.choices({ login:"amo:22", uid:"22" }, true)[0].id, account);
});
