#!/bin/sh
# Turns on real payments for the online tracker: makes the price, the customer portal and the webhook in your LIVE Stripe
# account, then copies the lines Railway needs to the clipboard. Your key is typed at a hidden prompt and not saved.
#   sh scripts/stripe_live.sh
set -eu
cd "$(dirname "$0")/.."
url="${APP_ORIGIN:-https://www.curriotthillfarm.co.uk/tracker}"

printf 'Paste your Stripe LIVE secret key (starts sk_live_, stays hidden) and press Return: '
stty -echo 2>/dev/null || true
trap 'stty echo 2>/dev/null || true' EXIT INT TERM
read -r key
stty echo 2>/dev/null || true
echo
case "$key" in
  sk_live_* | rk_live_*) ;;
  *) echo "That is not a live key. In Stripe, turn test mode off and copy the secret key." >&2; exit 1 ;;
esac

out=$(APP_ORIGIN="$url" STRIPE_SECRET_KEY="$key" node scripts/stripe_setup.js --live "--webhook=$url/api/stripe/webhook")
printf '%s\n' "$out" | grep -E '^(Stripe|Made|Found|Updated|The webhook)' || true   # never the secret lines
{ printf 'STRIPE_SECRET_KEY=%s\n' "$key"; printf '%s\n' "$out" | grep '^STRIPE_'; } | pbcopy

echo
echo "Copied. In Railway: tracker, Variables, Raw Editor, paste after the last line, Update Variables."
if ! printf '%s\n' "$out" | grep -q '^STRIPE_WEBHOOK_SECRET='; then
  echo "The webhook was already there, so also add STRIPE_WEBHOOK_SECRET from Stripe (Workbench, Webhooks, signing secret)."
fi
