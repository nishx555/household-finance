#!/usr/bin/env bash
#
# publish-public.sh [--dry-run] [--message MSG]
#
# Publishes the private finance-app to its public mirror. It NEVER pushes the
# private repo or its history: it exports the committed private main HEAD with
# `git archive` (no .git), applies the export-only owner-literal transform,
# runs the leak gate and the full test suite inside the export, then syncs the
# export into the public working copy and commits + pushes that.
#
#   --dry-run       do everything except the public commit and push; print the
#                   diff stat of the export against the public tree WITHOUT
#                   modifying the public working copy.
#   --message MSG   commit message for the public commit (required for a real
#                   publish; may also be set via the MESSAGE env var).
#
# Configuration (env overridable; defaults avoid machine-specific literals):
#   SRC_REPO      private repo root            (default: this script's repo)
#   PUBLIC_REPO   public working copy          (default: $HOME/.../household-finance-public)
#   BRANCH        private branch to export     (default: main)
#   DENYLIST      external denylist file       (default: $HOME/.../publish/denylist.txt)
#   ALLOWLIST     external allowlist file      (default: $HOME/.../publish/allowlist.txt)
#   PUBLISH_CONFIG external owner/identity cfg  (default: $HOME/.../publish/publish.config)
#   PYTHON        python with pytest           (default: SRC_REPO/worker/.venv/bin/python, else python3)
#
set -euo pipefail

SELF="$(basename "$0")"
SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"

PUB_BASE="$HOME/Documents/workspace"
AGENTS="$PUB_BASE/.agents/tasks/finance-app-m1/publish"

SRC_REPO="${SRC_REPO:-$(git -C "$SCRIPT_DIR" rev-parse --show-toplevel)}"
PUBLIC_REPO="${PUBLIC_REPO:-$PUB_BASE/household-finance-public}"
BRANCH="${BRANCH:-main}"
DENYLIST="${DENYLIST:-$AGENTS/denylist.txt}"
ALLOWLIST="${ALLOWLIST:-$AGENTS/allowlist.txt}"
PUBLISH_CONFIG="${PUBLISH_CONFIG:-$AGENTS/publish.config}"

DRY_RUN=0
MESSAGE="${MESSAGE:-}"

while [ $# -gt 0 ]; do
  case "$1" in
    --dry-run)    DRY_RUN=1; shift;;
    --message)    MESSAGE="${2:?--message needs a value}"; shift 2;;
    --message=*)  MESSAGE="${1#*=}"; shift;;
    -h|--help)
      sed -n '2,30p' "$0" | sed 's/^# \{0,1\}//'; exit 0;;
    *) echo "$SELF: unknown argument: $1" >&2; exit 2;;
  esac
done

log()  { printf '\033[1m[publish]\033[0m %s\n' "$*"; }
fail=0
note_fail() {
  # In a real publish any failure is fatal (abort before touching the public
  # repo). In a dry-run, record it and keep going so the report is complete.
  echo "$SELF: STEP FAILED: $*" >&2
  if [ "$DRY_RUN" -eq 1 ]; then fail=1; else exit 1; fi
}

# --- preflight ---
[ -d "$SRC_REPO/.git" ]  || { echo "$SELF: SRC_REPO is not a git repo: $SRC_REPO" >&2; exit 2; }
[ -d "$PUBLIC_REPO/.git" ] || { echo "$SELF: PUBLIC_REPO is not a git repo: $PUBLIC_REPO" >&2; exit 2; }
[ -f "$DENYLIST" ]       || { echo "$SELF: denylist not found: $DENYLIST" >&2; exit 2; }
[ -f "$PUBLISH_CONFIG" ] || { echo "$SELF: publish config not found: $PUBLISH_CONFIG" >&2; exit 2; }
if [ "$DRY_RUN" -eq 0 ] && [ -z "$MESSAGE" ]; then
  echo "$SELF: a commit --message is required for a real publish" >&2; exit 2
fi

# owner literals + identity come from the EXTERNAL config so they never live in
# committed code.
# shellcheck disable=SC1090
. "$PUBLISH_CONFIG"
: "${OWNER_LIT_A:?missing OWNER_LIT_A in $PUBLISH_CONFIG}"
: "${OWNER_LIT_B:?missing OWNER_LIT_B in $PUBLISH_CONFIG}"
: "${PUBLISH_AUTHOR_NAME:?missing PUBLISH_AUTHOR_NAME in $PUBLISH_CONFIG}"
: "${PUBLISH_AUTHOR_EMAIL:?missing PUBLISH_AUTHOR_EMAIL in $PUBLISH_CONFIG}"

PYTHON="${PYTHON:-}"
if [ -z "$PYTHON" ]; then
  if [ -x "$SRC_REPO/worker/.venv/bin/python" ]; then PYTHON="$SRC_REPO/worker/.venv/bin/python"; else PYTHON="python3"; fi
fi

EXPORT="$(mktemp -d "${TMPDIR:-/tmp}/publish-export.XXXXXX")"
trap 'rm -rf "$EXPORT"' EXIT

if [ "$DRY_RUN" -eq 1 ]; then log "DRY RUN — no commit, no push, public repo untouched"; fi

# --- 1. export committed private HEAD (no history, no .git) ---
log "exporting $BRANCH from $SRC_REPO"
git -C "$SRC_REPO" archive --format=tar "$BRANCH" | tar -x -C "$EXPORT"

