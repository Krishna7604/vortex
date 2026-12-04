# identity

- `identity.controller.ts`: `GET /v1/whoami` (client key → `{ client }`), `GET /v1/admin/whoami` (admin key → `{ role: 'admin' }`). For verifying credentials; no side effects.
