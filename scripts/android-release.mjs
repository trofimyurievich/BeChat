import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("../", import.meta.url));
const args = process.argv.slice(2);
const [scanner, keyStore, alias] = args;
if (!scanner || !keyStore || !alias || !process.env.BECHAT_APK_PASSWORD || !process.env.JAVA_HOME || !process.env.ANDROID_HOME)
  throw new Error("Usage: node scripts/android-release.mjs zxing-core-3.5.4.jar release.p12 alias [output.apk] [https://bechat.example] with JAVA_HOME, ANDROID_HOME and BECHAT_APK_PASSWORD");
const jar = resolve(scanner);
if (createHash("sha256").update(readFileSync(jar)).digest("hex") !== "71de5d89341b5fcf5dd89da7f44e84d825d0e084cdf3ec77c9abe26b0f0ceb13")
  throw new Error("Expected ZXing Core 3.5.4 from Maven Central");
const output = resolve(args[3] || join(root,"build","release","BeChat-SMS.apk"));
const origin = new URL(args[4] || "https://bechat.onbequick.ru");
if (origin.protocol !== "https:" || origin.href !== origin.origin + "/") throw new Error("Use an HTTPS origin without a path");
const sdk = resolve(process.env.ANDROID_HOME);
const build = join(sdk,"build-tools","36.0.0");
const platform = join(sdk,"platforms","android-36","android.jar");
const suffix = process.platform === "win32" ? ".exe" : "";
const jdk = executable => join(process.env.JAVA_HOME,"bin",executable + suffix);
const tool = executable => join(build,executable + suffix);
const android = join(root,"android");
const work = mkdtempSync(join(tmpdir(),"bechat-android-"));
function run(bin, ...params) {
  const result = spawnSync(bin,params,{stdio:"inherit",windowsHide:true});
  if (result.status !== 0) throw result.error || new Error(bin + " exited with " + result.status);
}
try {
  const classes = join(work,"classes"), dex = join(work,"dex"), gen = join(work,"gen");
  for (const dir of [classes,dex,gen,dirname(output)]) mkdirSync(dir,{recursive:true});
  const config = join(gen,"BuildConfig.java");
  writeFileSync(config,`package ru.onbequick.bechat.sms; final class BuildConfig { static final String ORIGIN = ${JSON.stringify(origin.origin)}; }\n`);
  const resources = join(work,"compiled.zip"), packageFile = join(work,"package.apk");
  run(tool("aapt2"),"compile","--dir",join(android,"res"),"-o",resources);
  run(tool("aapt2"),"link","--manifest",join(android,"AndroidManifest.xml"),"-I",platform,"--java",gen,"-o",packageFile,resources);
  const files = readdirSync(join(android,"src")).filter(file=>file.endsWith(".java")).map(file=>join(android,"src",file));
  run(jdk("javac"),"-source","8","-target","8","-encoding","UTF-8","-classpath",[platform,jar].join(process.platform==="win32"?";":":"),
    "-d",classes,config,join(gen,"ru","onbequick","bechat","sms","R.java"),...files);
  const code = join(work,"classes.jar");
  run(jdk("jar"),"cf",code,"-C",classes,".");
  run(jdk("java"),"-cp",join(build,"lib","d8.jar"),"com.android.tools.r8.D8","--min-api","26","--lib",platform,"--output",dex,code,jar);
  run(jdk("jar"),"uf",packageFile,"-C",dex,"classes.dex","-C",android,"THIRD-PARTY-NOTICES.txt","-C",android,"LICENSE-ZXing.txt");
  const aligned = join(work,"aligned.apk"), signer = join(build,"lib","apksigner.jar");
  run(tool("zipalign"),"-f","4",packageFile,aligned);
  run(jdk("java"),"-jar",signer,"sign","--ks",resolve(keyStore),"--ks-key-alias",alias,"--ks-pass","env:BECHAT_APK_PASSWORD","--out",output,aligned);
  run(jdk("java"),"-jar",signer,"verify","--print-certs",output);
  console.log(createHash("sha256").update(readFileSync(output)).digest("hex"), output);
} finally {
  // The target is created with a fixed prefix in the operating system's temporary directory above.
  rmSync(work,{force:true,recursive:true});
}
