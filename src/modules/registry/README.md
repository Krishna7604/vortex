# registry

One set of rules for providers and tools, used by app routes (`/v1/registry`, manage scope, own namespace) and admin routes.

- `services/registry.service.ts`: owner/namespace resolution, `prepareProvider` / `prepareTool` validation, upserts, scoped reads.
- `services/manifest.service.ts`: `vortex.manifest.json` apply: validate all → diff (created/updated/unchanged/notInManifest) → one transaction (called agents written before their callers). Never deletes.
- `services/catalog.service.ts`: what a client may use (via `AccessPolicy`).
- `services/tool-test.service.ts`: admin test calls (disabled in production).
- `services/graph.service.ts`: the definition graph for editors (loads current definitions of one namespace or all; builder in `agents/definition/definition-graph.ts`); `?agent=`/`?tool=` focus.
- `controllers/registry.controller.ts` (incl. `agents/:key/validate`, `graph`), `controllers/catalog.controller.ts`, `controllers/schema.controller.ts` (`GET /v1/schema/agent-definition`, any key).
- `dto/` (zod), `types/`, `__tests__/`.
