# secrets

- `secrets.service.ts`: `parseRef('env:NAME' | 'db:name')`, `put` (AES-256-GCM, AAD = owner:name), `listNames`, `resolve` (null when missing/undecryptable). Values are never returned or logged.
- `constants/`, `__tests__/`.
