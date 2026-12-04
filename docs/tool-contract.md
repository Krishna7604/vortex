# Tool contract (Vortex ↔ tool provider)

How Vortex calls a tool hosted by an app (a **tool provider** of kind `http`), and what
the provider must do. Any app can be a provider; MailMole is the first. Version `v1`.

Reference implementations:
- Vortex signer: `src/modules/tools/tool-signature.ts`, caller: `src/modules/tools/services/tool-executor.service.ts`
- MailMole verifier: `mailmole-backend/src/modules/agent-tools/vortex-signature.ts`

## Request (Vortex → provider)

```
POST {provider.base_url}{tool.path}
Content-Type: application/json
X-Vortex-Client:    mailmole                       client the call is made for
X-Vortex-Subject:   user:42                        end user (opaque, from the client)
X-Vortex-Tool:      mailmole.threads.get           tool key
X-Vortex-Call-Id:   <uuid>                         same on the one retry
X-Vortex-Run-Id:    9182                           only when part of a run
X-Vortex-Timestamp: 1763600000                     unix seconds, fresh per attempt
X-Vortex-Signature: v1=<64 hex>

{ ...args }                                        validated by Vortex against the tool's args_schema
```

### Signature

```
canonical = "v1"      + "\n" +
            timestamp + "\n" +
            callId    + "\n" +
            client    + "\n" +
            subject   + "\n" +
            toolKey   + "\n" +
            hex(sha256(raw body bytes))

X-Vortex-Signature = "v1=" + hex(HMAC-SHA256(secret, canonical))
```

The signature binds the tool key (not the URL, which proxies may rewrite), the
client, the subject, and the exact body. A captured call can't be replayed
against another tool, client or user, or have its args changed. The timestamp
window limits replays to ±300 s.

### Test vector

Both sides must produce/accept exactly this:

| Field | Value |
|---|---|
| secret | `vortex-test-vector-secret-0123456789abcdef` |
| timestamp | `1763600000` |
| callId | `00000000-0000-4000-8000-000000000001` |
| client | `mailmole` |
| subject | `user:42` |
| toolKey | `mailmole.threads.get` |
| body | `{"threadId":881,"maxMessages":5}` |
| sha256(body) | `6b206ee60ee2af2629ac26f454a47c21d7f5f7abacd587b6a9071b5ce46a99ea` |
| signature | `v1=a802c02898900fef1a614f4527e577d70f87413ea57517693288362b9f46885c` |

## Response (provider → Vortex)

| Provider returns | Vortex does |
|---|---|
| `2xx { "result": <value> }` | validates `result` against `result_schema`; mismatch → `RESULT_INVALID` |
| `4xx { "error": { "code": "...", "message": "..." } }` | passes `code`/`message` through (`origin: provider`), **no retry** |
| `5xx`, timeout, network error | **one retry** after 200 ms (same call id), then `UPSTREAM_ERROR` / `TIMEOUT` / `NETWORK` |
| non-JSON, or 2xx without `result` | `BAD_RESPONSE` |
| body over 1 MB | `RESPONSE_TOO_LARGE` (stops reading) |
| redirect | refused (a redirect would resend the signed call elsewhere) |

## Provider rules

1. **Verify before anything else**, over the **raw bytes received** (re-serializing parsed JSON
   can change bytes): constant-time compare, timestamp within ±300 s, `X-Vortex-Client` equals
   your client, `X-Vortex-Tool` equals the tool this endpoint serves. Accept a current and a
   previous secret during rotation.
2. **Scope every query to `X-Vortex-Subject`'s user.** Args never contain a user id (Vortex
   rejects tool definitions whose args look like one). Another user's record must be
   indistinguishable from a missing one (`NOT_FOUND`).
3. **Apply product privacy rules before returning** (MailMole: restricted-contact threads →
   `RESTRICTED` on get, omitted from search).
4. Return only what an agent needs, with bounded size.
5. Read-only in v1.
6. Respond in this contract's shape, not the product's usual API envelope.
7. Don't expose tool routes publicly (MailMole: nginx returns 404 for `/api/internal/`).

## Error codes

Vortex-side (`origin: "vortex"`): `TOOL_NOT_FOUND`, `TOOL_DISABLED`, `PROVIDER_DISABLED`,
`TOOL_FORBIDDEN` (provider belongs to another client), `ARGS_INVALID` (no HTTP call made),
`SECRET_MISSING`, `TIMEOUT`, `NETWORK`, `UPSTREAM_ERROR`, `RESPONSE_TOO_LARGE`,
`BAD_RESPONSE`, `RESULT_INVALID`.

MailMole provider codes (`origin: "provider"`): `SIGNATURE_MISSING`, `SIGNATURE_INVALID`,
`TIMESTAMP_INVALID`, `CLIENT_MISMATCH`, `TOOL_MISMATCH`, `SUBJECT_INVALID`,
`TOOLS_NOT_CONFIGURED`, `ARGS_INVALID`, `NOT_FOUND`, `RESTRICTED`.

## Secrets

`tool_providers.secret_ref` names the secret, never contains it:
- `db:<name>`: stored by the app itself (`PUT /v1/registry/secrets/:name`), AES-256-GCM in
  Vortex's database. The normal path: no Vortex redeploy, never readable back.
- `env:NAME`: a Vortex process env var; platform admin only (platform-level providers).

The provider holds the same value (MailMole: `VORTEX_TOOL_SECRET`). Generate with
`openssl rand -base64 48`.

Rotation: set the new value as the provider's current secret and the old one as previous
(MailMole: `VORTEX_TOOL_SECRET_PREVIOUS`) → `PUT /v1/registry/secrets/<name>` with the new value
(takes effect on the next call) → remove the previous secret from the provider.

## Example: MailMole's tools

| Tool | Args | Result |
|---|---|---|
| `mailmole.threads.get` | `threadId` (int), `maxMessages` (1–10, default 5) | `{ threadId, subject, participants[], messages[{ from, sentAt, text ≤ 2000 chars }] }` oldest → newest |
| `mailmole.threads.search` | at least one of `keywords[≤8]`, `senders[≤8]`, `labels[≤5]` (taxonomy), `limit` (1–20, default 10) | `{ threads[{ threadId, subject, from, snippet, lastActivityAt }] }` best match first |

Declared in `mailmole-backend/vortex.manifest.json`, applied with `scripts/apply-manifest.sh`.
