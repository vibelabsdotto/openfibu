#!/bin/sh
# The real thing on an empty machine: install, enter data, update, and an
# update that breaks. Runs in the release workflow before anything is published.
# Needs the images openfibu-api and openfibu-web with the tag "candidate".
# It creates and deletes its own installations and must not run next to a real one.
set -eu

ROOT=$(CDPATH= cd -- "$(dirname -- "$0")/../.." && pwd)
REPO=ghcr.io/vibelabsdotto
REGISTRY=localhost:5000
WORK=$(mktemp -d)
export COMPOSE_PROJECT_NAME=openfibu-smoke

if [ -n "$(docker ps -aq --filter label=com.docker.compose.project=openfibu)" ]; then
  echo 'There is a real OpenFibu on this machine. Nothing was done.' >&2
  exit 1
fi

cleanup() {
  code=$?
  docker rm -f openfibu-update openfibu-update-openfibu-smoke-coolify openfibu-releases openfibu-s3 openfibu-registry >/dev/null 2>&1
  cd "$WORK/openfibu" 2>/dev/null && {
    [ "$code" = 0 ] || { cat .update/update.log .update/status.json 2>/dev/null; docker compose ps -a; docker compose logs --tail 60; }
    docker compose down -v >/dev/null 2>&1
  }
  cd "$WORK/coolify" 2>/dev/null && {
    [ "$code" = 0 ] || { docker compose exec -T updater sh -c 'cat /openfibu/.update/*'; docker compose ps -a; docker compose logs --tail 60; }
    docker compose down -v >/dev/null 2>&1
  }
  exit "$code"
}
trap cleanup EXIT

# The settings name the installed version even without an updater.
docker run --rm $REPO/openfibu-api:candidate printenv OPENFIBU_VERSION | grep -Eqx '[0-9]+\.[0-9]+\.[0-9]+'

# A stop has to work while the web app still starts, too.
web=$(docker run -d $REPO/openfibu-web:candidate)
docker stop "$web"
code=$(docker inspect --format '{{.State.ExitCode}}' "$web")
docker rm "$web"
if [ "$code" = 137 ]; then echo 'The starting web app had to be killed' >&2; exit 1; fi

# Three releases of the same code. The third changes the data and then fails.
for version in 0.0.1 0.0.2 0.0.3; do
  docker build -q -f "$ROOT/deploy/selfhost/Dockerfile" --build-arg VERSION=$version -t $REPO/openfibu-updater:$version "$ROOT"
  for name in api web; do
    printf 'FROM %s/openfibu-%s:candidate\nLABEL release=%s\n' $REPO $name $version | docker build -q -t $REPO/openfibu-$name:$version -
  done
done
cat > "$WORK/broken.js" <<'JS'
const { Client } = require('pg');
(async () => {
  const db = new Client({ connectionString: process.env.MIGRATION_DATABASE_URL });
  await db.connect();
  await db.query("update tenants set name = 'broken'");
  await db.query('create table left_behind (id int)');
  process.exit(1);
})();
JS
printf 'FROM %s/openfibu-api:candidate\nLABEL release=0.0.3\nCOPY broken.js apps/api/dist/scripts/db-upgrade.js\n' $REPO |
  docker build -q -f - -t $REPO/openfibu-api:0.0.3 "$WORK"

mkdir "$WORK/openfibu" "$WORK/releases"
cd "$WORK/openfibu"
docker run --rm -v "$PWD:/openfibu" $REPO/openfibu-updater:0.0.1 setup
{
  echo "COMPOSE_PROJECT_NAME=$COMPOSE_PROJECT_NAME"
  echo 'OPENFIBU_RELEASE_URL=http://releases/latest.json'
} >> .env
docker compose up -d --wait

release() {
  echo "{\"tag_name\":\"v$1\",\"html_url\":\"https://example.com\",\"published_at\":\"2026-01-01T00:00:00Z\"}" > "$WORK/releases/latest.json"
}
serve_releases() {
  docker run -d --name openfibu-releases --network "$1_updates" --network-alias releases \
    -v "$WORK/releases:/usr/share/caddy:ro" caddy:2-alpine >/dev/null
}
release 0.0.2
serve_releases $COMPOSE_PROJECT_NAME

