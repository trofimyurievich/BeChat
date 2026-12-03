import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { once } from "node:events";
import { createServer } from "node:net";
import { cpSync, mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { randomBytes, randomUUID } from "node:crypto";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { pathToFileURL, fileURLToPath } from "node:url";
import { DatabaseSync } from "node:sqlite";
import { setTimeout as delay } from "node:timers/promises";
import { seal, unseal } from "../server/accounts.mjs";

const root = fileURLToPath(new URL("../", import.meta.url));
const old = resolve(process.env.BECHAT_RECOVERY_BASE || root);

function sandbox(t) {
  const dir = mkdtempSync(join(tmpdir(), "bechat-restore-"));
  t.after(() => rmSync(dir, { recursive: true, force: true, maxRetries: 5 }));
  const key = randomBytes(32);
  writeFileSync(join(dir, ".env"), [
    "AMO_TENANT_ID=101", "AMO_CLIENT_ID=" + randomUUID(),
    "AMO_CLIENT_SECRET=" + randomUUID(), "BECHAT_FOUNDER_ID=21",
    "BECHAT_ACCOUNT_KEY=" + key.toString("base64"),
    "PUBLIC_ORIGIN=https://bechat.invalid", "BECHAT_DB=data/bechat.sqlite",
  ].join("\n"));
  return { dir, key };
}

function dbAt(dir) {
  return new DatabaseSync(join(dir, "data", "bechat.sqlite"), { timeout: 1500 });
}

async function boot(dir, code, env = {}) {
  const probe = createServer().listen(0, "127.0.0.1");
  await once(probe, "listening");
  const { port } = probe.address();
  await new Promise(resolve => probe.close(resolve));
  const stub = join(dir, "offline.mjs");
  writeFileSync(stub, `import fs from "node:fs";
    import { syncBuiltinESMExports } from "node:module";
    if (process.env.EMPTY_DISK) {
      fs.statfsSync = () => ({ bsize:4096, bavail:0 });
      syncBuiltinESMExports();
    }
    if (process.env.MANUAL_TICK) {
      const schedule=globalThis.setInterval, tasks=[];
      process.on("message", async () => {
        if (!tasks.length) throw Error("No timer captured");
        for (const task of tasks) await task();
        process.send("done");
      });
      globalThis.setInterval = (fn, ms, ...args) => {
        if (String(ms)!==process.env.MANUAL_TICK) return schedule(fn, ms, ...args);
        tasks.push(() => fn(...args));
        return {unref(){}};
      };
    }
    globalThis.fetch=async(url, options)=>{
      if (String(url)!=="https://amojo.amocrm.ru/test" || options.body!=='{"test":1}') throw Error("Offline");
      fs.appendFileSync("requests.log",process.env.CRM_RESPONSE+"\\n");
      return new Response("{}", {status:Number(process.env.CRM_RESPONSE)});
    };`);
  const child = spawn(process.execPath, [
    "--env-file=.env", "--import", pathToFileURL(stub).href, join(code, "server", "start.mjs"),
  ], {
    cwd: dir, windowsHide: true, stdio: ["ignore", "pipe", "pipe", "ipc"],
    env: { HOST: "127.0.0.1", PORT: String(port), ...env },
  });
  let errors = "";
  child.stderr.on("data", data => { errors += data; });
  const exited = once(child, "exit");
  async function stop() {
    child.kill();
    await exited;
  }
  try {
    await Promise.race([
      once(child.stdout, "data", { signal: AbortSignal.timeout(10000) }),
      exited.then(() => { throw Error("Startup failed: " + errors); }),
    ]);
    async function tick() {
      const done = once(child, "message", { signal: AbortSignal.timeout(5000) });
      child.send("tick");
      await Promise.race([done, exited.then(() => { throw Error("Timer crashed: " + errors); })]);
    }
    return { stop, tick, get: path => fetch("http://127.0.0.1:" + port + path, { signal: AbortSignal.timeout(3000) }) };
  } catch (error) {
    await stop();
    throw error;
  }
}

test("readiness detects missing data table and exhausted disk while process stays live", async t => {
  const { dir } = sandbox(t);
  let app = await boot(dir, root);
  try {
    assert.equal((await app.get("/healthz")).status, 200);
    const db = dbAt(dir);
    try { db.exec("ALTER TABLE chats RENAME TO missing_chats"); }
    finally { db.close(); }
    assert.equal((await app.get("/livez")).status, 200);
    assert.equal((await app.get("/healthz")).status, 503);
  } finally { await app.stop(); }
  app = await boot(dir, root, { EMPTY_DISK: "1" });
  try {
    assert.equal((await app.get("/livez")).status, 200);
    assert.equal((await app.get("/healthz")).status, 503);
  } finally { await app.stop(); }
});

function backupSnapshot(from, to) {
  mkdirSync(to);
  execFileSync("tar", ["-C", join(from, "data"), "-cf", join(to, "data.tar"), "."]);
  cpSync(join(from, ".env"), join(to, ".env"));
}

function restoreSnapshot(from, to) {
  mkdirSync(join(to, "data"), { recursive:true });
  execFileSync("tar", ["-C", join(to, "data"), "-xf", join(from, "data.tar")]);
  cpSync(join(from, ".env"), join(to, ".env"));
}

function verifySnapshot(dir, key) {
  const db = dbAt(dir);
  try {
    assert.equal(db.prepare("PRAGMA integrity_check").get().integrity_check, "ok");
    assert.deepEqual(db.prepare("PRAGMA foreign_key_check").all(), []);
    const messages = db.prepare("SELECT body FROM messages ORDER BY id").all().map(row => JSON.parse(row.body));
    assert.equal(messages[0].text, "Восстановленная переписка");
    assert.equal(messages[0].status, "delivered");
    assert.equal(messages[1].status, "unknown");
    assert.equal(messages[2].status, "scheduled");
    assert.equal(db.prepare("SELECT phase FROM sms_out WHERE id='sms'").get().phase, "queued");
    assert.equal(db.prepare("SELECT attempt FROM jobs WHERE id='sync'").get().attempt, 0);
    assert.equal(unseal(key, db.prepare("SELECT data FROM sms_profiles").get().data).id, "local");
    assert.equal(readFileSync(join(dir, "data", "personal", "marker"), "utf8"), "test");
  } finally { db.close(); }
}

test("cold backup, interrupted send, upgrade, fresh restore and rollback preserve history, key and queues", async t => {
  const { dir, key } = sandbox(t);
  const original = await boot(dir, old);
  let baseVersion;
  try {
    baseVersion = (await (await original.get("/healthz")).json()).version;
    const db = dbAt(dir);
    try {
      db.exec("INSERT INTO chats VALUES('c','SMS','peer','owner','{}')");
      const insert = db.prepare("INSERT INTO messages(id,chat,body) VALUES(?,'c',?)");
      for (const [id, status] of [["history", "delivered"], ["pending", "sending"], ["sms", "scheduled"]])
        insert.run(id, JSON.stringify({ id, status, text: "Восстановленная переписка", at: new Date().toISOString() }));
      db.prepare("INSERT INTO sms_profiles VALUES('local',?)").run(seal(key, { id: "local" }));
      db.prepare("INSERT INTO sms_out(id,route,phone,payload,due,expires,phase) VALUES('sms','local','test','test',?,?,'queued')")
        .run(Date.now() + 3600000, Date.now() + 7200000);
      db.prepare("INSERT INTO jobs(id,path,body,due) VALUES('sync','/test',?,?)").run('{"test":1}', Date.now() + 3600000);
    } finally { db.close(); }
    const personal = join(dir, "data", "personal");
    mkdirSync(personal, { recursive: true });
    writeFileSync(join(personal, "marker"), "test");
  } finally { await original.stop(); }
  const backup = join(dir, "snapshot");
  backupSnapshot(dir, backup);
  const invalid = join(dir, "wrong-key");
  restoreSnapshot(backup, invalid);
  await assert.rejects(async () => {
    const unexpected = await boot(invalid, root, { BECHAT_ACCOUNT_KEY: randomBytes(32).toString("base64") });
    await unexpected.stop();
  }, /Startup failed:.*(?:authenticate|decrypt)/s);
  for (const [action, code] of [["upgrade", root], ["restore", root], ["rollback", old]]) {
    const start = performance.now();
    const target = action === "upgrade" ? dir : join(dir, action);
    if (target !== dir) restoreSnapshot(backup, target);
    const app = await boot(target, code);
    try {
      const health = await (await app.get("/healthz")).json();
      assert.equal(health.status, "ok");
      verifySnapshot(target, key);
      if (action !== "rollback") {
        const db = dbAt(target);
        try {
          assert.equal(db.prepare("SELECT count(*) AS n FROM broadcast_rows").get().n, 0);
          db.exec("INSERT INTO broadcasts(id,owner,text,created) VALUES('test-batch','101:21','test',1)");
          db.exec("INSERT INTO broadcast_rows(id,batch,chat,route,started) VALUES('pending','test-batch','c','local',1)");
        } finally { db.close(); }
      }
      t.diagnostic(baseVersion + " → " + health.version + " " + action + " " + Math.ceil(performance.now() - start) + " ms");
    } finally { await app.stop(); }
    if (action === "upgrade") {
      const backupRC = join(dir, "snapshot-rc"), restoredRC = join(dir, "restored-rc");
      backupSnapshot(target, backupRC);
      restoreSnapshot(backupRC, restoredRC);
      const rc = await boot(restoredRC, root);
      try {
        const db = dbAt(restoredRC);
        try {
          const row = db.prepare(`SELECT started, json_extract(body,'$.status') AS status
            FROM broadcast_rows r JOIN messages m ON r.id=m.id WHERE batch='test-batch'`).get();
          assert.equal(row.started, 1);
          assert.equal(row.status, "unknown");
        } finally { db.close(); }
      } finally { await rc.stop(); }
    }
  }
});

test("amoCRM retry survives a restart, and successful acknowledgement drains the real queue", async t => {
  const { dir } = sandbox(t);
  const crm = { AMO_SCOPE_ID: "stub", AMO_CHANNEL_SECRET: randomUUID() };
  for (const status of [503, 200]) {
    const app = await boot(dir, root, { ...crm, CRM_RESPONSE: String(status) });
    const db = dbAt(dir);
    try {
      if (status === 503) db.prepare("INSERT INTO jobs(id,path,body) VALUES('sync','/test',?)").run('{"test":1}');
      const query = db.prepare("SELECT attempt,due FROM jobs WHERE id='sync'");
      const deadline = Date.now() + 18000;
      while (Date.now() < deadline && query.get()?.attempt === (status === 503 ? 0 : 1)) await delay(50);
      if (status === 503) {
        assert.equal(query.get()?.attempt, 1);
        assert.ok(query.get().due > Date.now());
      } else {
        assert.equal(query.get(), undefined);
        assert.deepEqual(readFileSync(join(dir, "requests.log"), "utf8").trim().split("\n"), ["503", "200"]);
      }
    } finally { db.close(); await app.stop(); }
  }
});

async function cli(dir, env = {}) {
  const child = spawn(process.execPath, [join(root, "server", "diagnostics.mjs")], {
    cwd: dir, env: { BECHAT_DB: join(dir, "data", "bechat.sqlite"), ...env },
    stdio: ["ignore", "pipe", "pipe"], windowsHide: true,
  });
  let result = "";
  child.stdout.on("data", data => { result += data; });
  child.stderr.on("data", data => { result += data; });
  const [code] = await once(child, "close");
  return { code, report: JSON.parse(result) };
}

test("local operator sees degraded queues, provider, failed delivery and missing workbook without message contents", async t => {
  const { dir } = sandbox(t);
  assert.equal((await cli(dir)).code, 2);
  const app = await boot(dir, root);
  await app.stop();
  const normal = await cli(dir);
  assert.equal(normal.code, normal.report.alerts.includes("disk_low") ? 1 : 0);
  assert.equal(normal.report.workbook, "disabled");
  const db = dbAt(dir);
  try {
    const now = Date.now();
    db.exec(`INSERT INTO chats VALUES('chat','SMS','peer','owner','{}');
      INSERT INTO jobs(id,path,body,attempt) VALUES('retry','/test','{}',2);
      INSERT INTO direct_accounts(id,owner,channel,status) VALUES ('hidden-identity','owner','MAX','offline');
      INSERT INTO sms_batches(id,paused) VALUES('paused',1)`);
    const msg = db.prepare("INSERT INTO messages(id,chat,body) VALUES(?,'chat',?)");
    const sms = db.prepare("INSERT INTO sms_out(id,route,phone,payload,due,expires,phase,batch) VALUES(?,'local','hidden-phone','hidden-body',?,?,'queued',?)");
    for (const [id, due, batch] of [["late", now - 600000, null], ["future", now + 360000, null], ["paused", now - 600000, "paused"]]) {
      msg.run(id, JSON.stringify({ id, status:"queued", at:new Date(now).toISOString() }));
      sms.run(id, due, now + 7200000, batch);
    }
    msg.run("unknown", JSON.stringify({ text:"hidden-body", status:"unknown", at:new Date(now).toISOString() }));
    msg.run("failure", JSON.stringify({ text:"hidden-body", status:"failed", at:new Date(now).toISOString() }));
  } finally { db.close(); }
  const { code, report } = await cli(dir, { BECHAT_WORKBOOK_SOCKET: join(dir, "absent.sock") });
  assert.equal(code, 1);
  assert.equal(report.workbook, "unavailable");
  assert.equal(report.sms.queued, 3);
  assert.equal(report.sms.overdue, 1);
  assert.equal(report.crm.retrying, 1);
  assert.equal(report.crm.overdue, 1);
  assert.deepEqual(report.recent, { failed:1, unknown:1 });
  for (const alert of ["crm_disabled","crm_queue","sms_queue","provider_offline","recent_delivery_errors","workbook"])
    assert.ok(report.alerts.includes(alert), alert);
  assert.doesNotMatch(JSON.stringify(report), /hidden-/);
});

test("workbook diagnostics uses a CSV probe and rejects incorrect converter output", async t => {
  const { dir } = sandbox(t);
  const app = await boot(dir, root);
  await app.stop();
  const socket = process.platform === "win32" ? "\\\\.\\pipe\\bechat-" + randomUUID() : join(dir, "converter.sock");
  const { createServer } = await import("node:http");
  const requests = [];
  let output = "bad";
  const server = createServer(async (req, res) => {
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    requests.push([req.method, req.url, Buffer.concat(chunks).toString()]);
    res.writeHead(200, { "content-type":"application/pdf" }).end(output);
  }).listen(socket);
  await once(server, "listening");
  t.after(() => new Promise(resolve => server.close(resolve)));
  const env = { BECHAT_WORKBOOK_SOCKET:socket };
  assert.equal((await cli(dir, env)).report.workbook, "invalid");
  const previous = process.env.BECHAT_WORKBOOK_SOCKET;
  let workbookPreview;
  try {
    process.env.BECHAT_WORKBOOK_SOCKET = socket;
    ({ workbookPreview } = await import("../server/workbook.mjs?recovery-test"));
  } finally {
    if (previous === undefined) delete process.env.BECHAT_WORKBOOK_SOCKET;
    else process.env.BECHAT_WORKBOOK_SOCKET = previous;
  }
  const render = () => workbookPreview({ id:"book", name:"sample.csv" }, async () => Buffer.from("a,b\n1,2\n"));
  await assert.rejects(render(), { http:422 });
  output = "%PDF-1.7\ntruncated";
  await assert.rejects(render(), { http:422 });
  output = "%PDF-1.7\nfixture\n%%EOF\n";
  assert.equal((await cli(dir, env)).report.workbook, "ok");
  assert.equal((await render()).pdf.toString(), output);
  assert.equal((await render()).pdf.toString(), output);
  assert.deepEqual(requests, Array(5).fill(["POST","/csv","a,b\n1,2\n"]));
});

for (const [name, period] of [["CRM",5000],["poll expiry",30000],["session expiry",60000]]) {
  test(name + " timer survives SQLite writer contention and resumes after unlock", async t => {
    const { dir } = sandbox(t);
    const app = await boot(dir, root, {
      MANUAL_TICK:String(period), AMO_SCOPE_ID:"stub", AMO_CHANNEL_SECRET:randomUUID(), CRM_RESPONSE:"200",
    });
    const db = dbAt(dir);
    try {
      db.exec(`INSERT INTO jobs(id,path,body) VALUES('sync','/test','{"test":1}');
        INSERT INTO auth_used VALUES('expired',1);
        INSERT INTO chats VALUES('chat','SMS','peer','owner','{}');
        INSERT INTO messages(id,chat,body) VALUES('poll','chat','{"card":{"kind":"poll","id":"poll"},"at":"2020-01-01T00:00:00Z"}')`);
      db.exec("BEGIN IMMEDIATE");
      try {
        await app.tick();
        assert.equal((await app.get("/livez")).status, 200);
      } finally { db.exec("ROLLBACK"); }
      await app.tick();
      if (name === "CRM") {
        assert.equal(db.prepare("SELECT count(*) AS n FROM jobs").get().n, 0);
        assert.deepEqual(readFileSync(join(dir,"requests.log"),"utf8").trim().split("\n"), ["200"]);
      } else if (name === "session expiry") {
        assert.equal(db.prepare("SELECT count(*) AS n FROM auth_used").get().n, 0);
      } else {
        assert.equal(JSON.parse(db.prepare("SELECT body FROM messages WHERE id='poll'").get().body).expiredPoll, "poll");
      }
    } finally { db.close(); await app.stop(); }
  });
}

test("setup mode remains live but never signals readiness", async t => {
  const { dir } = sandbox(t);
  const app = await boot(dir, root, { AMO_CLIENT_ID:"" });
  try {
    assert.equal((await app.get("/livez")).status, 200);
    const readiness = await app.get("/healthz");
    assert.equal(readiness.status, 503);
    assert.equal((await readiness.json()).status, "setup_required");
  } finally { await app.stop(); }
});

test("SQLite capacity exhaustion rolls back a partial write, existing history survives restart", async t => {
  const { dir } = sandbox(t);
  const app = await boot(dir, root);
  await app.stop();
  const db = dbAt(dir);
  try {
    db.exec("INSERT INTO chats VALUES('c','SMS','peer','owner','{}')");
    db.exec("INSERT INTO messages(id,chat,body) VALUES('saved','c','{}')");
    const pages = db.prepare("PRAGMA page_count").get().page_count;
    db.exec("PRAGMA max_page_count=" + pages);
    assert.throws(() => db.exec(`BEGIN IMMEDIATE;
      INSERT INTO messages(id,chat,body) VALUES('partial','c','{}');
      INSERT INTO files(id,bytes) VALUES('too-large',zeroblob(1048576));
      COMMIT`), { errcode:13 });
    if (db.isTransaction) db.exec("ROLLBACK");
  } finally { db.close(); }
  const recovered = await boot(dir, root);
  try {
    const check = dbAt(dir);
    try {
      assert.deepEqual(check.prepare("SELECT id FROM messages").all().map(m => m.id), ["saved"]);
      assert.equal(check.prepare("SELECT count(*) AS n FROM files").get().n, 0);
      assert.equal(check.prepare("PRAGMA integrity_check").get().integrity_check, "ok");
    } finally { check.close(); }
  } finally { await recovered.stop(); }
});
