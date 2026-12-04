#!/usr/bin/env bash
# Stores (or replaces) a secret for the calling app. The value is read from
# stdin so it never appears in shell history or process lists.
#
#   VORTEX_KEY=vx_... ./scripts/set-secret.sh tool-signing < secret.txt
#   printf %s "$VALUE" | VORTEX_KEY=vx_... ./scripts/set-secret.sh tool-signing
#
# Needs a key with the `manage` scope. Optional: VORTEX_URL (default http://localhost:3200).
set -euo pipefail
: "${VORTEX_KEY:?set VORTEX_KEY to an API key with the manage scope}"
NAME="${1:?usage: set-secret.sh <name> < value}"
VORTEX_URL="${VORTEX_URL:-http://localhost:3200}"
VALUE="$(cat)"
BODY=$(node -e 'process.stdout.write(JSON.stringify({ value: process.argv[1] }))' "$VALUE")
curl -sS --fail-with-body -X PUT "$VORTEX_URL/v1/registry/secrets/$NAME" \
  -H "Authorization: Bearer $VORTEX_KEY" -H 'content-type: application/json' --data-binary @- <<<"$BODY"
echo
