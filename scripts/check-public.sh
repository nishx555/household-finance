#!/usr/bin/env bash
#
# check-public.sh <dir> [--denylist FILE] [--allowlist FILE]
#
# Leak gate for the public release. Scans a tree (normally a fresh export of
# the private repo) and fails if it finds private data that must never be
# published. It reports a masked location for every hit (which rule and
# where), never the matched text, so the report itself is safe to paste.
#
# Rules:
#   - denylist terms         any term from the EXTERNAL --denylist file
#                            (reported by the term's 1-based index, not text).
#                            The denylist stays external and is never copied
#                            into the repo.
#   - 7+ digit runs          long numeric runs (account/company numbers, etc.)
#                            unless the exact value is in the allowlist, or the
#                            file is exempted there (digitpath). Digits inside
#                            an allowed e-mail address are ignored.
#   - disallowed e-mails     any e-mail whose domain is not example.com,
#                            *.local, or users.noreply.github.com.
#   - absolute home paths    machine-specific user home-directory prefixes.
#   - *.ts.net hostnames     concrete Tailscale hostnames; <placeholder> forms
#                            (e.g. <nas>.<tailnet>.ts.net) are allowed.
#   - forbidden files        any .env (except .env.example), .pdf, .dump, or
#                            file under a .agents path.
#
# The allowlist file (external) carries the known-good exceptions, one per
# line, '#' comments allowed, fields split on '|':
#   term|<text>|<path-substring>   allow a denylist term in matching paths
#   digits|<value>                 allow an exact 7+ digit value anywhere
#   digitpath|<path-substring>     skip the digit rule for matching paths
#
# Known allowed matches shipped in the default allowlist: the author name in
# LICENSE and README, and the utility institution marker in the parsers.
#
set -euo pipefail

SELF="$(basename "$0")"
DENYLIST_DEFAULT="$HOME/Documents/workspace/.agents/tasks/finance-app-m1/publish/denylist.txt"
ALLOWLIST_DEFAULT="$HOME/Documents/workspace/.agents/tasks/finance-app-m1/publish/allowlist.txt"

usage() {
  cat <<EOF
Usage: $SELF <dir> [--denylist FILE] [--allowlist FILE]

Scans <dir> for private data before a public release and exits non-zero with a
masked report if anything is found.

  --denylist FILE   external denylist of forbidden terms
                    (default: \$HOME/.../publish/denylist.txt)
  --allowlist FILE  external allowlist of known-good exceptions
                    (default: \$HOME/.../publish/allowlist.txt; optional)
  -h, --help        show this help
EOF
}

DENYLIST="$DENYLIST_DEFAULT"
ALLOWLIST="$ALLOWLIST_DEFAULT"
TARGET=""

while [ $# -gt 0 ]; do
  case "$1" in
    --denylist)   DENYLIST="${2:?--denylist needs a value}"; shift 2;;
    --denylist=*) DENYLIST="${1#*=}"; shift;;
    --allowlist)   ALLOWLIST="${2:?--allowlist needs a value}"; shift 2;;
    --allowlist=*) ALLOWLIST="${1#*=}"; shift;;
    -h|--help)    usage; exit 0;;
    --)           shift; break;;
    -*)           echo "$SELF: unknown option: $1" >&2; usage >&2; exit 2;;
    *)            if [ -z "$TARGET" ]; then TARGET="$1"; else echo "$SELF: unexpected argument: $1" >&2; exit 2; fi; shift;;
  esac
