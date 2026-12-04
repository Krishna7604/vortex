# clients

Apps using Vortex and their API keys. Global module (the guard is used everywhere).

- `clients.repository.ts`: clients + keys (query builder).
- `services/clients.service.ts`: create/update (key rules, reserved names), views, issue keys; suspension evicts cached keys.
- `services/api-keys.service.ts`: `vx_<prefix>_<secret>` keys, sha256 only, resolve with a 30 s cache (hits and misses), revoke (immediate here), throttled `last_used_at`.
- `client-auth.guard.ts`: 401 bad key, 403 suspended / missing scope; sets `req.vortexClient`.
- `require-scopes.decorator.ts`: `@RequireScopes('manage')`.
- `constants/`, `types/`, `__tests__/`.
