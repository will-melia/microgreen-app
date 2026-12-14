#!/bin/sh
# One dated copy of the database, keeping 30 days of them. Run it daily from a computer that is not the host:
#   DATABASE_URL='postgresql://...' sh scripts/backup.sh
# pg_dump must be at least as new as the database server.
set -eu
: "${DATABASE_URL:?Set DATABASE_URL to the database to copy}"
dir="${BACKUP_DIR:-$HOME/microgreen-backups}"
keep="${KEEP_DAYS:-30}"
umask 077
mkdir -p "$dir"
file="$dir/daily-$(date +%F-%H%M).dump"
pg_dump --format=custom --no-owner --no-privileges --file="$file.part" "$DATABASE_URL"
pg_restore --list "$file.part" > /dev/null
mv "$file.part" "$file"
find "$dir" -name 'daily-*.dump' -mtime +"$keep" -delete
echo "Saved $file"