sql() { docker compose exec -T postgres psql -U postgres -d openfibu -tAc "$1"; }
# Empty while the updater itself is being replaced.
status() { docker compose exec -T updater cat /openfibu/.update/status.json 2>/dev/null | sed -n "s/.*\"$1\":\"\([^\"]*\)\".*/\1/p"; }
expect() { [ "$2" = "$3" ] || { echo "$1: expected '$3', got '$2'" >&2; exit 1; }; }
update() {
  docker compose exec -T updater update || true
  tries=0
  while state=$(status state); [ -z "$state" ] || [ "$state" = running ]; do
    tries=$((tries + 1))
    [ $tries -lt 150 ] || { echo 'the update does not end' >&2; exit 1; }
    sleep 2
  done
}
running() { docker inspect --format '{{index .Config.Labels "release"}}' "$(docker compose ps -q api)" "$(docker compose ps -q web)" | sort -u; }
healthy() { curl -fsS http://localhost:3080/v1/health; echo; }

sql "update tenants set name = 'before'"
expect 'installed version' "$(running)" 0.0.1

update
expect 'update' "$(status state)" 'done'
expect 'version after the update' "$(running)" 0.0.2
expect 'data after the update' "$(sql 'select name from tenants limit 1')" before
healthy

sql "update tenants set name = 'kept'"
release 0.0.3
update
expect 'broken update' "$(status state)" rolled_back
expect 'version after the broken update' "$(running)" 0.0.2
expect 'data after the broken update' "$(sql 'select name from tenants limit 1')" kept
expect 'leftovers of the broken update' "$(sql "select to_regclass('public.left_behind') is null")" t
expect 'other databases' "$(sql "select count(*) from pg_database where datname like 'openfibu_%'")" 0
healthy

# A second folder has other passwords for the same data. It has to say so, and
# the first folder has to bring everything back.
mkdir "$WORK/second"
cd "$WORK/second"
docker run --rm -v "$PWD:/openfibu" $REPO/openfibu-updater:0.0.2 setup | grep -q 'in einem anderen Ordner'
if docker compose up -d --wait; then echo 'A second folder must not start' >&2; exit 1; fi
docker compose logs db-roles | grep -q 'Das Passwort in .env passt nicht'
cd "$WORK/openfibu"
docker compose up -d --wait
expect 'data after a second folder' "$(sql 'select name from tenants limit 1')" kept
healthy

docker compose run --rm -T invite owner@example.com Owner | grep -q '/accept-invitation?code='
# Refuses every unknown word, so the command of the image must not reach it.
docker compose run --rm -T files-move

docker rm -f openfibu-releases >/dev/null
nameless() { docker volume ls -q | grep -Ecx '[0-9a-f]{64}' || true; }
# New containers, the way Coolify starts them too, leave no volumes without a
# name behind. And everything ends when asked to: 137 means Docker had to kill it.
restart() {
  before=$(nameless)
  docker compose stop
  for id in $(docker compose ps -aq); do
    docker inspect --format '{{index .Config.Labels "com.docker.compose.service"}} {{.State.ExitCode}}' "$id"
  done > "$WORK/codes"
  cat "$WORK/codes"
  if grep -q ' 137$' "$WORK/codes"; then echo 'A service had to be killed' >&2; exit 1; fi
  docker compose down
  docker compose up -d --wait
  expect 'volumes without a name' "$(nameless)" "$before"
}
restart
expect 'data after a restart' "$(sql 'select name from tenants limit 1')" kept
healthy

# Documents in an own folder. Docker creates it for root, so the first start
# has to name the reason. Then in a bucket, at first with a wrong name.
refused() {
  if docker compose up -d --wait; then echo "This must not start: $1" >&2; exit 1; fi
  docker compose logs --no-log-prefix files-check | tail -1 | grep -F "$1"
}
echo "DOCUMENTS_DIR=$WORK/documents" >> .env
refused 'im Ordner für Belege nicht schreiben (EACCES)'
docker run --rm -v "$WORK/documents:/documents" caddy:2-alpine chown 1000:1000 /documents
docker compose up -d --wait
expect 'own folder' "$(docker compose exec -T api ls /data)" uploads
file=11111111-1111-4111-8111-111111111111
docker compose exec -T api sh -c "printf receipt > /data/uploads/$file"
sql "insert into documents (id, tenant_id, number, date, path, content_sha256, bytes)
  select '$file', id, 'B1', '2026-01-15', '/data/uploads/$file', encode(sha256('receipt'), 'hex'), 7 from tenants limit 1"

mkdir -p "$WORK/s3/belege"
docker run -d --name openfibu-s3 --network ${COMPOSE_PROJECT_NAME}_default --network-alias s3 -v "$WORK/s3:/s3" \
  -e ROOT_ACCESS_KEY=key -e ROOT_SECRET_KEY=secret versity/versitygw:v1.12.0 --port :7070 --region smoke posix /s3 >/dev/null
cat >> .env <<'ENV'
DOCUMENT_STORAGE=s3
S3_ENDPOINT=http://s3:7070
S3_REGION=smoke
S3_BUCKET=falsch
S3_ACCESS_KEY_ID=key
S3_SECRET_ACCESS_KEY=secret
ENV
refused 'keinen Bucket „falsch“'
echo 'S3_BUCKET=belege' >> .env
docker compose up -d --wait
docker logs openfibu-s3 2>&1 | grep '| 200 |' | grep -q '| PUT | /belege/' || { echo 'bucket: nothing was written' >&2; exit 1; }
healthy

# The document of the folder follows into the bucket, and comes back.
move() {
  docker compose run --rm -T files-move > "$WORK/move.json"
  expect "$1" "$(tr -d ' \n' < "$WORK/move.json" | grep -o '"copied":{[^}]*},"in_place":[0-9]*,"problems":[^,]*')" '"copied":{"files":1,"bytes":7},"in_place":0,"problems":[]'
}
move 'into the bucket'
expect 'file in the bucket' "$(docker exec openfibu-s3 cat "/s3/belege/$(sql 'select tenant_id from documents')/$file")" receipt
docker compose exec -T api rm "/data/uploads/$file"
echo 'DOCUMENT_STORAGE=local' >> .env
docker compose up -d --wait
move 'back from the bucket'
expect 'file in the folder' "$(docker compose exec -T api cat "/data/uploads/$file")" receipt
healthy
docker rm -f openfibu-s3 >/dev/null
docker compose down -v

# The same for Coolify, with the container names and values Coolify would set.
# The folder belongs to Coolify: its compose file names "latest", and nothing
# but the images may change. A registry of our own says what "latest" is.
unset COMPOSE_PROJECT_NAME
docker run -d --name openfibu-registry -p 127.0.0.1:5000:5000 registry:2 >/dev/null
for name in api web updater; do
  for version in 0.0.1 0.0.2 0.0.3; do
    docker tag $REPO/openfibu-$name:$version $REGISTRY/openfibu-$name:$version
    docker push -q $REGISTRY/openfibu-$name:$version
    docker rmi $REGISTRY/openfibu-$name:$version >/dev/null
  done
done
publish() {
  for name in api web updater; do
    docker buildx imagetools create -t $REGISTRY/openfibu-$name:latest $REGISTRY/openfibu-$name:"$1"
  done
  release "$1"
}
mkdir "$WORK/coolify"
cd "$WORK/coolify"
ID=smoke
ZIEL="$WORK/openfibu-sicherung"
sed "s#$REPO#$REGISTRY#" "$ROOT/compose.coolify.yaml" > compose.yaml
{
  echo 'services:'
  for name in postgres db-roles db-backup db-upgrade files-check api web; do echo "  $name: { container_name: $name-$ID }"; done
  echo "  updater: { container_name: updater-$ID, environment: { OPENFIBU_RELEASE_URL: http://releases/latest.json } }"
} > compose.override.yaml
{
  echo 'COMPOSE_PROJECT_NAME=openfibu-smoke-coolify'
  for name in POSTGRES OWNER RUNTIME AUTH; do echo "SERVICE_HEX_64_$name=$(openssl rand -hex 32)"; done
  echo "SERVICE_REALBASE64_32_FINTS=$(openssl rand -base64 32)"
  echo 'SERVICE_URL_WEB=https://buch.example.com'
} > .env
publish 0.0.1
docker compose up -d --wait
serve_releases openfibu-smoke-coolify
cat compose.yaml compose.override.yaml .env > "$WORK/untouched"
expect 'installed version in Coolify' "$(running)" 0.0.1

sql "update tenants set name = 'before'"
publish 0.0.2
update
expect 'update in Coolify' "$(status state)" 'done'
expect 'version after the update in Coolify' "$(running)" 0.0.2
expect 'data after the update in Coolify' "$(sql 'select name from tenants limit 1')" before

sql 'revoke connect on database openfibu from public; grant connect on database openfibu to openfibu_runtime'
rights() { sql "select datacl from pg_database where datname = 'openfibu'"; }
before=$(rights)
sql "update tenants set name = 'kept'"
publish 0.0.3
update
expect 'broken update in Coolify' "$(status state) $(status reason)" 'rolled_back start'
expect 'version after the broken update in Coolify' "$(running)" 0.0.2
expect 'data after the broken update in Coolify' "$(sql 'select name from tenants limit 1')" kept
expect 'leftovers of the broken update in Coolify' "$(sql "select to_regclass('public.left_behind') is null")" t
expect 'rights after the broken update in Coolify' "$(rights)" "$before"

# Settings that nobody has applied yet stay that way.
echo 'SES_REGION=other' >> .env
update
expect 'update with other settings' "$(status state) $(status reason)" 'rolled_back settings'
expect 'version with other settings' "$(running)" 0.0.2
grep -v '^SES_REGION=' .env > "$WORK/env"
cat "$WORK/env" > .env
cat compose.yaml compose.override.yaml .env | cmp - "$WORK/untouched"
docker rm -f openfibu-releases openfibu-registry >/dev/null

# Saving and restoring are the commands of docs/user/coolify.md.
docker exec api-$ID node apps/api/dist/src/auth/first-owner.cli.js owner@example.com Owner |
  grep -q 'https://buch.example.com/accept-invitation?code='

tenant() { docker exec postgres-$ID psql -U postgres -d openfibu -tAc 'select name from tenants limit 1'; }
rename() { docker exec postgres-$ID psql -U postgres -d openfibu -c "update tenants set name = '$1'"; }
rename saved
docker exec api-$ID sh -c 'echo saved > /data/uploads/smoke.txt'
mkdir -p "$ZIEL"
docker stop web-$ID api-$ID
docker exec postgres-$ID pg_dump -U postgres -Fc -f /tmp/openfibu.dump openfibu
docker cp postgres-$ID:/tmp/openfibu.dump "$ZIEL/openfibu.dump"
docker cp api-$ID:/data/uploads "$ZIEL/belege"
docker start api-$ID web-$ID

rename lost
docker exec api-$ID rm /data/uploads/smoke.txt
# The API is still starting here and has to end all the same, see restart above.
docker stop web-$ID api-$ID
docker exec postgres-$ID dropdb -U postgres --if-exists openfibu
docker exec postgres-$ID createdb -U postgres -O openfibu_owner openfibu
docker cp "$ZIEL/openfibu.dump" postgres-$ID:/tmp/openfibu.dump
docker exec postgres-$ID pg_restore -U postgres -d openfibu --exit-on-error /tmp/openfibu.dump
docker run --rm --user root --volumes-from api-$ID -v "$ZIEL/belege:/sicherung:ro" $REPO/openfibu-api:candidate \
  sh -c "cp -R /sicherung/. /data/uploads/ && chown -R node:node /data/uploads"
restart
expect 'data after restoring in Coolify' "$(tenant)" saved

# Every start saved the database on its own, with the state from before it.
KOPIE=$(docker exec postgres-$ID ls /backups | tail -1)
rename lost
docker stop web-$ID api-$ID
docker exec postgres-$ID dropdb -U postgres --if-exists openfibu
docker exec postgres-$ID createdb -U postgres -O openfibu_owner openfibu
docker exec postgres-$ID pg_restore -U postgres -d openfibu --exit-on-error "/backups/$KOPIE"
docker start api-$ID web-$ID
expect 'data after restoring an automatic copy' "$(tenant)" saved
docker compose up -d --wait
expect 'documents after restoring in Coolify' "$(docker exec api-$ID sh -c 'cat /data/uploads/smoke.txt && echo more >> /data/uploads/smoke.txt')" saved
docker exec web-$ID curl -fsS http://127.0.0.1:3000/v1/health
echo
# The command of docs/user/coolify.md; Coolify hands every container all values.
docker exec -e SERVICE_HEX_64_OWNER="$(sed -n 's/^SERVICE_HEX_64_OWNER=//p' .env)" api-$ID sh -c \
  'MIGRATION_DATABASE_URL="postgresql://openfibu_owner:$SERVICE_HEX_64_OWNER@postgres:5432/openfibu" node apps/api/dist/scripts/files-move.js --dry-run' |
  grep -F '"problems": []'
echo 'Installation, update, rollback and every place for documents work, also in Coolify.'
