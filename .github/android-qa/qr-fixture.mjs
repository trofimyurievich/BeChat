import { spawn, spawnSync } from "node:child_process";
import { createHmac, randomBytes, randomUUID } from "node:crypto";
import { once } from "node:events";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { createServer as httpServer, request } from "node:http";
import { createServer as httpsServer } from "node:https";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath, pathToFileURL } from "node:url";
import { DatabaseSync } from "node:sqlite";

const dir = import.meta.dirname;
const root = fileURLToPath(new URL("../../", import.meta.url));
const onWindows = process.platform === "win32";
const build = onWindows ? join(process.env.LOCALAPPDATA, "BeChatBuild") : dir;
const javaHome = process.env.QA_JAVA_HOME || process.env.JAVA_HOME || (onWindows ? join(build, "jdk-21.0.10+7") : "");
const exe = name => javaHome ? join(javaHome, "bin", name + (onWindows ? ".exe" : "")) : name;
const zxing = process.env.QA_ZXING_JAR || join(build, "zxing-core-3.5.4.jar");
const sslPort = 18791;
const controlPort = 18792;
const origin = "https://10.0.2.2:" + sslPort;
const fakeCRM = "https://bechat-sms-fixture.amocrm.ru";
const fixtureContact = "+15555550199";
const run = (binary, args) => {
  const result = spawnSync(binary, args, { stdio: "pipe", windowsHide: true });
  if (result.status !== 0) throw result.error || new Error(result.stderr.toString());
};
const password = randomBytes(18).toString("hex");
const nonce = randomUUID();
const pfx = join(dir, "bechat-qa-" + nonce + ".p12"), cert = join(dir, "bechat_qa.pem");
run(exe("keytool"), ["-genkeypair", "-alias", "qa", "-keyalg", "RSA", "-keysize", "2048",
  "-validity", "2", "-dname", "CN=BeChat isolated QA", "-ext", "SAN=ip:10.0.2.2,ip:127.0.0.1",
  "-ext", "BC=ca:true", "-ext", "EKU=serverAuth", "-storetype", "PKCS12",
  "-storepass", password, "-keystore", pfx]);
run(exe("keytool"), ["-exportcert", "-rfc", "-alias", "qa", "-storepass", password, "-keystore", pfx, "-file", cert]);

const dbPath = join(dir, "fixture-" + nonce + ".sqlite");
const adminSecret = randomBytes(32).toString("hex");
const adminKey = createHmac("sha256", adminSecret).update("bechat:corporate-channels:v1").digest("hex");
const fakeCRMToken = randomUUID();
const stubPath = join(dir, "fake-amo.mjs");
writeFileSync(stubPath, `
globalThis.fetch = async (input, params) => {
  const url = new URL(input);
  if (url.origin !== ${JSON.stringify(fakeCRM)} || params?.headers?.Authorization !== ${JSON.stringify("Bearer " + fakeCRMToken)}) {
    throw new Error("Non-fixture destination refused");
  }
  if (url.pathname === "/api/v4/users") return Response.json({_embedded:{users:[{id:31,name:"Тестовый учредитель",rights:{is_active:true,is_free:false,group_id:9}}]}});
  if (url.pathname === "/api/v4/contacts") return Response.json({_embedded:{contacts:[{id:51,name:"Тестовый клиент",custom_fields_values:[{field_code:"PHONE",values:[{value:${JSON.stringify(fixtureContact)}}]}]}]}});
  if (url.pathname === "/api/v4/leads") return Response.json({_embedded:{leads:[]}});
  return new Response(null, {status:404});
};
`);
const portProbe = httpServer().listen(0, "127.0.0.1");
await once(portProbe, "listening");
const backendPort = portProbe.address().port;
await new Promise(resolve => portProbe.close(resolve));
const child = spawn(process.execPath, ["--import", pathToFileURL(stubPath).href, "server/main.mjs"], {
  cwd: root,
  env: {
    ...(onWindows ? { SystemRoot: process.env.SystemRoot, Path: process.env.Path, TEMP: process.env.TEMP } :
      { PATH: process.env.PATH, HOME: process.env.HOME, TMPDIR: process.env.TMPDIR }),
    HOST: "127.0.0.1", PORT: String(backendPort), BECHAT_DB: dbPath,
    AMO_SUBDOMAIN: "bechat-sms-fixture", AMO_TOKEN: fakeCRMToken, AMO_TENANT_ID: "501",
    AMO_CLIENT_ID: randomUUID(), AMO_CLIENT_SECRET: randomBytes(32).toString("base64"),
    BECHAT_FOUNDER_ID: "31", BECHAT_ACCOUNT_KEY: randomBytes(32).toString("base64"),
    PUBLIC_ORIGIN: origin, BECHAT_ANALYTICS_TOKEN: adminSecret,
  },
  stdio: ["ignore", "pipe", "pipe"], windowsHide: true,
});
child.stderr.pipe(process.stderr);
child.stdout.pipe(process.stdout);
const close = () => child.kill();
process.on("exit", close);
process.on("SIGINT", () => process.exit());
process.on("SIGTERM", () => process.exit());

