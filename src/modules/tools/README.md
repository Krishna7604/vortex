# tools

The single tool-calling path (spec: docs/tool-contract.md).

- `tools.repository.ts`: providers/tools (query builder; writes accept a transaction).
- `tool-signature.ts`: canonical string + HMAC (`v1=`), shared test vector in `__tests__/`.
- `services/schema-validator.service.ts`: Ajv JSON Schema 2020-12 (`checkSchema`, cached `validate`).
- `services/access-policy.service.ts`: `AccessPolicy.canUseTool`: THE who-may-use-what decision (owner only for now).
- `services/tool-executor.service.ts`: access → args → adapter (retry once on transient errors) → result. Never throws.
- `adapters/http-tool.adapter.ts`: kind `http` (secret resolution, signing, 1 MB cap, no redirects).
- `types/`, `constants/`, `__tests__/`.
