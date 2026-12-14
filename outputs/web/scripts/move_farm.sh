#!/bin/sh
# Copies the farm's data from this Mac into a new hosted database. The Mac copy is only read.
# It refuses if the hosted database already has an account in it.
set -eu
source_db=${SOURCE_DB:-microgreen}
if [ -z "${TARGET_URL:-}" ]; then
  printf 'Paste the DATABASE_PUBLIC_URL from Railway (it will not show), then press Return: '
  stty -echo; read -r TARGET_URL; stty echo; echo
fi
export PGSSLMODE="${PGSSLMODE:-require}"
q() { psql "$TARGET_URL" -v ON_ERROR_STOP=1 -tAqc "$1"; }

if [ "$(q "select to_regclass('public.users') is not null")" = t ]; then
  users=$(q 'select count(*) from public.users')
  [ "$users" = 0 ] || { echo "Stopped: the hosted database already holds $users account(s). Nothing was changed."; exit 1; }
fi
dir=$(mktemp -d); trap 'rm -rf "$dir"' EXIT
pg_dump --format=custom --no-owner --no-privileges -f "$dir/farm.dump" "$source_db"
q 'drop schema if exists public cascade'
q 'create schema public'
q "do \$\$ begin if not exists (select 1 from pg_roles where rolname = 'microgreen_app') then create role microgreen_app nologin noinherit; end if; end \$\$"
pg_restore --no-owner --no-privileges --exit-on-error -d "$TARGET_URL" "$dir/farm.dump"
q "select 'Moved: ' || (select count(*) from users) || ' accounts and ' || (select count(*) from plantings) || ' sowings.'"
