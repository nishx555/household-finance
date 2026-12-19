#!/usr/bin/env bash
# Deploy the finance app to a Synology NAS from the Mac, in one command.
#
# Usage (run on the Mac, from anywhere):
#   NAS=<dsm-user>@<nas-tailscale-name> ./scripts/deploy-nas.sh [options]
#
# Options:
#   --user EMAIL     create a login (asks for a password, 8+ chars). Repeatable.
#   --pdfs DIR       copy PDFs from this Mac folder into the NAS inbox and import them.
#                    The source folder is only read, never changed.
#   --no-serve       skip `tailscale serve` (private HTTPS on your tailnet).
#
# Examples:
#   First install:
#     NAS=admin@your-nas ./scripts/deploy-nas.sh --user you@example.com --user partner@example.com \
#       --pdfs "/path/to/statements"
#   Update after code changes (keeps data, secrets and users):
#     NAS=admin@your-nas ./scripts/deploy-nas.sh
#
# What it does: copies the code to /volume1/finance-app-data/app, creates the data
# folders, writes a NAS-only .env with fresh secrets (only the first time, never
# overwritten), builds and starts the containers, runs migrations and seed,
# optionally creates users and imports PDFs, then publishes the web app privately
# with `tailscale serve`. It re-runs safely.
#
# The script copies itself to the NAS and runs its second half there with sudo
# (you'll be asked for your DSM password once).
set -euo pipefail

DATA=/volume1/finance-app-data
APP_DIR="$DATA/app"
INBOX="$DATA/statements/inbox"
export COMPOSE_PROJECT_NAME=finance-app

log() { printf '\n==> %s\n' "$*"; }
die() { printf 'ERROR: %s\n' "$*" >&2; exit 1; }

# --------------------------------------------------------------------------
# Part 2: runs ON THE NAS as root (invoked by part 1 over ssh).
# --------------------------------------------------------------------------
on_nas() {
  export PATH="/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin:$PATH"
  local serve=1 import=0 users=()
  while [ $# -gt 0 ]; do
    case "$1" in
      --user) users+=("$2"); shift 2 ;;
      --import) import=1; shift ;;
      --no-serve) serve=0; shift ;;
      *) die "unknown NAS option $1" ;;
    esac
  done

  command -v docker >/dev/null || die "docker not found. Install Container Manager in DSM."
  docker compose version >/dev/null 2>&1 || die "'docker compose' not available. Update Container Manager."
  local ts
  ts="$(command -v tailscale || echo /var/packages/Tailscale/target/bin/tailscale)"

  cd "$APP_DIR"
  local dc=(docker compose -f docker-compose.yml)

  log "Data folders and permissions"
  mkdir -p "$DATA/postgres" "$INBOX"
  chown -R 999:999 "$DATA/postgres"
  chmod 700 "$DATA/postgres"

  if [ ! -f .env ]; then
    log "Writing a NAS-only .env with fresh secrets (first run only)"
    command -v openssl >/dev/null || die "openssl not found on the NAS"
    local pgpass session host=""
    pgpass="$(openssl rand -hex 24)"
    session="$(openssl rand -hex 32)"
    if [ -x "$ts" ]; then
      # The first DNSName in `tailscale status --json` is this machine (Self).
      host="$("$ts" status --json 2>/dev/null | grep -o '"DNSName": *"[^"]*"' | head -1 | sed -E 's/.*"([^"]*)"$/\1/; s/\.$//')"
    fi
    [ -n "$host" ] || { host="localhost:3000"; echo "Could not read the Tailscale name; set WEB_ORIGIN in $APP_DIR/.env later."; }
    umask 077
    cat > .env <<EOF
