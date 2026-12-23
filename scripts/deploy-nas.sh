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
#   --from-mac       copy this Mac's database and stored PDFs to the NAS instead of
#                    re-importing, so every correction, rule, alias and name comes
#                    along. Only allowed when the NAS database is still empty.
#                    Login sessions are not copied. A dated backup of the dump is
#                    kept on the Mac in ~/finance-app-backups/.
#   --remove-user EMAIL  delete a login on the NAS after the copy (e.g. a local
#                    test login). Repeatable.
#
# Examples:
#   First install:
#     NAS=admin@your-nas ./scripts/deploy-nas.sh --user you@example.com --user partner@example.com \
#       --pdfs "/path/to/statements"
#   Move the Mac's data to a fresh NAS:
#     NAS=admin@your-nas ./scripts/deploy-nas.sh --from-mac --user you@example.com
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
  local serve=1 import=0 restore=0 users=() remove_users=()
  while [ $# -gt 0 ]; do
    case "$1" in
      --user) users+=("$2"); shift 2 ;;
      --remove-user) remove_users+=("$2"); shift 2 ;;
      --restore) restore=1; shift ;;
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

  if [ "$restore" = 1 ]; then
    local dump="$DATA/restore/finance.dump" tables
    [ -f "$dump" ] || die "no database dump at $dump"
    tables="$("${dc[@]}" exec -T postgres sh -c 'psql -U "$POSTGRES_USER" -d "$POSTGRES_DB" -Atc "select count(*) from information_schema.tables where table_schema in ('"'"'public'"'"','"'"'drizzle'"'"')"')"
    if [ "$tables" != "0" ]; then
      # An earlier, interrupted run may have created the empty schema (migrations
      # + seed). That is safe to replace; real data is not. Refuse if the NAS has
      # any documents or transactions.
      local rows
      rows="$("${dc[@]}" exec -T postgres sh -c 'psql -U "$POSTGRES_USER" -d "$POSTGRES_DB" -Atc "select (select count(*) from documents) + (select count(*) from transactions)"' 2>/dev/null || echo unknown)"
      [ "$rows" = "0" ] || die "the NAS database already has data ($rows documents+transactions, $tables tables); refusing to overwrite it with the Mac copy."
      log "NAS database has only an empty schema from an earlier run ($tables tables, no data); replacing it"
      "${dc[@]}" exec -T postgres sh -c 'psql -U "$POSTGRES_USER" -d "$POSTGRES_DB" -q -v ON_ERROR_STOP=1 -c "set client_min_messages = warning" -c "drop schema if exists drizzle cascade" -c "drop schema public cascade" -c "create schema public"'
    fi
    log "Restoring the Mac database into the NAS (single transaction)"
    "${dc[@]}" exec -T postgres sh -c 'pg_restore -U "$POSTGRES_USER" -d "$POSTGRES_DB" --no-owner --no-acl --single-transaction --exit-on-error' < "$dump"
    rm -f "$dump"
  fi

  # Stored PDF paths copied from the Mac point at the Mac's folder; point them at
  # the NAS store. Only Mac-style paths change, so this is safe on every run.
  log "Pointing stored PDFs at the NAS store"
  "${dc[@]}" exec -T postgres sh -c 'psql -U "$POSTGRES_USER" -d "$POSTGRES_DB" -v ON_ERROR_STOP=1 -Atc "update documents set stored_path = '"'"'/data/statements/'"'"' || regexp_replace(stored_path, '"'"'^.*/'"'"', '"'"''"'"') where stored_path is not null and stored_path not like '"'"'/data/statements/%'"'"'"'

  log "Migrations and seed"
  # The API image has packages/ and node_modules/ but no root package.json, so
  # NEVER use `npm run ...` here (it fails with ENOENT /app/package.json): run
  # the db package's binaries directly from its folder. `--no-install` makes npx
  # fail fast instead of attempting a network fetch (the NAS may be offline, and
  # the binaries are already present from the build stage's node_modules).
  # The seed runs on every deploy and now syncs any missing starter rules into
  # an existing database (see packages/db/src/seed.ts).
  "${dc[@]}" exec -T -w /app/packages/db api npx --no-install drizzle-kit migrate
  "${dc[@]}" exec -T -w /app/packages/db api npx --no-install tsx src/seed.ts

  local u
  for u in "${users[@]+"${users[@]}"}"; do
    log "Creating user $u (type a password, 8+ characters)"
    "${dc[@]}" exec -w /app/packages/db api npx tsx src/create-user.ts "$u" \
      || echo "Could not create $u (it may already exist)."
  done

  for u in "${remove_users[@]+"${remove_users[@]}"}"; do
    log "Removing login $u"
    # SQL goes in on stdin: psql only substitutes :'email' there, not in -c.
    printf '%s\n' \
      "delete from sessions where user_id in (select id from users where email = :'email');" \
      "delete from users where email = :'email';" |
      "${dc[@]}" exec -T postgres sh -c 'psql -U "$POSTGRES_USER" -d "$POSTGRES_DB" -v ON_ERROR_STOP=1 -v email="$1"' sh "$u"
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
  log "Data on the NAS"
  "${dc[@]}" exec -T postgres sh -c 'psql -U "$POSTGRES_USER" -d "$POSTGRES_DB" -Atc "select '"'"'documents: '"'"' || (select count(*) from documents) || '"'"', transactions: '"'"' || (select count(*) from transactions) || '"'"', rules: '"'"' || (select count(*) from category_rules) || '"'"', logins: '"'"' || (select count(*) from users) || '"'"', PDF links on NAS path: '"'"' || (select count(*) from documents where stored_path like '"'"'/data/statements/%'"'"')"'
  echo "PDF files in the store: $(find "$DATA/statements" -maxdepth 1 -type f -name '*.pdf' | wc -l | tr -d ' ')"
  log "Done. Open the https://...ts.net address above on a device signed in to Tailscale."
  echo "Transfer matching and category rules are applied automatically after every import."
}

