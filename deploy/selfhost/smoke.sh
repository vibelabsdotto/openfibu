#!/bin/sh
# The real thing on an empty machine: install, enter data, update, and an
# update that breaks. Runs in the release workflow before anything is published.
# Needs the images openfibu-api and openfibu-web with the tag "candidate".
# It creates and deletes its own installation and must not run next to a real one.
set -eu

ROOT=$(CDPATH= cd -- "$(dirname -- "$0")/../.." && pwd)
REPO=ghcr.io/vibelabsdotto
WORK=$(mktemp -d)
export COMPOSE_PROJECT_NAME=openfibu-smoke

if [ -n "$(docker ps -aq --filter label=com.docker.compose.project=openfibu)" ]; then
  echo 'There is a real OpenFibu on this machine. Nothing was done.' >&2
  exit 1
fi

cleanup() {
  code=$?
  docker rm -f openfibu-update openfibu-releases >/dev/null 2>&1
  cd "$WORK/openfibu" 2>/dev/null && {
    [ "$code" = 0 ] || { cat .update/update.log .update/status.json 2>/dev/null; docker compose ps -a; docker compose logs --tail 60; }
    docker compose down -v >/dev/null 2>&1
  }
  exit "$code"
}
trap cleanup EXIT

# Three releases of the same code. The third changes the data and then fails.
for version in 0.0.1 0.0.2 0.0.3; do
  docker build -q -f "$ROOT/deploy/selfhost/Dockerfile" --build-arg VERSION=$version -t $REPO/openfibu-updater:$version "$ROOT"
  docker tag $REPO/openfibu-web:candidate $REPO/openfibu-web:$version
  docker tag $REPO/openfibu-api:candidate $REPO/openfibu-api:$version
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
printf 'FROM %s/openfibu-api:candidate\nCOPY broken.js apps/api/dist/scripts/db-upgrade.js\n' $REPO |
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
release 0.0.2
docker run -d --name openfibu-releases --network ${COMPOSE_PROJECT_NAME}_updates --network-alias releases \
  -v "$WORK/releases:/usr/share/caddy:ro" caddy:2-alpine >/dev/null

sql() { docker compose exec -T postgres psql -U postgres -d openfibu -tAc "$1"; }
status() { sed -n "s/.*\"$1\":\"\([^\"]*\)\".*/\1/p" .update/status.json; }
expect() { [ "$2" = "$3" ] || { echo "$1: expected '$3', got '$2'" >&2; exit 1; }; }
update() {
  docker compose exec -T updater update || true
  tries=0
  while [ "$(status state)" = running ]; do
    tries=$((tries + 1))
    [ $tries -lt 150 ] || { echo 'the update does not end' >&2; exit 1; }
    sleep 2
  done
}
running() { docker compose images api --format json | grep -o '"Tag":"[^"]*"' | cut -d '"' -f 4 | head -1; }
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
echo 'Installation, update and rollback work.'
