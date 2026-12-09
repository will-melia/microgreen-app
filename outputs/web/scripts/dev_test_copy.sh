#!/bin/bash
# Runs a SEPARATE copy of the app for trying things out: its own database (microgreen_trial), API on 3002, pages on 5174.
# Your real data (database "microgreen", port 5173) is never touched.
#   scripts/dev_test_copy.sh setup   create + fill the trial database (a made-up farm)   sign in: trial@example.com / see TRIAL_PASSWORD
#   scripts/dev_test_copy.sh api     start the API          scripts/dev_test_copy.sh web   start the pages
set -euo pipefail
cd "$(dirname "$0")/.."
export DATABASE_URL="postgresql://$(whoami)@localhost:5432/microgreen_trial" PORT=3002 APP_ORIGIN=http://localhost:5174 API_URL=http://localhost:3002
export RESEND_API_KEY= GOOGLE_CLIENT_ID= GOOGLE_CLIENT_SECRET=          # the trial copy never sends email
TRIAL_PASSWORD="trial-greens-4471-harvest"                               # made-up, only works on the trial database
case "${1:-}" in
  setup)
    dropdb --if-exists microgreen_trial && createdb microgreen_trial
    npm run -s db:migrate
    node server/db/seed-crops.js
    AUTH_PASSWORD="$TRIAL_PASSWORD" node server/cli.js create-owner trial@example.com "Trial Grower"
    node scripts/seed_test_data.js --email trial@example.com
    node scripts/seed_test_products.js --email trial@example.com ;;
  api) exec node --watch server/index.js ;;
  # a build (rebuilt on every change) instead of a second dev server: two Vite dev servers would share one cache
  web)
    OUT="${TMPDIR:-/tmp}/microgreen-trial-dist"
    npx vite build --outDir "$OUT" --emptyOutDir --logLevel warn
    npx vite build --outDir "$OUT" --emptyOutDir --watch --logLevel warn &
    trap 'kill %1 2>/dev/null' EXIT
    npx vite preview --outDir "$OUT" --host localhost --port 5174 --strictPort ;;
  *) echo "usage: $0 setup|api|web"; exit 1 ;;
esac
