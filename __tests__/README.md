# __tests__

Whole-app e2e tests (`*.e2e-spec.ts`), `npm run test:e2e`. They boot the real app
(`support/boot.ts`) against local Postgres, one file at a time (`fileParallelism: false`: they share the database) with a throwaway admin key, create their own clients
and keys through the admin API, and delete everything they created afterwards.

- `support/boot.ts`: boot, `makeClient()`, `cleanup()`.
- `app.e2e-spec.ts`: health, DB-backed keys (scopes, revoke, suspend, key rules), admin vs client keys, errors, routing.
- `tools.e2e-spec.ts`: secrets, providers/tools (namespaces, rules, isolation), catalog, every executor outcome against a stub provider (own signature implementation), secret binding, manifest plan/apply/idempotency/validation.
- `sessions.e2e-spec.ts`: CHAT agents and sessions against a stub LLM + tool provider: kinds, session APIs and isolation, the encrypted transcript (tool calls, agent calls, each called agent's response, sub-run links), memory replay (incl. tool rounds, `maxTurns`, failed turns skipped), turn lock (409), cancellation, bad inputs, paging, AAD tamper check, retention purge, deletion; artifacts (surfaced tool/agent results streamed, returned in JSON, kept as refs in the transcript and `/messages`, save-time errors); plain JSON runs cancel on disconnect.
- `runs.e2e-spec.ts`: agent definitions (rules, revisions, namespaces, catalog, manifests) and every run outcome (incl. the model-chosen tool loop: parallel calls, unknown tool, bad args, call/step limits, max_steps, token budget, blocked results) against a stub tool provider and a stub OpenAI-compatible LLM (asserts exactly what reached the model and that no content is stored); admin dry-run.
