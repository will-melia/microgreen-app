#!/bin/sh
# Puts the app's secret settings on the clipboard, ready to paste into Railway, and gives the farm website its copy of
# the shared secret. Nothing secret is printed or saved to a file.  Usage: sh go_live_secrets.sh <the live .env>
set -eu
env_file=${1:?give the path of the live .env}
get() { grep -m1 "^$1=" "$env_file" || { echo "Missing $1 in $env_file" >&2; exit 1; }; }

proxy=$(openssl rand -hex 32)
key=$(node -e "process.stdout.write(require('node:crypto').generateKeyPairSync('ed25519').privateKey.export({type:'pkcs8',format:'pem'}).trim().split('\n').join('\\\\n'))")
block=$(get RESEND_API_KEY; get OPENROUTER_API_KEY; get GOOGLE_CLIENT_SECRET
  printf 'PROXY_SECRET=%s\n' "$proxy"; printf 'AUTH_JWT_PRIVATE_KEY="%s"\n' "$key")

printf '%s' "$proxy" | wrangler pages secret put TRACKER_SECRET --project-name curriott-hill-microgreens > /dev/null
printf '\n%s\n' "$block" | pbcopy
echo "Copied. In Railway: tracker > Variables > Raw Editor, click after the last line, paste, Update Variables."
