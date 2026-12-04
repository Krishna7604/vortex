# crypto

- `sealed-box.ts`: `seal()` / `open()`: AES-256-GCM with associated data (AAD) binding each value to where it belongs. Used by `SecretsService` (client secrets, AAD `<ownerClientId>:<name>`) and session transcripts (AAD `<sessionId>:<seq>`), both keyed by `SECRETS_ENCRYPTION_KEY`.
