#!/bin/sh
# Run from an installed checkout with a verified backup and protected .env.
# No reset, role creation, owner provisioning or automatic rollback occurs here.
set -eu
ROOT=$(CDPATH= cd -- "$(dirname -- "$0")/.." && pwd)
ENV_FILE=${ACCOUNTING_DEPLOY_ENV:-$ROOT/.env}
compose() { docker compose --project-name "${ACCOUNTING_COMPOSE_PROJECT:-vibeaccounting}" --file "$ROOT/docker-compose.yaml" --env-file "$ENV_FILE" "$@"; }
compose config --quiet
if [ -n "$(compose ps --quiet --status running db-upgrade)" ]; then
  printf '%s\n' 'An upgrade job is already running; no changes made.' >&2
  exit 1
fi
# Build first, while the old release is still serving.
compose build --pull
compose stop api
if [ -n "$(compose ps --quiet --status running api)" ]; then
  printf '%s\n' 'The old API is still running; migration refused.' >&2
  exit 1
fi
# Force the completed one-shot job to run again, even for same-image redeploys.
# A failed job prevents API startup through service_completed_successfully.
compose up --detach --force-recreate --no-build --pull never --wait --wait-timeout 180
compose ps --all
