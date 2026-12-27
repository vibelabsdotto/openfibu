#!/bin/sh
# Installs OpenFibu on Linux or macOS, see docs/SELF-HOSTING.md:
#   curl -fsSL https://openfibu.io/install.sh | sh
# Another folder than ~/openfibu:
#   curl -fsSL https://openfibu.io/install.sh | sh -s -- /srv/openfibu
# Running it again changes nothing in an existing installation.
set -eu

IMAGE=ghcr.io/vibelabsdotto/openfibu-updater:latest

say() { printf '\n%s\n' "$*"; }
fail() { printf '\n%s\n' "$*" >&2; exit 1; }

as_root() {
  if [ "$(id -u)" = 0 ]; then "$@"
  elif command -v sudo >/dev/null 2>&1; then sudo "$@"
  else fail "Dafür sind Administratorrechte nötig. Führe den Befehl als root aus."
  fi
}

# Sets DOCKER to a command that reaches a running Docker with Compose.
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
  if ! docker info >/dev/null 2>&1; then
    [ "$(uname -s)" = Linux ] || fail "Docker läuft nicht. Starte Docker Desktop und führe den Befehl noch einmal aus."
    as_root docker info >/dev/null 2>&1 || fail "Docker läuft nicht. Starte es mit: sudo systemctl start docker"
    DOCKER="as_root docker"
  fi
  $DOCKER compose version >/dev/null 2>&1 || fail "Docker Compose fehlt: https://docs.docker.com/compose/install/"
}

# Everything in one function, so an interrupted download runs nothing.
main() {
  dir=${1:-$HOME/openfibu}
  find_docker

  mkdir -p "$dir"
  cd "$dir"
  dir=$(pwd)
  say "OpenFibu wird in $dir eingerichtet."
  $DOCKER run --rm --pull always --security-opt label=disable -v "$dir:/openfibu" "$IMAGE" setup

  say "OpenFibu wird geladen und gestartet. Das dauert beim ersten Mal ein paar Minuten."
  $DOCKER compose up -d --wait

  url=$(sed -n 's/^OPENFIBU_URL=//p' .env)
  if [ -n "${SSH_CONNECTION:-}" ] && [ "$url" = http://localhost:3080 ]; then
    server=$(echo "$SSH_CONNECTION" | cut -d ' ' -f 3)
    say "Du bist per SSH verbunden. Öffne zuerst auf deinem eigenen Rechner einen Tunnel, dann geht der Link unten dort im Browser:
  ssh -L 3080:localhost:3080 $(id -un)@$server"
  fi

  # The script itself arrives on stdin, so questions go to the terminal.
  if (: </dev/tty) 2>/dev/null; then
    $DOCKER compose run --rm invite </dev/tty
  else
    say "Deinen Zugang legst du so an: cd $dir && docker compose run --rm invite"
  fi

  say "Fertig. OpenFibu läuft auf $url, alles Nötige liegt in $dir."
  say "Die Datei .env dort enthält deine Schlüssel. Bewahre eine Kopie an einem sicheren Ort auf."
}

main "$@"
