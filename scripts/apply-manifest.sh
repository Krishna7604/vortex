#!/usr/bin/env bash
# Applies an app's vortex.manifest.json (its providers + tools) to Vortex.
# Idempotent; never deletes. Use --plan to see the diff without writing.
#
#   VORTEX_KEY=vx_... ./scripts/apply-manifest.sh path/to/vortex.manifest.json [--plan]
#
# Needs a key with the `manage` scope for the manifest's client.
# Optional: VORTEX_URL (default http://localhost:3200).
set -euo pipefail
: "${VORTEX_KEY:?set VORTEX_KEY to an API key with the manage scope}"
FILE="${1:?usage: apply-manifest.sh <manifest.json> [--plan]}"
VORTEX_URL="${VORTEX_URL:-http://localhost:3200}"
QUERY=""
[ "${2:-}" = "--plan" ] && QUERY="?plan=1"
curl -sS --fail-with-body -X PUT "$VORTEX_URL/v1/registry/apply$QUERY" \
  -H "Authorization: Bearer $VORTEX_KEY" -H 'content-type: application/json' --data-binary "@$FILE" \
  | node -e 'let s="";process.stdin.on("data",d=>s+=d).on("end",()=>console.log(JSON.stringify(JSON.parse(s),null,2)))'
