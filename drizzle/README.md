# drizzle

Generated migrations (`NNNN_<name>.sql`) and snapshots (`meta/`). Committed; never edit an
applied migration. Generate with `npm run db:generate -- --name <name>`.

- `0000_init.sql`: enums and the 8 tables of plans/agent-runtime-v1.md § 8.
- `0001_drop_check_constraints.sql`: removes the 12 CHECKs (no-raw-SQL decision; rules moved to validators).
- `0002_expand_clients_keys_secrets.sql`: clients, API keys, secrets; provider owner/kind/secret_ref/config; tool scope (nullable owners, expand step).
- `0003_contract_owner_fks.sql`: drops `client_key`/`secret_env_var`, owners NOT NULL (after the backfill).
