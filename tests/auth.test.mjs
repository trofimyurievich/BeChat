import test from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { mkdtempSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { randomBytes, randomUUID, createHash, createHmac } from "node:crypto";
import net from "node:net";
import { DatabaseSync } from "node:sqlite";
import { authConfig } from "../server/auth.mjs";

const crm = "https://lcns.amocrm.ru",
  origin = "https://bechat.onbequick.ru",
  client = randomUUID(),
  appKey = randomBytes(32).toString("hex");
const env = {
  AMO_SUBDOMAIN: "lcns",
  AMO_TENANT_ID: "501",
  AMO_CLIENT_ID: client,
  AMO_CLIENT_SECRET: appKey,
  BECHAT_FOUNDER_ID: "31",
  BECHAT_ADMIN_IDS: "32",
  BECHAT_OBSERVER_IDS: "34",
  BECHAT_ACCOUNT_KEY: randomBytes(32).toString("base64"),
  PUBLIC_ORIGIN: origin,
};
const rand = () => randomBytes(32).toString("base64url"),
  digest = (v) => createHash("sha256").update(v).digest("base64url");
const claims = (uid, extra = {}) => {
  const now = Math.floor(Date.now() / 1000);
  return {
    iss: crm,
    aud: origin,
    client_uuid: client,
    account_id: 501,
    user_id: uid,
    jti: randomUUID(),
    iat: now,
    nbf: now,
    exp: now + 1800,
    ...extra,
  };
};
function jwt(payload) {
  const blob = [{ alg: "HS256", typ: "JWT" }, payload]
    .map((x) => Buffer.from(JSON.stringify(x)).toString("base64url"))
    .join(".");
  return (
    blob + "." + createHmac("sha256", appKey).update(blob).digest("base64url")
  );
}
test("configuration rejects overlapping privileged roles", () =>
  assert.throws(() => authConfig({ ...env, BECHAT_ADMIN_IDS: "31" })));
test("real HTTP server authenticates CRM employees in widget, web and iOS and isolates SMS configuration", async (t) => {
  const dir = mkdtempSync(join(tmpdir(), "bechat-auth-"));
  const probe = net.createServer();
  probe.listen(0, "127.0.0.1");
  await once(probe, "listening");
  const port = probe.address().port;
  await new Promise((done) => probe.close(done));
  const stub = join(dir, "provider.mjs");
  writeFileSync(
    stub,
    `globalThis.fetch=async(url,o={})=>{const u=new URL(url);if(u.origin!=="https://lcns.amocrm.ru")throw Error("Unexpected external destination");if(u.pathname==="/oauth2/access_token"){const v=JSON.parse(o.body);if(v.code!=="crm-code"||v.grant_type!=="authorization_code"||v.redirect_uri!=="https://bechat.onbequick.ru/auth/callback"||v.client_secret!==process.env.AMO_CLIENT_SECRET)return new Response(null,{status:403});return Response.json({access_token:"test-employee",refresh_token:"private-test"})}if(o.headers.Authorization==="Bearer crm-test"){
      const lead={id:999,responsible_user_id:33,_embedded:{contacts:[{id:321}]}};
      const related={...lead,id:998,name:"Связанная сделка"};
      const contact={id:321,_embedded:{leads:[{id:999},{id:998}]},custom_fields_values:[{field_code:"PHONE",values:[{value:"+79990000001"}]}]};
      const users=[31,32,33,34].map(id=>({id,rights:{is_active:true,group_id:1}}));
      const route=u.pathname.slice(8);
      if(route==="tasks"){
        if(u.searchParams.get("filter[entity_type]")!=="leads" || u.searchParams.get("filter[is_completed]")!=="0")
          throw Error("task filters missing");
        const now=Math.floor(Date.now()/1000);
        const item=(id,entity_id,complete_till,extra={})=>({id,entity_id,complete_till,entity_type:"leads",
          is_completed:false,text:"Проверка задачи",...extra});
        const tasks=[item(1,999,now-200),item(1,999,now-200),item(2,998,now-150),item(3,998,now+200),
          item(4,999,now-200,{is_completed:true}),item(5,999,now-200,{entity_type:"contacts"}),item(6,888,now-200)];
        return Response.json({_embedded:{tasks}});
      }
      const data={leads:{_embedded:{leads:[lead,related]}},contacts:{_embedded:{contacts:[contact]}},users:{_embedded:{users}},
        "contacts/321":contact,"leads/999":lead,"leads/456":{id:456,responsible_user_id:33},
        "leads/457":{id:457},"leads/987":{id:987,responsible_user_id:33}};
      return data[route]?Response.json(data[route]):new Response(null,{status:404});
    }
    if(o.headers.Authorization!=="Bearer test-employee")return new Response(null,{status:401});if(u.pathname==="/api/v4/account")return Response.json({id:501,current_user_id:33});if(u.pathname==="/api/v4/users/33")return Response.json({id:33,name:"Тестовый сотрудник"});throw Error("Unknown endpoint")}`,
  );
  const child = spawn(
    process.execPath,
    ["--import", pathToFileURL(stub).href, "server/main.mjs"],
    {
      cwd: new URL("../", import.meta.url),
      env: {
        ...process.env,
        ...env,
        AMO_TOKEN:"crm-test",
        BECHAT_DB: join(dir, "test.db"),
        HOST: "127.0.0.1",
        PORT: String(port),
      },
      stdio: ["ignore", "pipe", "pipe"],
    },
  );
  let diagnostics = "";
  child.stderr.setEncoding("utf8").on("data", chunk => { diagnostics += chunk; });
  t.after(async () => {
    if (child.exitCode === null && child.signalCode === null) {
      child.kill();
      await once(child, "exit");
    }
    rmSync(dir, { recursive: true, force: true });
  });
  await Promise.race([
    once(child.stdout, "data"),
    once(child, "exit").then(() => {
      throw Error("server exited: " + diagnostics);
    }),
  ]);
  const base = "http://127.0.0.1:" + port;
  const req = (path, method = "GET", body, headers = {}) =>
    fetch(base + path, {
      method,
      redirect: "manual",
      headers: { "Content-Type": "application/json", ...headers },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
  const ok = async (...args) => {
    const r = await req(...args);
    const result = await r.json();
    assert.equal(r.status, 200, JSON.stringify(result));
    return result;
  };
  const auth = (token) => ({ Authorization: "Bearer " + token });
  const widget = (uid, proof, custom = claims(uid), src = crm) =>
    req(
      "/auth/widget",
      "POST",
      { challenge: digest(proof) },
      { "X-Auth-Token": jwt(custom), Origin: src },
    );
  const exchange = (ticket, verifier, client) =>
    req("/auth/exchange", "POST", { ticket, verifier, client });
  assert.equal((await ok("/healthz")).version, (await import("../package.json",{with:{type:"json"}})).default.version);
  assert.equal((await req("/api/state")).status, 401);
  assert.equal((await req("/api/deal-timeline?lead=1")).status,401);
  assert.equal((await req("/api/voice-text/file","POST",{})).status,401);
  assert.ok((await ok("/assets/animated-emoji.json")).length>600);
  const emoji=await ok("/assets/emoji-catalogue.json");
  assert.ok(emoji.length>3900 && emoji.some(row=>row[0]==="👩🏽‍💻") && emoji.some(row=>row[0]==="🇷🇺" && row[2]==="флаг: Россия"));
  const html=await (await req("/")).text();
  const build=html.match(/data-build="([a-f0-9]+)"/)?.[1];
  assert.ok(build);
  for(const [path,type] of [["channels/max.png","image/png"],["file-types/docx.svg","image/svg+xml"],["bechat-icon.png","image/png"],["mulish-latin.woff2","font/woff2"],["wallpaper/ocean.webp","image/webp"]]) {
    const url="/assets/"+path+"?build="+build;
    const response=await req(url,"HEAD");
    assert.equal(response.status,200,path);
    assert.ok(response.headers.get("content-type").startsWith(type),path);
    assert.match(response.headers.get("cache-control"),/immutable/);
    const etag=response.headers.get("etag");
    assert.ok(etag);
    assert.equal((await req(url,"GET",undefined,{"If-None-Match":etag})).status,304);
  }
  for(const name of ["voice-player","attachments-menu","composer-media"]){
    assert.ok(html.includes(name+".js?build="));
    assert.equal((await req("/"+name+".js")).status,200);
  }
  assert.notEqual(
    (await req("/api/login", "POST", { login: "admin", password: "anything" }))
      .status,
    200,
  );
  assert.equal(
    (await widget(33, rand(), claims(33, { account_id: 502 }))).status,
    403,
  );
  assert.equal((await widget(33, rand(), claims(33, { exp: 10 }))).status, 401);
  assert.equal(
    (await widget(33, rand(), claims(33), "https://other.amocrm.ru")).status,
    403,
  );
  const accounts = {};
  for (const uid of [31, 32, 33, 34]) {
    const proof = rand(),
      p = claims(uid);
    const issued = await widget(uid, proof, p);
    assert.equal(issued.status, 200);
    const { ticket } = await issued.json();
    assert.equal((await widget(uid, proof, p)).status, 401);
    assert.equal((await exchange(ticket, rand(), "widget")).status, 401);
    assert.equal((await exchange(ticket, proof, "ios")).status, 401);
    const verified = await exchange(ticket, proof, "widget");
    assert.equal(verified.status, 200);
    accounts[uid] = (await verified.json()).token;
    assert.equal((await exchange(ticket, proof, "widget")).status, 401);
    const state = await ok("/api/state", "GET", undefined, auth(accounts[uid]));
    assert.equal(state.profile.crmUserId, String(uid));
    assert.equal(state.profile.founder, uid === 31);
    assert.equal(state.chats.length, 0);
    if (uid !== 31)
      assert.equal(
        (
          await req(
            "/api/sms",
            "POST",
            {
              op: "settings",
              active: "",
              kind: "long",
              transport: "https",
              inbound: true,
            },
            auth(accounts[uid]),
          )
        ).status,
        403,
      );
  }
  const video=Buffer.from("0123456789");
  const uploaded=await fetch(base+"/api/files",{method:"POST",headers:{...auth(accounts[31]),"X-Filename":"sample.mp4"},body:video});
  assert.equal(uploaded.status,200);
  const filePath="/api/files/"+(await uploaded.json()).id;
  const partial=await req(filePath+"?inline=1","GET",undefined,{...auth(accounts[31]),Range:"bytes=2-5"});
  assert.equal(partial.status,206);
  assert.equal(partial.headers.get("Content-Range"),"bytes 2-5/10");
  assert.match(partial.headers.get("Content-Disposition"),/^inline/);
  assert.equal(await partial.text(),"2345");
  assert.equal((await req(filePath,"GET",undefined,{...auth(accounts[31]),Range:"bytes=99-"})).status,416);
  assert.equal((await req(filePath,"GET",undefined,auth(accounts[32]))).status,404);
  assert.equal(
    (
      await req(
        "/api/sms",
        "POST",
        {
          op: "settings",
          active: "",
          kind: "long",
          transport: "https",
          inbound: true,
        },
        auth(accounts[31]),
      )
    ).status,
    200,
  );
  const seed = new DatabaseSync(join(dir, "test.db"));
  const privateChat = randomUUID();
  const privateFile = randomUUID();
  const personalAccount = randomUUID();
  seed.prepare("INSERT INTO direct_accounts(id,owner,channel,status,history,external) VALUES(?,?,?,'offline',1,?)")
    .run(personalAccount, "amo:501:33", "Telegram", "1234");
  seed
    .prepare("INSERT INTO chats VALUES(?,?,?,?,?)")
    .run(
      privateChat,
      "Telegram",
      "test-peer",
      "amo:501:33",
      JSON.stringify({
        name: "Personal chat",
        accountId: personalAccount,
        remotePeer: "123",
      }),
    );
  seed
    .prepare("INSERT INTO files VALUES(?,?,?,?,?,?,?,?)")
    .run(
      privateFile,
      "amo:501:33",
      privateChat,
      "note.txt",
      "text/plain",
      2,
      null,
      Buffer.from("ok"),
    );
  seed.prepare("UPDATE chats SET meta=json_set(meta,'$.phone','+79990000001') WHERE id=?").run(privateChat);
  seed.prepare("INSERT INTO avatars VALUES(?,?,?)").run(privateChat,"photo-v1","cGhvdG8=");
  const insertMessage=seed.prepare("INSERT INTO messages VALUES(?,?,?,?)");
  const days=["2026-11-17T10:15:03.000Z","2026-11-13T13:12:55.000Z"];
  for(let i=0;i<255;i++){
    const id="fixture-"+i;
    insertMessage.run(id,privateChat,null,JSON.stringify({id,side:i===254?"note":"in",at:days[i%2],text:"fixture"}));
  }
  seed.close();
  const privacy=new DatabaseSync(join(dir,"test.db"));
  for (const [id,owner,phone] of [["unlinked","amo:501:33","+79990000002"],["private-corp","bechat:corporate","+79990000003"],["team-deal","bechat:corporate","+79990000001"]]) {
    privacy.prepare("INSERT INTO chats VALUES(?,?,?,?,?)").run(id,"Telegram",id,owner,
      JSON.stringify({name:id,accountId:owner==="bechat:corporate"?"company":personalAccount,phone,leadId:"999",pinned:true}));
    privacy.prepare("INSERT INTO avatars VALUES(?,?,?)").run(id,"v1","cGhvdG8=");
  }
  for(const uid of [31,32,34]) privacy.prepare("INSERT INTO corporate_channel_grants VALUES('company',?,'observe')").run(String(uid));
  privacy.close();
  for (const uid of [31,32,33,34]) {
    const headers=auth(accounts[uid]);
    assert.equal((await req("/api/state?view=direct&active=unlinked","GET",undefined,headers)).status,404);
    assert.equal((await req("/api/state?lead=998","GET",undefined,headers)).status,404);
    for (const query of ["","?view=inbox&q=unlinked","?workspace=mine","?view=direct&active=unlinked&lead=999",
        "?workspace=mine&avatars=unlinked,private-corp",...(uid===33?[]:["?workspace=team"])]) {
      const response=await ok("/api/state"+query,"GET",undefined,headers);
      assert.ok(!(response.chats||response.avatars).some(row=>["unlinked","private-corp"].includes(row.id)));
      if(query==="?workspace=team") assert.deepEqual(response.chats.map(c=>c.id),["team-deal"]);
    }
    for(const path of ["chats/unlinked/search?q=test","chats/private-corp/media?lead=999","avatar/unlinked?lead=999","avatar/private-corp?lead=999"])
      assert.equal((await req("/api/"+path,"GET",undefined,headers)).status,404);
    assert.deepEqual(await ok("/api/contact-match","GET",undefined,headers),{key:null,phone:null});
    assert.deepEqual(await ok("/api/deal-dialogs","GET",undefined,headers),[]);
  }
  assert.equal((await req("/api/chats","POST",{channel:"Telegram",peer:"123"},auth(accounts[33]))).status,403);
  assert.equal((await req("/api/files/"+privateFile+"?lead=999","GET",undefined,auth(accounts[33]))).status,200);
  assert.equal((await req("/api/state?entity=contacts&entityId=321","GET",undefined,auth(accounts[33]))).status,200);
  const proof2=rand(), cachedClaims=claims(33);
  await widget(33,rand(),cachedClaims);
  const resumeData=await ok("/auth/widget","POST",{challenge:digest(proof2),allowResume:true},{"X-Auth-Token":jwt(cachedClaims),Origin:crm});
  const resumeBody={challenge:digest(proof2),assertion:resumeData.ticket};
  assert.equal((await req("/auth/widget-resume","POST",resumeBody,{Origin:origin})).status,401);
  assert.equal((await req("/auth/widget-resume","POST",resumeBody,{Origin:origin,...auth(accounts[31])})).status,403);
  const resumed=await ok("/auth/widget-resume","POST",resumeBody,{Origin:origin,...auth(accounts[33])});
  assert.equal((await exchange(resumed.ticket,proof2,"widget")).status,200);
  const next=await ok("/auth/widget-ticket","POST",{uid:33,challenge:digest(proof2)},{Origin:origin,...auth(accounts[33])});
  assert.equal((await exchange(next.ticket,rand(),"widget")).status,401);
  assert.equal((await exchange(next.ticket,proof2,"widget")).status,200);
  await ok("/api/contact-photos","POST",{lead:"999",contacts:[{id:"321",phones:["8 (999) 000-00-01"]}]},auth(accounts[33]));
  assert.equal((await ok("/api/state?entity=leads&entityId=999","GET",undefined,auth(accounts[33]))).chats[0].id,privateChat);
  assert.equal((await ok("/api/state?entity=leads&entityId=999","GET",undefined,auth(accounts[31]))).chats.some(c=>c.id===privateChat),false);
  const taskState="/api/state?lead=999&view=inbox&active="+privateChat;
  let taskChat;
  for(let tries=0; tries<10; tries++){
    const response=await ok(taskState,"GET",undefined,auth(accounts[33]));
    taskChat=response.chats.find(chat=>chat.id===privateChat);
    if(!taskChat.tasksPending)break;
    await new Promise(resolve=>setTimeout(resolve,30));
  }
  assert.equal(taskChat.overdueCount,2);
  assert.deepEqual(taskChat.overdueByDeal,{"998":1,"999":1});
  assert.deepEqual(taskChat.crmTasks.map(task=>[task.id,task.overdue]),[["1",true],["2",true],["3",false]]);
  assert.equal(taskChat.linkedLeadNames["998"],"Связанная сделка");
  assert.ok(!(await ok(taskState,"GET",undefined,auth(accounts[31]))).chats.some(chat=>chat.id===privateChat));
  const unreadFixture=new DatabaseSync(join(dir,"test.db"));
  const chatMeta=JSON.parse(unreadFixture.prepare("SELECT meta FROM chats WHERE id=?").get(privateChat).meta);
  const unreadMessage=(id,side,at,more={})=>unreadFixture.prepare("INSERT INTO messages VALUES(?,?,NULL,?)").run(
    id,privateChat,JSON.stringify({id,side,at,text:"fixture",...more}));
  unreadFixture.prepare("UPDATE chats SET meta=? WHERE id=?").run(JSON.stringify({...chatMeta,unanswered:2}),privateChat);
  unreadMessage("test-new-1","in","2026-03-01T10:00:00.000Z");
  unreadMessage("test-sent-1","out","2026-03-01T10:01:00.000Z",{status:"sent"});
  unreadMessage("test-history","in","2025-03-01T10:01:00.000Z",{historical:true});
  unreadMessage("test-new-2","in","2026-03-01T10:02:00.000Z");
  const readState=async()=>(await ok(taskState,"GET",undefined,auth(accounts[33]))).chats.find(chat=>chat.id===privateChat);
  assert.equal((await readState()).unread,1);
  const readPath="/api/chats/"+privateChat+"/read?lead=999";
  assert.equal((await req(readPath,"POST",{all:true},auth(accounts[31]))).status,404);
  await ok(readPath,"POST",{message:"test-new-2"},auth(accounts[33]));
  assert.equal((await readState()).unread,0);
  assert.equal((await readState()).unanswered,2);
  unreadMessage("test-history-2","in","2025-04-01T10:01:00.000Z",{historical:true});
  assert.equal((await readState()).unread,0);
  unreadMessage("test-new-3","in","2026-03-01T10:03:00.000Z");
  assert.equal((await readState()).unread,1);
  await ok(readPath,"POST",{message:"test-new-1"},auth(accounts[33]));
  assert.equal((await readState()).unread,1);
  unreadFixture.prepare("DELETE FROM messages WHERE id GLOB 'test-*' AND chat=?").run(privateChat);
  unreadFixture.prepare("DELETE FROM chat_reads WHERE chat=?").run(privateChat);
  unreadFixture.prepare("UPDATE chats SET meta=? WHERE id=?").run(JSON.stringify(chatMeta),privateChat);
  unreadFixture.close();
  const reactionsFixture=new DatabaseSync(join(dir,"test.db"));
  const reactionTarget=reactionsFixture.prepare("SELECT id FROM messages WHERE chat=? ORDER BY rowid DESC LIMIT 1").get(privateChat).id;
  reactionsFixture.prepare("UPDATE messages SET remote=? WHERE id=?").run("480850",reactionTarget);
  reactionsFixture.prepare("INSERT INTO provider_reactions VALUES(?,?,?,?,?)").run(
    privateChat,"480850","snapshot",0,JSON.stringify([{emoji:"👍",count:2}]));
  const reactionView=await ok(taskState,"GET",undefined,auth(accounts[33]));
  assert.deepEqual(reactionView.chats.find(chat=>chat.id===privateChat).messages
    .find(message=>message.id===reactionTarget).providerReactions,[{emoji:"👍",count:2}]);
  reactionsFixture.close();
  const pages=taskState+"&threads="+privateChat+",unlinked";
  const loaded=await ok(pages,"GET",undefined,auth(accounts[33]));
  assert.deepEqual(loaded.chats.map(chat=>chat.id),[privateChat]);
  assert.ok(loaded.chats[0].messages.length>1);
  assert.deepEqual((await ok(pages,"GET",undefined,auth(accounts[31]))).chats,[]);
  assert.equal((await req(taskState+"&threads=a,b,c,d,e,f,g,h,i","GET",undefined,auth(accounts[33]))).status,400);
  const avatars="/api/state?entity=leads&entityId=999&avatars="+privateChat;
  assert.deepEqual((await ok(avatars,"GET",undefined,auth(accounts[33]))).avatars,[{id:privateChat,digest:"photo-v1",jpeg:"cGhvdG8="}]);
  assert.deepEqual((await ok(avatars,"GET",undefined,auth(accounts[31]))).avatars,[]);
  assert.deepEqual((await ok(avatars+"&view=direct&active=other","GET",undefined,auth(accounts[33]))).avatars,[]);
  const fullAvatar="/api/avatar/"+privateChat+"?size=large&entity=leads&entityId=999";
  const savedAvatar=await req(fullAvatar,"GET",undefined,auth(accounts[33]));
  assert.equal(savedAvatar.status,200);
  assert.equal(savedAvatar.headers.get("x-bechat-avatar"),"thumbnail");
  assert.equal(savedAvatar.headers.get("cache-control"),"private, no-store");
  assert.equal(await savedAvatar.text(),"photo");
  assert.equal((await req(fullAvatar,"GET",undefined,auth(accounts[31]))).status,404);
  const page=after=>ok("/api/deal-timeline?lead=999&after="+after,"GET",undefined,auth(accounts[33]));
  const first=await page(0), second=await page(first.next);
  assert.equal(first.items.length,250);
  assert.equal(second.items.length,4);
  assert.equal(second.next,null);
  assert.equal(new Set([...first.items,...second.items].map(m=>m.id)).size,254);
  assert.deepEqual(first.items.slice(0,2).map(m=>m.at),days);
  assert.equal((await ok("/api/deal-timeline?lead=999","GET",undefined,auth(accounts[31]))).items.length,0);
  const identifiers={contacts:[],lead:"987",leadFields:{usernames:["https://t.me/Example_TEST"]}};
  const change=new DatabaseSync(join(dir,"test.db"));
  change.prepare("UPDATE chats SET meta=json_set(meta,'$.username','example_test') WHERE id=?").run(privateChat);
  change.close();
  await ok("/api/contact-photos","POST",identifiers,auth(accounts[33]));
  assert.equal((await ok("/api/deal-timeline?lead=987","GET",undefined,auth(accounts[33]))).items.length,0);
  await ok("/api/contact-photos","POST",{...identifiers,leadFields:{usernames:[]}},auth(accounts[33]));
  assert.equal((await ok("/api/deal-timeline?lead=987","GET",undefined,auth(accounts[33]))).items.length,0);
  const linkChat = uid => req("/api/deal-dialogs", "POST", {chat:privateChat,lead:"456"}, auth(accounts[uid]));
  assert.equal((await linkChat(31)).status, 403);
  assert.equal((await linkChat(33)).status, 403);
  assert.equal((await ok("/api/state?entity=leads&entityId=456","GET",undefined,auth(accounts[33]))).chats.length, 0);
  assert.equal((await ok("/api/state?entity=leads&entityId=457","GET",undefined,auth(accounts[33]))).chats.length, 0);
  assert.equal((await ok("/api/state?entity=leads&entityId=456","GET",undefined,auth(accounts[31]))).chats.length, 0);
  for (const uid of [31, 32, 33, 34]) {
    const view = await ok("/api/state", "GET", undefined, auth(accounts[uid]));
    assert.equal(
      view.chats.some((c) => c.id === privateChat),
      uid === 33,
    );
    assert.equal(
      (
        await req(
          "/api/files/" + privateFile,
          "GET",
          undefined,
          auth(accounts[uid]),
        )
      ).status,
      404,
    );
  }
  {
    const verifier=rand(), nonce=rand();
    const poll=(proof=verifier, source=origin)=>req("/auth/popup-result","POST",{nonce,verifier:proof},{Origin:source});
    const start=await req("/auth/start?"+new URLSearchParams({client:"embed",challenge:digest(verifier),nonce}));
    const authorization=new URL(start.headers.get("location"));
    assert.equal(authorization.searchParams.get("mode"),"post_message");
    assert.equal((await poll()).status,202);
    const callback="/auth/callback?code=crm-code&referer=lcns.amocrm.ru&state="+authorization.searchParams.get("state");
    const headers={Cookie:start.headers.get("set-cookie").split(";")[0]};
    assert.equal((await req(callback)).status,401);
    assert.equal((await req(callback,"GET",undefined,headers)).status,200);
    assert.equal((await poll(verifier,crm)).status,403);
    assert.equal((await poll(rand())).status,202);
    const accepted=await poll();
    assert.equal(accepted.status,200);
    const {ticket}=await accepted.json();
    assert.equal((await poll()).status,202);
    assert.equal((await exchange(ticket,verifier,"web")).status,401);
    const redeemed=await exchange(ticket,verifier,"embed");
    assert.equal(redeemed.status,200);
    assert.match(redeemed.headers.get("set-cookie"),/Partitioned/);
    const {token}=await redeemed.json();
    assert.equal((await ok("/api/state","GET",undefined,auth(token))).profile.crmUserId,"33");
    const remember=redeemed.headers.getSetCookie().find(value=>value.startsWith("__Host-bechat-remember="));
    assert.match(remember,/HttpOnly; SameSite=None; Partitioned/);
    const cookie=remember.split(";")[0];
    const restore=(uid,extra={})=>req("/auth/browser-session","POST",{uid},{Origin:origin,Cookie:cookie,...extra});
    assert.equal((await restore("31")).status,401);
    assert.equal((await restore("33",{Origin:crm})).status,403);
    const fixture=new DatabaseSync(join(dir,"test.db"));
    fixture.prepare("UPDATE auth_sessions SET until=unixepoch()-1 WHERE hash=?")
      .run(createHash("sha256").update(token).digest("base64url"));
    fixture.close();
    assert.equal((await req("/api/state","GET",undefined,auth(token))).status,401);
    assert.equal((await (await restore("33",{...auth(token)})).json()).token,token);
    const fresh=(await (await restore("33")).json()).token;
    assert.notEqual(fresh,token);
    assert.equal((await ok("/api/state","GET",undefined,auth(fresh))).profile.crmUserId,"33");
    const logout=await req("/api/logout","POST",{},auth(fresh));
    assert.equal(logout.status,200);
    assert.match(logout.headers.get("set-cookie"),/Max-Age=0/);
    assert.equal((await restore("33")).status,401);
    assert.equal((await req("/api/state","GET",undefined,auth(token))).status,401);
  }
  for (const lane of ["web", "ios"]) {
    const verifier = rand(),
      nonce = rand(),
      start = await req(
        "/auth/start?" +
          new URLSearchParams({
            client: lane,
            challenge: digest(verifier),
            nonce,
          }),
      );
    assert.equal(start.status, 302);
    const authorization = new URL(start.headers.get("location"));
    assert.equal(authorization.origin, "https://www.amocrm.ru");
    assert.equal(authorization.searchParams.get("client_id"), client);
    const state = authorization.searchParams.get("state"),
      cookie = start.headers.get("set-cookie").split(";")[0],
      callback =
        "/auth/callback?code=crm-code&referer=lcns.amocrm.ru&state=" + state;
    assert.equal((await req(callback)).status, 401);
    const returned = await req(callback, "GET", undefined, { Cookie: cookie });
    assert.equal(returned.status, 302);
    const dest = new URL(returned.headers.get("location"));
    const params =
      lane === "ios"
        ? dest.searchParams
        : new URLSearchParams(dest.hash.slice(1));
    assert.equal(
      lane === "ios" ? dest.protocol : dest.origin,
      lane === "ios" ? "bechat-auth:" : origin,
    );
    assert.equal(params.get("nonce"), nonce);
    assert.ok(params.get("ticket"));
    assert.equal(
      (await req(callback, "GET", undefined, { Cookie: cookie })).status,
      401,
    );
    const verified = await exchange(params.get("ticket"), verifier, lane);
    assert.equal(verified.status, 200);
    const { token } = await verified.json();
    const profile = (await ok("/api/state", "GET", undefined, auth(token)))
      .profile;
    assert.equal(profile.crmUserId, "33");
    assert.equal(profile.name, "Тестовый сотрудник");
    assert.equal(profile.role, "Менеджер");
    await ok("/api/logout", "POST", {}, auth(token));
    assert.equal(
      (await req("/api/state", "GET", undefined, auth(token))).status,
      401,
    );
  }
});
