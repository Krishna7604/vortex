# common

- `auth/`: API-key authentication for clients and admin.
- `crypto/`: `seal()` / `open()` (AES-256-GCM + AAD) for client secrets and session transcripts.
- `config/`: environment schema and validation.
- `filters/`: `HttpExceptionFilter`, the single error response shape.
- `middleware/`: `LoggerMiddleware` (`METHOD URL STATUS - ms`).
- `pipes/`: `ZodValidationPipe` for request bodies and params.
- `__tests__/`: repo-wide rules (no raw SQL in code).
