# src

- `main.ts`: boots the app on `PORT` (default 3200) and logs configured clients.
- `bootstrap.ts`: `configureApp()`, the app setup shared by `main.ts` and e2e tests.
- `app.module.ts`: root module (config, database, health, identity) + request logger.
- `common/`: cross-cutting code (auth, config, filters, middleware).
- `modules/`: feature modules.
