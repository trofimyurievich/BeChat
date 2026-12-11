import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { createServer } from "node:net";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createHash, createHmac, randomBytes, randomUUID } from "node:crypto";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { DatabaseSync } from "node:sqlite";

export async function httpFixture(root = new URL("../",import.meta.url), {deals=false, crm=false, whatsapp=false, feedback=false, gemini=false} = {}) {
  const dir = mkdtempSync(join(tmpdir(),"bechat-batch-"));
  const events = join(dir,"events.log"), stub = join(dir,"provider.mjs");
  writeFileSync(stub,`import { appendFileSync } from "node:fs";
    globalThis.fetch = async (url,options) => {
      if (process.env.BECHAT_GEMINI_TEST_MODE && String(url).startsWith("https://generativelanguage.googleapis.com/v1beta/models/gemini-2.5-flash-lite")) {
        const key = new Headers(options.headers).get("x-goog-api-key");
        if (key !== "synthetic-gemini-key-for-ci") return Response.json({}, {status:403});
        if (!options.method) return Response.json({supportedGenerationMethods:["generateContent"]});
        const data = JSON.parse(options.body);
        const context = JSON.parse(data.contents[0].parts[0].text);
        appendFileSync(process.env.EVENTS, JSON.stringify(context) + "\\n");
        return Response.json({candidates:[{finishReason:"STOP",content:{parts:[{text:"Есть новости по договору?)"}]}}]});
      }
      if (process.env.AMO_TOKEN && String(url)==="https://fixture.amocrm.ru/api/v4/leads/102?with=contacts")
        return Response.json({id:102,responsible_user_id:33,custom_fields_values:[{field_code:"PHONE",values:[{value:"+79990000001"},{value:"+79990000002"}]}]});
      if (process.env.AMO_TOKEN && String(url)==="https://fixture.amocrm.ru/api/v4/leads/101?with=contacts")
        return Response.json({id:101,responsible_user_id:33});
      if (process.env.AMO_SCOPE_ID && String(url)==="https://amojo.amocrm.ru/v2/origin/custom/fixture") {
        const { payload } = JSON.parse(options.body);
        appendFileSync(process.env.EVENTS, "crm:" + payload.msgid + ":" + Date.now() + "\\n");
        return Response.json({});
      }
      if (process.env.BECHAT_FEEDBACK_BOT_TOKEN && String(url)==="https://api.telegram.org/bot123:fixture/sendMessage") {
        appendFileSync(process.env.EVENTS, "feedback forwarded\\n");
        return Response.json({ok:true});
      }
      if (String(url)!=="https://api.telegram.org/botfixture/sendMessage") throw Error("Network disabled");
      const {chat_id,text} = JSON.parse(options.body);
      appendFileSync(process.env.EVENTS, text + ":" + chat_id + "\\n");
      if (text === "crash") return new Promise(() => {});
      if (text === "lost") throw Error("Response lost after acceptance");
      if (text === "malformed") return Response.json({result:{}});
      if (text === "rejected") return Response.json({}, {status:400});
      return Response.json({ok:true,result:{message_id:12}});
    };`);
  const env = {
    BECHAT_DB:join(dir,"fixture.db"), HOST:"127.0.0.1", EVENTS:events,
    AMO_SUBDOMAIN:"fixture", AMO_TENANT_ID:"501", AMO_CLIENT_ID:randomUUID(),
    AMO_CLIENT_SECRET:randomUUID(), BECHAT_FOUNDER_ID:"31", BECHAT_ADMIN_IDS:"32", BECHAT_OBSERVER_IDS:"34",
    BECHAT_ACCOUNT_KEY:randomBytes(32).toString("base64"), PUBLIC_ORIGIN:"https://chat.invalid",
    TG_TOKEN:"fixture", TG_WEBHOOK_SECRET:"fixture",
    ...(gemini ? {BECHAT_GEMINI_TEST_MODE:"1",BECHAT_ANALYTICS_TOKEN:randomUUID()} : {}),
    ...(deals ? {AMO_TOKEN:"fixture"} : {}),
    ...(feedback ? { BECHAT_FEEDBACK_BOT_TOKEN:"123:fixture", BECHAT_FEEDBACK_CHAT_ID:"-101" } : {}),
    ...(whatsapp ? { WA_VERSION:"fixture", WA_TOKEN:"fixture", WA_PHONE_ID:"office",
      WA_VERIFY_TOKEN:"fixture", WA_APP_SECRET:randomUUID() } : {}),
    ...(crm ? {AMO_SCOPE_ID:"fixture",AMO_CHANNEL_SECRET:randomUUID()} : {}),
  };
  let child, base, db;
  async function stop() {
    if (!child || child.exitCode !== null || child.signalCode !== null) return;
    const exited = once(child,"exit");
    child.kill();
    await exited;
  }
  async function close() {
    await stop();
    db?.close();
    rmSync(dir,{recursive:true,force:true,maxRetries:5});
  }
  async function boot() {
    const probe = createServer().listen(0,env.HOST);
    await once(probe,"listening");
    const {port} = probe.address();
    await new Promise(done => probe.close(done));
    base = "http://" + env.HOST + ":" + port;
    child = spawn(process.execPath,["--import",pathToFileURL(stub).href,"server/main.mjs"],{
      cwd:root, windowsHide:true, stdio:["ignore","pipe","pipe"],
      env:{...env, PORT:String(port)},
    });
    let errors = "";
    child.stderr.on("data",chunk => { errors += chunk; });
    await Promise.race([
      once(child.stdout,"data",{signal:AbortSignal.timeout(8000)}),
      once(child,"exit").then(() => { throw Error("Startup failed: " + errors); }),
    ]);
  }
  async function request(path, data, headers, status=200) {
    const response = await fetch(base + path,{
      method:data ? "POST" : "GET", headers:{"Content-Type":"application/json",...headers},
      body:data && JSON.stringify(data), signal:AbortSignal.timeout(5000),
    });
    const result = await response.json();
    assert.equal(response.status,status,result.error);
    return result;
  }
  async function login(uid) {
    const verifier = randomBytes(32).toString("base64url");
    const challenge = createHash("sha256").update(verifier).digest("base64url");
    const now = Math.floor(Date.now()/1000), origin = "https://fixture.amocrm.ru";
    const claims = {
      iss:origin, aud:env.PUBLIC_ORIGIN, client_uuid:env.AMO_CLIENT_ID, account_id:501, user_id:uid,
      jti:randomUUID(), iat:now, nbf:now, exp:now+1800,
    };
    const blob = [{alg:"HS256",typ:"JWT"},claims].map(x=>Buffer.from(JSON.stringify(x)).toString("base64url")).join(".");
    const signature = createHmac("sha256",env.AMO_CLIENT_SECRET).update(blob).digest("base64url");
    const {ticket} = await request("/auth/widget",{challenge},{Origin:origin,"X-Auth-Token":blob+"."+signature});
    const {token} = await request("/auth/exchange",{ticket,verifier,client:"widget"});
    return (path="broadcasts", data, status) => request("/api/"+path,data,{Authorization:"Bearer "+token},status);
  }
  try {
    await boot();
    db = new DatabaseSync(env.BECHAT_DB,{timeout:2000});
    async function receipt(status) {
      const data={entry:[{changes:[{value:{metadata:{phone_number_id:"office"},
        statuses:[{id:"remote",status,recipient_id:"peer"}]}}]}]};
      const signature=createHmac("sha256",env.WA_APP_SECRET).update(JSON.stringify(data)).digest("hex");
      return request("/hooks/whatsapp",data,{"x-hub-signature-256":"sha256="+signature});
    }
    const internalGemini=(method, data, authenticated=true)=>fetch(base+"/internal/gemini",{
      method,headers:{"Content-Type":"application/json",...(authenticated ? {
        Authorization:"Bearer "+createHmac("sha256",env.BECHAT_ANALYTICS_TOKEN).update("bechat:gemini-settings:v1").digest("hex"),
      }: {})},body:data===undefined ? undefined : JSON.stringify(data),signal:AbortSignal.timeout(5000),
    });
    return { db, boot, stop, close, login, events, receipt, internalGemini };
  } catch (error) {
    await close();
    throw error;
  }
}