const api = (path, body) => fetch("http://127.0.0.1:" + backendPort + path, {
  method: body ? "POST" : "GET",
  headers: { Authorization: "Bearer " + adminKey, "Content-Type": "application/json" },
  body: body && JSON.stringify(body),
});
for (let i = 0; ; ++i) {
  if (await api("/healthz").then(res => res.ok, () => false)) break;
  if (i > 120 || child.exitCode !== null) throw new Error("Fixture backend did not start.");
  await delay(100);
}
const panel = "/internal/corporate-channels";
const qrImage = join(dir, "bechat-qr.png");
const payloadPath = join(dir, "qr-payload.txt");
async function refresh() {
  const response = await api(panel, { op: "sms", settings: { op: "pair-phone" } });
  const { sms } = await response.json();
  if (!response.ok || !/^[A-Za-z0-9_-]{43}$/.test(sms?.pairing?.code || "")) {
    throw new Error("Fixture pairing could not be issued.");
  }
  writeFileSync(payloadPath, "bechat-sms:" + sms.pairing.code);
  run(exe("java"), ["-cp", zxing, join(dir, "WriteQR.java"), payloadPath, qrImage]);
  return { expires: sms.pairing.expires, qr: qrImage };
}
const stats = {};
httpsServer({ pfx: readFileSync(pfx), passphrase: password }, (req, res) => {
  if (!["/sms-device/pair", "/sms-device/sync"].includes(req.url)) {
    res.writeHead(404).end();
    return;
  }
  const upstream = request({ host: "127.0.0.1", port: backendPort, path: req.url, method: req.method,
    headers: req.headers }, response => {
    const key = req.url + " " + response.statusCode;
    if (!stats[key]) console.log("QA request:", key);
    stats[key] = (stats[key] || 0) + 1;
    res.writeHead(response.statusCode, response.headers);
    response.pipe(res);
  });
  upstream.on("error", () => res.writeHead(502).end());
  req.pipe(upstream);
}).listen(sslPort, "127.0.0.1");

httpServer(async (req, res) => {
  try {
    if (req.method === "POST" && req.url === "/refresh") {
      res.setHeader("Content-Type", "application/json");
      res.end(JSON.stringify(await refresh()));
      return;
    }
    if (req.method === "GET" && req.url === "/status") {
      const { sms } = await api(panel).then(r => r.json());
      const db = new DatabaseSync(dbPath, { readOnly: true });
      try {
        const messages = db.prepare("SELECT count(*) AS total FROM messages").get().total;
        const simRoutes = sms.simRoutes.map(({ name, sender, online }) => ({ name, sender, online }));
        res.setHeader("Content-Type", "application/json");
        res.end(JSON.stringify({ simRoutes, messages, stats }));
      } finally { db.close(); }
      return;
    }
    if (req.method === "GET" && req.url === "/qr.png" && existsSync(qrImage)) {
      res.setHeader("Content-Type", "image/png");
      res.end(readFileSync(qrImage));
      return;
    }
    res.writeHead(404).end();
  } catch (error) {
    console.error(error.message);
    res.writeHead(500).end();
  }
}).listen(controlPort, "127.0.0.1");
await refresh();
console.log("QA ready:", origin, "status http://127.0.0.1:" + controlPort + "/status");
