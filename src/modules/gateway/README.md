# gateway

The only way Vortex calls an LLM.

- `services/llm-gateway.service.ts`: provider chain (pinned, or `LLM_PROVIDER` + `LLM_FALLBACK_PROVIDERS`), skips unconfigured, production allows retention `none` only, falls back on errors, honors the run deadline, `describe()` for capabilities.
- `providers/bedrock.provider.ts`: Converse API (Bearer key), no JSON mode; tool calling via `toolConfig`/`toolUse`/`toolResult` (`toConverseMessages`).
- `providers/openai-compatible.provider.ts`: openai (`OPENAI_BASE_URL` for any compatible server), openrouter, zen; tool calling via `tools`/`tool_calls`/`role: tool`.
- `providers/http-json.ts`: POST with timeout, error mapping (≤ 200 chars of body).
- `llm.errors.ts`: `LlmError`, `LlmUnavailableError` (with per-provider attempts, no prompt content).
- `types/`, `constants/`, `__tests__/`.
