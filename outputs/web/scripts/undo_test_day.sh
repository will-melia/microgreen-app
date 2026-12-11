#!/bin/bash
# Undo a test of the day control: put the database back as it was just before the day was first moved (server/testclock.js).
# EVERYTHING saved since then is lost, for every account. Usage: scripts/undo_test_day.sh [backup file]   (default: the newest)
set -euo pipefail
cd "$(dirname "$0")/.."
url="${DATABASE_URL:-$(sed -n 's/^DATABASE_URL=//p' .env | tr -d "\"'")}"
db="$(psql -d "$url" -Atc 'select current_database()')"
file="${1:-$(ls -t "../../backups/$db"-before-test-day-*.dump 2>/dev/null | head -1 || true)}"
[ -f "$file" ] || { echo "No test day backup of '$db' found."; exit 1; }
# a new backup is made each time the day leaves the real one, so after several goes the first is the one from before any testing
echo "Test day backups, newest first:"
ls -t "../../backups/$db"-before-test-day-*.dump 2>/dev/null | sed 's#.*/#  #' || true
echo "Put '$db' back to: $(basename "$file")"
echo "Everything saved since that backup will be lost."
read -r -p "Type yes to carry on: " answer
[ "$answer" = yes ] || { echo "Nothing changed."; exit 1; }
pg_restore --clean --if-exists --no-owner --single-transaction --dbname="$url" "$file"
echo "Done. Reload the app (you may be asked to sign in again)."
