#!/usr/bin/env bash
# Fails the build if a likely secret is committed or if a secret-like name is exposed to the browser.
set -euo pipefail
cd "$(dirname "$0")/.."
status=0
files=$(git ls-files 2>/dev/null || find . -type f -not -path './node_modules/*' -not -path './dist/*' -not -path './.git/*')

# 1. Secret-looking values (Meta tokens, JWTs, private keys, service role keys).
if echo "$files" | grep -v -E '^(scripts/secret-scan.sh|package-lock.json)$' | xargs grep -n -E \
  '(EAA[A-Za-z0-9]{40,}|-----BEGIN (RSA |EC )?PRIVATE KEY-----|eyJ[A-Za-z0-9_-]{20,}\.[A-Za-z0-9_-]{20,}\.[A-Za-z0-9_-]{20,}|sb_secret_[A-Za-z0-9_]+|AIza[0-9A-Za-z_-]{35})' 2>/dev/null; then
  echo "ERROR: possible secret committed (see above)"; status=1
fi

# 2. Server-only secrets must never be read through a VITE_ variable or appear in src/.
if grep -rn -E 'VITE_[A-Z_]*(SECRET|VERIFY_TOKEN|SERVICE_ROLE|ACCESS_TOKEN|PRIVATE)' src .env.example index.html vite.config.ts 2>/dev/null; then
  echo "ERROR: a secret-like name is exposed through VITE_*"; status=1
fi
if grep -rn -E 'META_APP_SECRET|META_VERIFY_TOKEN|SERVICE_ROLE_KEY|TOKEN_ENCRYPTION_KEY' src 2>/dev/null; then
  echo "ERROR: server secret referenced in frontend source"; status=1
fi

# 3. No unofficial WhatsApp libraries, no tokens in web storage.
if grep -n -i -E 'whatsapp-web\.js|baileys|@whiskeysockets' package.json; then
  echo "ERROR: unofficial WhatsApp library"; status=1
fi
if grep -rn -E "(localStorage|sessionStorage)\.setItem\([^)]*(access_token|page_token|accessToken)" src 2>/dev/null; then
  echo "ERROR: token written to web storage"; status=1
fi

[ "$status" -eq 0 ] && echo "secret scan: clean"
exit "$status"