# --- 2. export-only transform: rewrite the old owner enum literals ---
# The private migrations/snapshots carry the two real owner literals; the
# public release replaces them with legacy_a / legacy_b in both quoted forms
# plus the 0007 comment. The literals are read from the external config, so
# this script never contains them.
log "applying owner-literal transform"
transform_file() {
  local f="$1"
  [ -f "$f" ] || return 0
  A="$OWNER_LIT_A" B="$OWNER_LIT_B" perl -0 -i -pe '
    my $a = quotemeta($ENV{A}); my $b = quotemeta($ENV{B});
    s/'\''$a'\''/'\''legacy_a'\''/g; s/'\''$b'\''/'\''legacy_b'\''/g;   # '\''x'\'' single-quoted
    s/"$a"/"legacy_a"/g;            s/"$b"/"legacy_b"/g;                 # "x" double-quoted
  ' "$f"
}
# 0007 also carries the two literals as bare words in its header comment
# (e.g. "<A> -> person_a"); those are rewritten too, literals read from config.
transform_0007_comment() {
  local f="$1"
  [ -f "$f" ] || return 0
  A="$OWNER_LIT_A" B="$OWNER_LIT_B" perl -i -pe '
    if (/^--/) {   # comment lines only
      my $a = quotemeta($ENV{A}); my $b = quotemeta($ENV{B});
      s/\b$a\b(?= ->)/legacy_a/g; s/\b$b\b(?= ->)/legacy_b/g;
    }
  ' "$f"
}
for f in "$EXPORT"/packages/db/migrations/0000_*.sql \
         "$EXPORT/packages/db/migrations/0007_owner_person_slots.sql" \
         "$EXPORT/packages/db/migrations/meta/0000_snapshot.json" \
         "$EXPORT/packages/db/migrations/meta/0001_snapshot.json" \
         "$EXPORT/packages/db/migrations/meta/0002_snapshot.json"; do
  transform_file "$f"
done
transform_0007_comment "$EXPORT/packages/db/migrations/0007_owner_person_slots.sql"

# --- 3. leak gate ---
log "running leak gate (check-public.sh)"
if "$SCRIPT_DIR/check-public.sh" "$EXPORT" --denylist "$DENYLIST" --allowlist "$ALLOWLIST"; then
  log "leak gate passed"
else
  note_fail "leak gate reported potential leaks (see report above)"
fi

# --- 4. node build/test in the export ---
log "npm ci"
( cd "$EXPORT" && npm ci ) || note_fail "npm ci failed"
log "npm run typecheck"
( cd "$EXPORT" && npm run typecheck ) || note_fail "typecheck failed"
log "npm run lint"
( cd "$EXPORT" && npm run lint ) || note_fail "lint failed"
log "npm test"
( cd "$EXPORT" && npm test ) || note_fail "npm test failed"

# --- 5. worker pytest with PYTHONPATH pointed at the export ---
log "worker pytest (PYTHONPATH=$EXPORT/worker)"
if [ -f "$EXPORT/worker/pyproject.toml" ]; then
  ( cd "$EXPORT/worker" && PYTHONPATH="$EXPORT/worker" "$PYTHON" -m pytest -q ) || note_fail "worker pytest failed"
else
  log "no worker/ in export, skipping pytest"
fi

# --- 6. sync + diff stat against the public repo ---
# Build/test output created while verifying the export must never reach the
# public copy (it is gitignored there too; excluding it keeps the diff honest).
RSYNC_EXCL=(--exclude='.git/' --exclude='node_modules/' --exclude='__pycache__/' --exclude='*.pyc'
  --exclude='.pytest_cache/' --exclude='*.tsbuildinfo' --exclude='.next*/' --exclude='test-results*/')
if [ "$DRY_RUN" -eq 1 ]; then
  log "diff stat: export vs public (checksum compare, public left untouched)"
  # -n dry-run, -i itemize, -c checksum: list every content create/update/delete
  # a real sync would make, ignoring mtime-only noise, without modifying public.
  diff_out="$(rsync -rlptnic --delete "${RSYNC_EXCL[@]}" "$EXPORT"/ "$PUBLIC_REPO"/ \
    | grep -vE '^\.[df]' || true)"
  if [ -n "$diff_out" ]; then
    printf '%s\n' "$diff_out"
    log "$(printf '%s\n' "$diff_out" | grep -c .) path(s) would change in the public repo"
  else
    log "export content is identical to the public repo"
  fi
  log "dry-run complete (fail=$fail)"
  exit "$fail"
fi

# --- real publish from here ---
log "syncing export into public working copy"
rsync -rlpt --delete "${RSYNC_EXCL[@]}" "$EXPORT"/ "$PUBLIC_REPO"/

log "committing in public repo as $PUBLISH_AUTHOR_NAME"
git -C "$PUBLIC_REPO" add -A
GIT_AUTHOR_NAME="$PUBLISH_AUTHOR_NAME"   GIT_AUTHOR_EMAIL="$PUBLISH_AUTHOR_EMAIL" \
GIT_COMMITTER_NAME="$PUBLISH_AUTHOR_NAME" GIT_COMMITTER_EMAIL="$PUBLISH_AUTHOR_EMAIL" \
  git -C "$PUBLIC_REPO" commit -m "$MESSAGE"

log "pushing public repo over HTTPS via gh credential helper"
# Explicit refspec: the public copy has no upstream configured, and a bare
# `git push` would refuse (or pick the wrong branch).
git -C "$PUBLIC_REPO" -c credential.helper= -c 'credential.helper=!gh auth git-credential' \
  push origin HEAD:main

log "publish complete"
