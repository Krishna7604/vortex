# auth

- `key-hash.ts`: `hashKey` (sha256), `safeEqualHex` (constant-time), `bearerToken`.
- `admin-auth.guard.ts`: admin API; matches `ADMIN_KEY_HASH`.
- `current-client.decorator.ts`: `@CurrentClient()` for routes guarded by `ClientAuthGuard` (modules/clients).
- `types/`, `constants/`: request typing and header constants.
- `__tests__/`: unit tests for the key helpers.
