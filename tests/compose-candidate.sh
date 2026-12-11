#!/usr/bin/env bash
set -euo pipefail

candidate=$(pwd)
if [[ -f "$candidate/.env" ]]; then
  echo "Use a clean release directory without .env" >&2
  exit 1
fi
workspace=$(mktemp -d)
first="bechat-check-${GITHUB_RUN_ID:-local}-$$"
second="$first-restore"

# Use the packaged files in separate, temporary build contexts.
mkdir -p "$workspace/first" "$workspace/restore"
cp -R "$candidate"/. "$workspace/first/"
cp -R "$candidate"/. "$workspace/restore/"
cat > "$workspace/isolated.yaml" <<'YAML'
services:
  app:
    ports: !reset []
    environment:
      NODE_OPTIONS: --import=/qa/compose-amo-fixture.mjs
    volumes:
      - ./tests/compose-amo-fixture.mjs:/qa/compose-amo-fixture.mjs:ro
networks:
  default:
    internal: true
YAML

stack() {
  local lane=$1
  shift
  local project=$first
  if [[ $lane == restore ]]; then project=$second; fi
  docker compose -p "$project" --project-directory "$workspace/$lane" \
    -f "$workspace/$lane/compose.yaml" -f "$workspace/isolated.yaml" "$@"
}
cleanup() {
  stack restore down --volumes --remove-orphans || true
  stack first down --volumes --remove-orphans || true
  rm -rf -- "$workspace"
}
trap cleanup EXIT

umask 077
cat > "$workspace/first/.env" <<'ENV'
PUBLIC_ORIGIN=https://bechat.invalid
AMO_SUBDOMAIN=fixture
AMO_TENANT_ID=101
AMO_CLIENT_ID=00000000-0000-4000-8000-000000000001
AMO_CLIENT_SECRET=compose-fixture
AMO_TOKEN=compose-workbook-fixture
BECHAT_FOUNDER_ID=21
ENV
printf 'BECHAT_ACCOUNT_KEY=%s\n' "$(openssl rand -base64 32)" >> "$workspace/first/.env"
stack first up -d --wait --wait-timeout 60 --build app workbook

check_http() {
  stack "$1" exec -T app node --input-type=module -e '
    import assert from "node:assert/strict";
    import release from "./package.json" with {type:"json"};
    const get = path => fetch("http://127.0.0.1:3010"+path);
    const live=await get("/livez"), health=await get("/healthz");
    assert.equal(live.status,200); assert.equal(health.status,200);
    assert.equal((await health.json()).version,release.version);
    assert.match(await (await get("/")).text(),/data-build="[0-9a-f]{16}"/);
    assert.equal((await get("/assets/wallpaper/dark.webp")).status,200);
    console.log("Compose app",release.version,"HTTP and assets OK");
  '
}
check_workbook() {
  stack "$1" exec -T app node --input-type=module -e '
    import assert from "node:assert/strict";
    import {workbookPreview} from "./server/workbook.mjs";
    let last;
    for (let n=0;n<3;n++) {
      try {
        const {pdf,sheets}=await workbookPreview({id:"check",name:"qa.csv"},async()=>Buffer.from("Message,Count\nHistory,21\n"));
        assert.match(pdf.subarray(0,5).toString(),/^%PDF-/);
        const names=JSON.parse(Buffer.from(sheets,"base64url").toString("utf8"));
        assert.equal(names.length,1);
        console.log("Compose app → shared socket → LibreOffice PDF OK");
        process.exit(0);
      } catch(error) {
        last=error;
        if (error.http!==503) throw error;
        await new Promise(resolve=>setTimeout(resolve,300));
      }
    }
    throw last;
  '
}
check_http first
check_workbook first
stack first cp "$candidate/tests/fixtures/workbook-qa.xlsx" app:/tmp/bechat-qa.xlsx
stack first exec -T app node --input-type=module < "$candidate/tests/compose-workbook.mjs"
stack first exec -T app node --input-type=module -e '
  import { DatabaseSync } from "node:sqlite";
  import { mkdirSync,writeFileSync } from "node:fs";
  const db=new DatabaseSync(process.env.BECHAT_DB);
  db.exec("CREATE TABLE acceptance_restore(text TEXT); INSERT INTO acceptance_restore VALUES (\x27history preserved\x27)");
  db.close();
  mkdirSync("/app/data/personal",{recursive:true});
  writeFileSync("/app/data/personal/acceptance","fixture");
'
stack first stop app
stack first run --rm --no-deps -T app tar -C /app/data -cf - . > "$workspace/backup.tar"
install -m 600 "$workspace/first/.env" "$workspace/restore/.env"
# Reuse the exact images from the first project in the restore stack.
docker image tag "$first-app" "$second-app"
docker image tag "$first-workbook" "$second-workbook"
stack restore run --rm --no-deps -T app sh -ec 'test -z "$(ls -A /app/data)"; tar -C /app/data -xf -' < "$workspace/backup.tar"
stack restore up -d --no-build --wait --wait-timeout 60 app workbook
check_http restore
check_workbook restore
stack restore exec -T app node --input-type=module -e '
  import assert from "node:assert/strict";
  import {readFileSync} from "node:fs";
  import {DatabaseSync} from "node:sqlite";
  const db=new DatabaseSync(process.env.BECHAT_DB,{readOnly:true});
  assert.equal(db.prepare("PRAGMA integrity_check").get().integrity_check,"ok");
  assert.equal(db.prepare("SELECT text FROM acceptance_restore").get().text,"history preserved");
  assert.equal(readFileSync("/app/data/personal/acceptance","utf8"),"fixture");
  console.log("Compose backup and restore into new volumes OK");
'