done
if [ -z "$TARGET" ] && [ $# -gt 0 ]; then TARGET="$1"; fi

[ -n "$TARGET" ]   || { echo "$SELF: a target <dir> is required" >&2; usage >&2; exit 2; }
[ -d "$TARGET" ]   || { echo "$SELF: not a directory: $TARGET" >&2; exit 2; }
[ -f "$DENYLIST" ] || { echo "$SELF: denylist not found: $DENYLIST" >&2; exit 2; }
if [ -n "$ALLOWLIST" ] && [ ! -f "$ALLOWLIST" ]; then
  echo "$SELF: warning: allowlist not found, continuing without it: $ALLOWLIST" >&2
  ALLOWLIST=""
fi

WORK="$(mktemp -d "${TMPDIR:-/tmp}/check-public.XXXXXX")"
trap 'rm -rf "$WORK"' EXIT

# File list, null-delimited, pruning version-control and build dirs.
find "$TARGET" \
  \( -type d \( -name .git -o -name node_modules -o -name __pycache__ -o -name .pytest_cache -o -name .next -o -name .next-preview \) -prune \) \
  -o -type f -print0 > "$WORK/files"

cat > "$WORK/scan.pl" <<'PERL_EOF'
use strict;
use warnings;

# --- load denylist (index = 1-based line number; blanks skipped) ---
my @terms;
open(my $df, '<', $ENV{DENYLIST}) or die "cannot read denylist: $!\n";
{
  my $i = 0;
  while (my $l = <$df>) { $i++; $l =~ s/\r?\n\z//; next if $l =~ /^\s*$/; push @terms, [$i, $l]; }
}
close $df;
my $any_term;
if (@terms) { my $alt = join('|', map { quotemeta($_->[1]) } @terms); $any_term = qr/$alt/; }

# --- load allowlist ---
my (%digit_allow, @term_allow, @digit_path);
if ($ENV{ALLOWLIST} && -f $ENV{ALLOWLIST}) {
  open(my $af, '<', $ENV{ALLOWLIST}) or die "cannot read allowlist: $!\n";
  while (my $l = <$af>) {
    $l =~ s/\r?\n\z//;
    next if $l =~ /^\s*$/ || $l =~ /^\s*#/;
    my @f = split /\|/, $l;
    if    ($f[0] eq 'digits'    && defined $f[1]) { $digit_allow{$f[1]} = 1; }
    elsif ($f[0] eq 'digitpath' && defined $f[1]) { push @digit_path, $f[1]; }
    elsif ($f[0] eq 'term'      && defined $f[1] && defined $f[2]) { push @term_allow, [$f[1], $f[2]]; }
  }
  close $af;
}

my $email_re       = qr/[A-Za-z0-9._%+-]+\@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/;
my $email_allow_re = qr/\A[A-Za-z0-9._%+-]+\@(?:example\.com|[A-Za-z0-9.-]+\.local|users\.noreply\.github\.com)\z/;
my $email_strip_re = qr/[A-Za-z0-9._%+-]+\@(?:example\.com|[A-Za-z0-9.-]+\.local|users\.noreply\.github\.com)/;

my $n = 0;

local $/ = "\0";
while (my $file = <STDIN>) {
  chomp $file;
  next if $file eq '';

  # --- forbidden files (by path/name, content not scanned) ---
  (my $base = $file) =~ s!.*/!!;
  if ($file =~ m!(?:^|/)\.agents(?:/|$)!) { print "VIOLATION|forbidden-file (.agents)|$file\n"; $n++; next; }
  if ($base eq '.env' || ($base =~ /^\.env\./ && $base ne '.env.example')) { print "VIOLATION|forbidden-file (.env)|$file\n"; $n++; next; }
  if ($base =~ /\.pdf$/i)  { print "VIOLATION|forbidden-file (.pdf)|$file\n";  $n++; next; }
  if ($base =~ /\.dump$/i) { print "VIOLATION|forbidden-file (.dump)|$file\n"; $n++; next; }

  # --- read content; skip binary ---
  my $data = do { local $/; open(my $fh, '<:raw', $file) or next; <$fh> };
  next unless defined $data;
  next if index($data, "\0") >= 0;

  my $skip_digits = 0;
  for my $p (@digit_path) { if (index($file, $p) >= 0) { $skip_digits = 1; last; } }

  my $ln = 0;
  for my $line (split /\n/, $data, -1) {
    $ln++;

    # denylist terms
    if ($any_term && $line =~ $any_term) {
      for my $t (@terms) {
        next if index($line, $t->[1]) < 0;
        my $allowed = 0;
        for my $a (@term_allow) { if ($a->[0] eq $t->[1] && index($file, $a->[1]) >= 0) { $allowed = 1; last; } }
        next if $allowed;
        print "VIOLATION|denylist term #$t->[0]|$file:$ln\n"; $n++;
      }
    }

    # e-mail addresses
    while ($line =~ /($email_re)/g) {
      my $e = $1;
      next if $e =~ $email_allow_re;
      print "VIOLATION|disallowed-email|$file:$ln\n"; $n++;
    }

    # absolute home-directory paths (needle assembled so it is not a literal here)
    my $home_needle = '/' . 'Users' . '/';
    if (index($line, $home_needle) >= 0) { print "VIOLATION|users-path|$file:$ln\n"; $n++; }

    # concrete *.ts.net hostnames (placeholder <...> forms are not matched)
    if ($line =~ /[A-Za-z0-9-]+\.ts\.net/) { print "VIOLATION|tailnet-host|$file:$ln\n"; $n++; }

    # 7+ digit runs (ignore digits inside an allowed e-mail)
    unless ($skip_digits) {
      my $stripped = $line;
      $stripped =~ s/$email_strip_re//g;
      while ($stripped =~ /([0-9]{7,})/g) {
        my $d = $1;
        next if $digit_allow{$d};
        print "VIOLATION|digit-run (" . length($d) . " digits)|$file:$ln\n"; $n++;
      }
    }
  }
}

print "TOTAL|$n\n";
PERL_EOF

DENYLIST="$DENYLIST" ALLOWLIST="$ALLOWLIST" perl "$WORK/scan.pl" < "$WORK/files" > "$WORK/out"

TOTAL="$(sed -n 's/^TOTAL|//p' "$WORK/out")"
TOTAL="${TOTAL:-0}"

if [ "$TOTAL" -eq 0 ]; then
  echo "check-public: OK — no leaks found in $TARGET"
  exit 0
fi

echo "check-public: FAIL — $TOTAL potential leak(s) in $TARGET" >&2
echo "(values are masked; rule and location only)" >&2
# Columns: rule | location
grep '^VIOLATION|' "$WORK/out" \
  | sed 's/^VIOLATION|//' \
  | awk -F'|' '{ printf "  %-28s %s\n", $1, $2 }' \
  | sort >&2
exit 1
