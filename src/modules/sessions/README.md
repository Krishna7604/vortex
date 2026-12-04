# sessions

CHAT agents: one conversation (session) per end user and agent, the full transcript stored encrypted
(plans/stream-agents.md § S3–S4, docs/api.md § Sessions).

- `controllers/sessions.controller.ts`: `/v1/sessions` (create, list, get), `/v1/sessions/:id/messages` (send: JSON or SSE; read: chat view), `/v1/sessions/:id/events` (full transcript), `DELETE /v1/sessions/:id`, `DELETE /v1/subjects/:subject/sessions`. Run scope.
- `services/sessions.service.ts`: the turn: lock → memory window → turn + `user_message` → `RuntimeService.runChat` → answer / error / cancelled → unlock → `turn.completed`. Reads decrypt and page by turn; the chat view attaches each turn's artifact refs (`{ kind, name, ids }`) to its answer.
- `services/turn-transcript.ts`: `TurnTranscript` (the `TranscriptRecorder`: seals and inserts each event as it happens, seq taken synchronously; surfaced results as `artifact` events with kind + ids only) and `TurnEmitter` (run events → turn events).
- `services/session-memory.ts`: pure: events → chat messages per turn (tool rounds rebuilt in call order), newest whole turns within `maxTokens`.
- `services/transcript-cipher.ts`: AES-256-GCM with AAD `<sessionId>:<seq>` (`common/crypto/sealed-box.ts`).
- `services/session-purge.service.ts`: hourly retention purge (expired sessions and turns).
- `sessions.repository.ts`: all queries (query builder only), incl. the atomic turn lock.
- `dto/`, `types/`, `constants/`, `__tests__/`.
