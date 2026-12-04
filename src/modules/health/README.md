# health

- `health.controller.ts`: `GET /v1/health`, public.
- `health.service.ts`: `select 1` check; 503 `DB_UNAVAILABLE` on failure; reports version and uptime.
- `types/`: `HealthReport`.
