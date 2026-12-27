#!/bin/sh
# Installs OpenFibu on Linux or macOS, see docs/SELF-HOSTING.md:
#   curl -fsSL https://openfibu.io/install.sh | sh
# Another folder than ~/openfibu:
#   curl -fsSL https://openfibu.io/install.sh | sh -s -- /srv/openfibu
# Running it again in the same folder changes nothing.
set -eu

IMAGE=ghcr.io/vibelabsdotto/openfibu-updater:latest

say() { printf '\n%s\n' "$*"; }
fail() { printf '\n%s\n' "$*" >&2; exit 1; }

# Empty for root, who needs no sudo and may not even have it.
SUDO='sudo '
[ "$(id -u)" != 0 ] || SUDO=

as_root() {
  if [ -z "$SUDO" ]; then "$@"
  elif command -v sudo >/dev/null 2>&1; then sudo "$@"
  else fail "Dafür sind Administratorrechte nötig. Führe den Befehl als root aus."
  fi
}

# Sets DOCKER to a command that reaches a running Docker with Compose, and
# SHOWN to what a person has to type for the same thing on this machine.
find_docker() {
  if ! command -v docker >/dev/null 2>&1; then
    [ "$(uname -s)" = Linux ] || fail "Docker fehlt. Installiere und starte zuerst Docker Desktop: https://docs.docker.com/get-started/get-docker/"
    say "Docker fehlt und wird jetzt mit dem offiziellen Skript von get.docker.com installiert."
    script=$(mktemp)
    curl -fsSL https://get.docker.com -o "$script"
    as_root sh "$script"
    rm -f "$script"
  fi
  DOCKER=docker
  SHOWN=docker
  if ! docker info >/dev/null 2>&1; then
    [ "$(uname -s)" = Linux ] || fail "Docker läuft nicht. Starte Docker Desktop und führe den Befehl noch einmal aus."
    as_root docker info >/dev/null 2>&1 || fail "Docker läuft nicht. Starte es mit: ${SUDO}systemctl start docker"
    DOCKER="as_root docker"
    SHOWN="${SUDO}docker"
  fi
  $DOCKER compose version >/dev/null 2>&1 || fail "Docker Compose fehlt: https://docs.docker.com/compose/install/"
}

real() { (cd "$1" 2>/dev/null && pwd -P) || printf '%s\n' "$1"; }

# A machine holds one OpenFibu, its containers and volumes have fixed names. In
# a second folder setup would write new passwords while the database keeps the
# old ones, and OpenFibu would be down. So this runs before any change.
check_folder() {
  if [ -e "$dir" ] && ! { [ -d "$dir" ] && [ -w "$dir" ]; }; then
    fail "In $dir darfst du nichts anlegen. Nimm einen anderen Ordner, oder führe den Befehl als der Benutzer aus, dem er gehört."
  fi

  here=$(real "$dir")
  # Stopped containers count as well.
  other=$($DOCKER ps --all --filter label=com.docker.compose.project=openfibu \
    --format '{{.Label "com.docker.compose.project.working_dir"}}' | sort -u |
    while IFS= read -r path; do [ "$(real "$path")" = "$here" ] || printf '%s\n' "$path"; done | head -n 1)
  # A folder that is gone was moved here, or there is no .env and the next check stops.
  if [ -n "$other" ] && [ -d "$other" ]; then
    fail "OpenFibu ist auf diesem Rechner schon eingerichtet, im Ordner $other. Es wurde nichts geändert.
So startest du es: cd \"$other\" && $SHOWN compose up -d --wait
So holst du eine neue Version: https://openfibu.io/docs/aktualisieren"
  fi

  # After "docker compose down" only the volumes are left.
  if ! grep -Eqs '^[[:space:]]*(export[[:space:]]+)?POSTGRES_PASSWORD[[:space:]]*=' "$dir/.env" &&
    $DOCKER volume inspect openfibu_postgres-data >/dev/null 2>&1; then
    fail "Auf diesem Rechner liegen schon Daten von OpenFibu, aber in $dir fehlt die Datei .env mit den Passwörtern dazu. Es wurde nichts geändert.
Führe den Befehl mit deinem bisherigen Ordner aus, oder lege zuerst die .env aus deiner Sicherung in $dir.
Mehr dazu: https://openfibu.io/docs/installieren#wenn-etwas-nicht-klappt"
  fi
}

# Everything in one function, so an interrupted download runs nothing.
main() {
  dir=${1:-$HOME/openfibu}
  find_docker
  check_folder

  if ! mkdir -p "$dir" 2>/dev/null; then
    say "Für den Ordner $dir sind Administratorrechte nötig. Danach gehört er dir."
    as_root mkdir -p "$dir"
    as_root chown "$(id -u):$(id -g)" "$dir"
  fi
  cd "$dir"
  dir=$(pwd)
  say "OpenFibu wird in $dir eingerichtet."
  # What setup prints is meant for people who run it themselves.
  $DOCKER run --rm --pull always --security-opt label=disable -v "$dir:/openfibu" "$IMAGE" setup >/dev/null

  say "OpenFibu wird geladen und gestartet. Das dauert beim ersten Mal ein paar Minuten."
  $DOCKER compose up -d --wait ||
    fail "OpenFibu ist nicht gestartet. Den Grund zeigt: cd \"$dir\" && $SHOWN compose logs db-roles db-upgrade files-check api"

  url=$(sed -n 's/^OPENFIBU_URL=//p' .env)
  if [ -n "${SSH_CONNECTION:-}" ] && [ "$url" = http://localhost:3080 ]; then
    server=$(echo "$SSH_CONNECTION" | cut -d ' ' -f 3)
    say "Du bist per SSH verbunden. Öffne zuerst auf deinem eigenen Rechner einen Tunnel, dann geht der Link unten dort im Browser:
  ssh -L 3080:localhost:3080 $(id -un)@$server"
  fi

  # The script itself arrives on stdin, so questions go to the terminal.
  if ! (: </dev/tty) 2>/dev/null || ! $DOCKER compose run --rm invite </dev/tty; then
    say "Deinen Zugang legst du so an: cd \"$dir\" && $SHOWN compose run --rm invite"
  fi

  say "Fertig. OpenFibu läuft auf $url, alles Nötige liegt in $dir."
  [ "$SHOWN" = docker ] || say "Docker braucht auf diesem Rechner sudo. Schreibe es auch vor alle Befehle aus der Anleitung, zum Beispiel: $SHOWN compose ps"
  say "Die Datei .env dort enthält deine Schlüssel. Bewahre eine Kopie an einem sicheren Ort auf."
}

main "$@"
