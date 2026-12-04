# scripts

- `generate-key.mjs`: `npm run keys:generate` prints a platform admin key and its `ADMIN_KEY_HASH`.
- `set-secret.sh`: `VORTEX_KEY=… ./scripts/set-secret.sh <name> < file` stores a secret for the key's app (value via stdin).
- `apply-manifest.sh`: `VORTEX_KEY=… ./scripts/apply-manifest.sh <vortex.manifest.json> [--plan]`.
