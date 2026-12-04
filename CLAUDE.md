# vortex

NestJS + Drizzle service: the one center for AI agents across any number of apps (clients).
Design everything for N apps, never for a specific one: MailMole/ExProf are just clients.

## Working in this repo

- Before starting: read `docs/README.md` and `plans/README.md`. The v1 build plan is
  `plans/agent-runtime-v1.md`; follow its vocabulary (client, subject, tool provider,
  tool, agent, input source, on-demand tool, run) exactly.
- After any change: update `docs/`, the relevant `plans/` file (check off steps), and the
  `README.md` of every folder touched or created.
- After each build step (and after explaining it): add or update its interactive chapter in
  `docs/learn/` (copy `_template.html`, register it in `assets/chapters.js`, add new terms to the
  `index.html` glossary) with the request, what was built, real code walkthroughs, step-through
  flows, trade-offs and decisions. Then run `node docs/learn/check.mjs`. See `docs/learn/README.md`.
- **No raw SQL in code.** Use Drizzle's query builder / relational API only; no `sql\`…\``,
  `sql.raw`, `db.execute`, `pool.query`, and no CHECK constraints (drizzle-kit can't emit them
  without SQL). Business rules go in validators. `src/common/__tests__/no-raw-sql.spec.ts` enforces it.
- Tool calls go through `ToolExecutorService` only, and follow `docs/tool-contract.md`. New
  provider kinds = a new `ToolAdapter`; never bypass the executor's checks.
- Who may use what is decided ONLY in `AccessPolicy`. Never share user-scoped tools across
  clients without subject links (plans/platform-generalization.md G3/G6).
- Registry rules live ONLY in `RegistryService` (used by both app and admin routes).
- Secrets are never returned by any API or logged. Apps use `db:` refs; `env:` is admin-only.
- Columns holding data change via expand → backfill → contract migrations (docs/database.md).
- LLM calls go through `LlmGatewayService` only; never log prompts or outputs. Only retention-`none`
  providers in production. Runs persist metadata only; content appears only in admin dry-runs.
- Agent rules live in `AgentValidatorService`; runtime behavior follows plans/agent-runtime-v1.md § 4–5.
- Database: edit `src/modules/database/schema.ts`, then `npm run db:generate -- --name <name>`
  and commit the generated `drizzle/` files. Never edit an applied migration.
  `casing: 'snake_case'` must stay identical in `drizzle.config.ts` and `database.module.ts`.
- Tests live in `__tests__/` folders (unit: next to the code, `*.spec.ts`; e2e: repo root,
  `*.e2e-spec.ts`). e2e needs `docker compose up -d postgres` and migrations applied.
- Module layout (same as mailmole-backend): one controller/service → flat file; several →
  `controllers/` / `services/` folder. Named types → `types/`; top-level constants → `constants/`.
- ESM: relative imports use `.js` extensions.
- Never persist product content (mail, transactions, prompts with user data) in run tables;
  they hold metadata only (plan § 8).
