# admin

`/v1/admin/*` for the platform admin (env `ADMIN_KEY_HASH`).

- `controllers/clients.controller.ts`: clients, keys (issue once / revoke), a client's secrets, manifest apply for any client.
- `controllers/registry-admin.controller.ts`: every client's providers/tools (same `RegistryService` rules + `env:` secrets), test calls; agents incl. validate and dry-run; the definition graph (`?client=`) and schema.
- `dto/`: zod bodies for clients and keys.
