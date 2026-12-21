#!/usr/bin/env bash
# Local end-to-end run: a real Worker (workerd + D1) on 8787 against mock Microsoft + SES on 8799. WIPES .wrangler/e2e-state.
set -euo pipefail
cd "$(dirname "$0")/.."
STATE=.wrangler/e2e-state
rm -rf "$STATE"; mkdir -p "$STATE"
node tools/copy-vendor.mjs >/dev/null
KEY=$(node -e "console.log(require('crypto').randomBytes(32).toString('base64'))")
node_modules/.bin/wrangler d1 migrations apply DB --local --persist-to "$STATE" >/dev/null
node tools/breakglass.mjs --local --persist-to "$STATE" --username e2e-breakglass --out "$STATE/bg.json" >/dev/null
node test/mock-services.mjs & MOCK=$!
node_modules/.bin/wrangler dev --infer-origin-from-routes=false --port 8787 --ip 127.0.0.1 --persist-to "$STATE" \
  --var "ENCRYPTION_KEY:$KEY" \
  --var "OIDC_AUTHORITY_BASE:http://localhost:8799" --var "SES_ENDPOINT:http://localhost:8799" --var "GRAPH_BASE:http://localhost:8799" --var "TURNSTILE_VERIFY_URL:http://localhost:8799/turnstile/siteverify" > "$STATE/dev.log" 2>&1 & DEV=$!
cleanup() { kill $MOCK $DEV 2>/dev/null || true; wait 2>/dev/null || true; }
trap cleanup EXIT
for i in $(seq 1 60); do curl -s -o /dev/null http://127.0.0.1:8787/auth/status && break; sleep 1; done
node test/e2e.mjs || { echo "--- worker log ---"; tail -40 "$STATE/dev.log"; exit 1; }
