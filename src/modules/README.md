# modules

| Module | What |
|---|---|
| `database/` | Drizzle schema, global `DRIZZLE` provider, production migrator |
| `clients/` | Clients (apps), API keys (issue/resolve/revoke, cache), `ClientAuthGuard`, `@RequireScopes()` |
| `secrets/` | `SecretsService`: `secret_ref` parsing/resolution, AES-256-GCM client secrets |
| `tools/` | Tool registry access, JSON Schema validation, `AccessPolicy`, adapters, `ToolExecutorService` |
| `gateway/` | `LlmGatewayService`: LLM providers, chain, capability matrix |
| `agents/` | Agent definitions: validator, revisions, template/args-mapping/dependency/call-graph/idPath helpers, definition JSON Schema + graph builder (S5) |
| `runtime/` | `RuntimeService` (runs, CHAT turns, dry-runs), `POST /v1/runs`, `GET /v1/runs/:id` |
| `sessions/` | CHAT agents: `/v1/sessions*`, turn lock, memory window, encrypted transcript, retention purge |
| `registry/` | Provider/tool/agent routes for apps, manifest apply, catalog, test calls; editor APIs: `/v1/schema/agent-definition`, agent validate, definition graph |
| `admin/` | `/v1/admin/*`: clients, keys, the registry for any client, dry-runs, validate/graph/schema for any client |
| `health/`, `identity/` | `/v1/health`, `/v1/whoami`, `/v1/admin/whoami` |

Next: MailMole's mailbox chat (uses S1–S4), then another integration and the Vortex frontend (uses S5). Still open: plans/platform-generalization.md second group (provider-kit, grants + subject links, more adapters, budgets).
