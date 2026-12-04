# runtime

Executes agents (plans/agent-runtime-v1.md § 4–5).

- `services/runtime.service.ts`: `run()` (persisted metadata; TASK agents), `runStream()` (same, emitting run events; `delivery: stream` agents only), `runChat()` (one CHAT turn: memory + new message; every tool/agent call and result goes to a `TranscriptRecorder`) and `dryRun()` (trace with content, nothing persisted; TASK agents); model loop with on-demand tools (`runToolCall`), step/retry/token budgets; cancellation via `AbortSignal` → `CANCELLED`; agent calls (`runAgentCall`) run the child through `execute()` as a sub-run. Artifacts: a successful call whose mapping has `surface` is emitted as an `artifact` event, added to `RunResult.artifacts` and passed to the recorder (`artifact()`); the model still gets the result.
- `services/token-budget.ts`: `maxTotalTokens` shared down a run tree.
- `services/reasoning-filter.ts`: hides `<thinking>`/`<reasoning>` blocks from streamed text across chunk boundaries.
- `services/sse-emitter.ts`: SSE writer, generic over the event union (runs: `RunEvent`; sessions: turn events) (`data: {json}`), lazy headers, 15 s pings.
- `services/prompt-assembler.ts`: trust boundary (TRUSTED in instructions, everything exposed in `<data>`); `assembleChatPrompt` for CHAT turns (memory window, then the new message).
- `services/injection-guard.ts`: injection patterns + value capping.
- `services/output-parser.ts`: `stripReasoning` (`<thinking>` blocks), JSON answer parsing (tolerates ``` fences).
- `services/run-sinks.ts`: `DbRunSink` (metadata rows) / `TraceRunSink` (dry-run).
- `services/runs-query.service.ts`, `controllers/runs.controller.ts`: `POST /v1/runs` (JSON, or SSE with `Accept: text/event-stream`; closing the connection cancels either way), `GET /v1/runs/:id` (run scope; returns the run tree with `subRuns`).
- `dto/`, `types/`, `constants/`, `__tests__/`.