POSTGRES_USER=finance
POSTGRES_PASSWORD=$pgpass
POSTGRES_DB=finance
DATABASE_URL=postgres://finance:$pgpass@postgres:5432/finance
SESSION_SECRET=$session
TOTP_ISSUER=FinanceApp
COOKIE_SECURE=true
WEB_ORIGIN=https://$host
PG_DATA_PATH=$DATA/postgres
PDF_STORE_PATH=$DATA/statements
WATCH_DIR=$INBOX
EOF
  else
    log "Keeping the existing .env (secrets unchanged)"
  fi

  log "Building and starting containers (first build on a low-power NAS can take 10-30 min)"
  "${dc[@]}" up -d --build

  log "Waiting for Postgres to be healthy"
  local cid status=""
  cid="$("${dc[@]}" ps -q postgres)"
  for _ in $(seq 1 60); do
    status="$(docker inspect --format '{{.State.Health.Status}}' "$cid" 2>/dev/null || true)"
    [ "$status" = healthy ] && break
    sleep 2
  done
  [ "$status" = healthy ] || die "Postgres did not become healthy. Check: docker compose -f docker-compose.yml logs postgres"

  log "Migrations and seed"
  "${dc[@]}" exec -T -w /app api npm run db:migrate
  "${dc[@]}" exec -T -w /app api npm run db:seed

  local u
  for u in "${users[@]+"${users[@]}"}"; do
    log "Creating user $u (type a password, 8+ characters)"
    "${dc[@]}" exec -w /app api npm run create-user -w packages/db -- "$u" \
      || echo "Could not create $u (it may already exist)."
  done

  if [ "$import" = 1 ]; then
    log "Importing PDFs from the inbox"
    "${dc[@]}" exec -T worker finance-ingest ingest-folder /data/inbox \
      --store /data/statements --report /data/statements/import-report.md
    echo "Import report: $DATA/statements/import-report.md"
  fi

  if [ "$serve" = 1 ]; then
    if [ -x "$ts" ]; then
      log "Publishing the web app privately on your tailnet"
      "$ts" serve --bg 3000
      "$ts" serve status || true
    else
      echo "Tailscale not found; skipping. Install it from Package Center, then run: tailscale serve --bg 3000"
    fi
  fi

  "${dc[@]}" ps
  log "Done. Open the https://...ts.net address above on a device signed in to Tailscale."
  echo "After an import, sign in and click 'Re-apply rules' on the Rules page."
}

# --------------------------------------------------------------------------
# Part 1: runs ON THE MAC.
# --------------------------------------------------------------------------
on_mac() {
  [ -n "${NAS:-}" ] || die "set NAS=<dsm-user>@<nas-host>, e.g. NAS=admin@your-nas $0"
  local repo pdfs="" remote_args=()
  repo="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
  while [ $# -gt 0 ]; do
    case "$1" in
      --user) [ $# -ge 2 ] || die "--user needs an email"; remote_args+=(--user "$2"); shift 2 ;;
      --pdfs) [ $# -ge 2 ] || die "--pdfs needs a folder"; pdfs="$2"; shift 2 ;;
      --no-serve) remote_args+=(--no-serve); shift ;;
      -h|--help) sed -n '2,25p' "$0"; exit 0 ;;
      *) die "unknown option $1 (see --help)" ;;
    esac
  done
  [ -z "$pdfs" ] || [ -d "$pdfs" ] || die "PDF folder not found: $pdfs"

  log "Checking SSH to $NAS"
  ssh -o ConnectTimeout=10 "$NAS" "mkdir -p '$APP_DIR' && test -w '$APP_DIR'" \
    || die "cannot reach $NAS or write $APP_DIR. Enable SSH in DSM and check folder permissions."

  log "Copying code to $NAS:$APP_DIR (secrets, local data and Mac-only files excluded)"
  rsync -az --delete \
    --exclude .git --exclude node_modules --exclude .next --exclude .next-preview \
    --exclude data --exclude .env --exclude 'worker/.venv' --exclude docker-compose.override.yml \
    --exclude docs/import-report.md --exclude packages/web/test-results --exclude '*.tsbuildinfo' \
    --exclude '__pycache__' --exclude '.pytest_cache' \
    "$repo/" "$NAS:$APP_DIR/"

  if [ -n "$pdfs" ]; then
    log "Copying PDFs to $NAS:$INBOX (read-only on this Mac)"
    rsync -a --include '*/' --include '*.pdf' --include '*.PDF' --exclude '*' \
      "$pdfs/" "$NAS:$INBOX/"
    remote_args+=(--import)
  fi

  log "Running the NAS half with sudo (enter your DSM password)"
  local quoted="" a
  for a in "${remote_args[@]+"${remote_args[@]}"}"; do quoted+=" $(printf '%q' "$a")"; done
  ssh -t "$NAS" "sudo bash '$APP_DIR/scripts/deploy-nas.sh' --on-nas$quoted"
}

if [ "${1:-}" = "--on-nas" ]; then
  shift
  [ "$(id -u)" = 0 ] || die "--on-nas must run as root"
  on_nas "$@"
else
  on_mac "$@"
fi
