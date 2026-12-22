#!/usr/bin/env bash
# `npm run test:library -- <Books folder> [data.json]`: syncs a real Readest
# library in the Docker Obsidian and leaves the notes, notices and screenshots
# in a temp folder to look over. The library is mounted read-only. The optional
# data.json is the plugin settings to sync with.
set -euo pipefail

library=${1:?usage: npm run test:library -- <Readest Books folder> [data.json]}
settings=${2:-}
[ -f "$library/library.json" ] || { echo "No library.json in $library" >&2; exit 1; }
[ -z "$settings" ] || [ -f "$settings" ] || { echo "No such file: $settings" >&2; exit 1; }

# Outside the checkout, since the notes quote the books.
TMPDIR=${TMPDIR:-/tmp}
out=$(mktemp -d "${TMPDIR%/}/readest-library-check.XXXXXX")
[ -z "$settings" ] || cp "$settings" "$out/settings.json"

READEST_LIBRARY=$(cd "$library" && pwd)
export READEST_LIBRARY READEST_CHECK_OUT="$out"
export OBSIDIAN_VERSIONS="${OBSIDIAN_VERSIONS:-latest/earliest}"
status=0
bash "$(dirname "$0")/docker.sh" || status=$?
echo "Output: $out"
exit "$status"