# --------------------------------------------------------------------------
# Part 1: runs ON THE MAC.
# --------------------------------------------------------------------------
on_mac() {
  [ -n "${NAS:-}" ] || die "set NAS=<dsm-user>@<nas-host>, e.g. NAS=admin@your-nas $0"
  local repo pdfs="" from_mac=0 remote_args=()
  repo="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
  while [ $# -gt 0 ]; do
    case "$1" in
      --user) [ $# -ge 2 ] || die "--user needs an email"; remote_args+=(--user "$2"); shift 2 ;;
      --pdfs) [ $# -ge 2 ] || die "--pdfs needs a folder"; pdfs="$2"; shift 2 ;;
      --no-serve) remote_args+=(--no-serve); shift ;;
      --from-mac) from_mac=1; shift ;;
      --remove-user) [ $# -ge 2 ] || die "--remove-user needs an email"; remote_args+=(--remove-user "$2"); shift 2 ;;
      -h|--help) sed -n '2,25p' "$0"; exit 0 ;;
      *) die "unknown option $1 (see --help)" ;;
    esac
  done
  [ -z "$pdfs" ] || [ -d "$pdfs" ] || die "PDF folder not found: $pdfs"
  [ "$from_mac" = 0 ] || [ -z "$pdfs" ] || die "use either --from-mac or --pdfs, not both"

  # One SSH connection for the whole run, so the DSM password is asked once.
  # Short path: macOS limits Unix socket paths to ~104 chars and $TMPDIR is long.
  # %C is a short hash of user/host/port.
  local ctl; ctl="$(mktemp -d /tmp/fa.XXXXXX)/%C"
  SSH_OPTS=(-o ControlMaster=auto -o "ControlPath=$ctl" -o ControlPersist=15m -o ConnectTimeout=10)
  # Copies use tar over this SSH connection (not rsync): DSM blocks rsync over
  # SSH unless its rsync service is enabled, and replies "Permission denied".
  nas() { ssh "${SSH_OPTS[@]}" "$NAS" "$@"; }

  log "Checking SSH to $NAS"
  nas "mkdir -p '$APP_DIR' && test -w '$APP_DIR'" \
    || die "cannot reach $NAS or write $APP_DIR. Enable SSH in DSM and check folder permissions."

  log "Copying code to $NAS:$APP_DIR (secrets, local data and Mac-only files excluded)"
  # Replace the old code (keeping the NAS .env), like rsync --delete would.
  # COPYFILE_DISABLE stops macOS tar adding ._* metadata files.
  COPYFILE_DISABLE=1 tar -C "$repo" -czf - \
    --exclude ./.git --exclude node_modules --exclude ./.next --exclude './.next-*' \
    --exclude ./data --exclude ./.env --exclude ./worker/.venv --exclude ./docker-compose.override.yml \
    --exclude ./docs/import-report.md --exclude '*.tsbuildinfo' --exclude __pycache__ \
    --exclude .pytest_cache --exclude ./.agents --exclude '.next-*' --exclude 'test-results*' \
    --exclude .DS_Store . |
    nas "cd '$APP_DIR' && find . -mindepth 1 -maxdepth 1 ! -name .env -exec rm -rf {} + && tar -xzf - -C '$APP_DIR'"

  if [ -n "$pdfs" ]; then
    log "Copying PDFs to $NAS:$INBOX (read-only on this Mac)"
    nas "mkdir -p '$INBOX'"
    (cd "$pdfs" && find . -type f \( -iname '*.pdf' \) -print0 |
      COPYFILE_DISABLE=1 tar --null -T - -czf -) | nas "tar -xzf - -C '$INBOX'"
    remote_args+=(--import)
  fi

  if [ "$from_mac" = 1 ]; then
    local backups="$HOME/finance-app-backups" stamp dump pg
    stamp="$(date +%Y%m%d-%H%M%S)"; mkdir -p "$backups"; chmod 700 "$backups"
    dump="$backups/finance-$stamp.dump"
    pg="$(cd "$repo" && docker compose ps -q postgres)"
    [ -n "$pg" ] || die "the Mac's Postgres container is not running (cd $repo && docker compose up -d postgres)"
    log "Dumping the Mac database (sessions excluded) to $dump"
    docker exec "$pg" sh -c 'pg_dump -U "$POSTGRES_USER" -d "$POSTGRES_DB" -Fc --no-owner --no-acl --exclude-table-data=sessions' > "$dump"
    [ -s "$dump" ] || die "database dump is empty"
    log "Copying the database dump and stored PDFs to the NAS"
    nas "mkdir -p '$DATA/restore' '$DATA/statements'"
    nas "cat > '$DATA/restore/finance.dump'" < "$dump"
    (cd "$repo/data/statements" && find . -maxdepth 1 -type f -name '*.pdf' -print0 |
      COPYFILE_DISABLE=1 tar --null -T - -czf -) | nas "tar -xzf - -C '$DATA/statements'"
    # Verify the copy arrived intact before anything is restored.
    local mac_sz nas_sz mac_n nas_n
    mac_sz="$(wc -c < "$dump" | tr -d ' ')"; nas_sz="$(nas "wc -c < '$DATA/restore/finance.dump'" | tr -d ' ')"
    [ "$mac_sz" = "$nas_sz" ] || die "database dump size differs on the NAS ($nas_sz vs $mac_sz bytes)"
    mac_n="$(find "$repo/data/statements" -maxdepth 1 -type f -name '*.pdf' | wc -l | tr -d ' ')"
    nas_n="$(nas "find '$DATA/statements' -maxdepth 1 -type f -name '*.pdf' | wc -l" | tr -d ' ')"
    [ "$nas_n" -ge "$mac_n" ] || die "only $nas_n of $mac_n PDFs reached the NAS"
    echo "Copied: dump $mac_sz bytes, $nas_n PDFs."
    remote_args+=(--restore)
  fi

  log "Running the NAS half with sudo (enter your DSM password)"
  local quoted="" a
  for a in "${remote_args[@]+"${remote_args[@]}"}"; do quoted+=" $(printf '%q' "$a")"; done
  ssh -t "${SSH_OPTS[@]}" "$NAS" "sudo bash '$APP_DIR/scripts/deploy-nas.sh' --on-nas$quoted"
}

if [ "${1:-}" = "--on-nas" ]; then
  shift
  [ "$(id -u)" = 0 ] || die "--on-nas must run as root"
  on_nas "$@"
else
  on_mac "$@"
fi
