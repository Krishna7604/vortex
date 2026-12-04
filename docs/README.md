# Docs

Current state of Vortex. Plans and history live in [../plans](../plans/README.md).

| File | What |
|---|---|
| [architecture.md](./architecture.md) | The one-center model: clients, keys/scopes, registry, secrets, access rules, tool calls, the runtime (agent calls, streaming, sessions, artifacts), editors, config |
| [database.md](./database.md) | Drizzle setup, schema overview, migrations workflow, no-raw-SQL rule |
| [tool-contract.md](./tool-contract.md) | How Vortex calls app tools: headers, HMAC signature + test vector, responses, provider rules, error codes |
| [api.md](./api.md) | Every endpoint: keys/scopes, catalog, app registry + manifests, runs + streaming, sessions (CHAT), agent definition, editor APIs (schema, validate, graph), admin; onboarding a new app |
| [learn/](./learn/index.html) | **Interactive chapters**: every build phase and explanation, with step-through data flows and line-by-line code (open `learn/index.html` in a browser; how to add one: `learn/README.md`) |
