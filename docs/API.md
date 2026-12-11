# API reference

Base URL: `http://localhost:3000/api`

All request and response bodies are JSON unless noted. Authenticated routes require:

```http
Authorization: Bearer <jwt>
```

A JWT is valid for `JWT_EXPIRES_IN` (default 1 hour) **and** for the lifetime of
its server-side session. Logout revokes it immediately.

## Errors

```json
{
  "error": "Invalid request data.",
  "code": "VALIDATION_ERROR",
  "details": [{ "path": "email", "message": "Invalid email" }],
  "requestId": "8f6d4f1e-..."
}
```

`details` and `code` are optional. `requestId` matches the server log line. In
production, unexpected 500 errors return a generic message.

| Status | Meaning |
| --- | --- |
| `400` | Validation, consent or CAPTCHA failure |
| `401` | Missing, invalid, expired or revoked token |
| `403` | Consent required (`CONSENT_REQUIRED`) |
| `404` | Resource not found |
| `409` | Duplicate email, request id in use, or chat already running |
| `413` | Resume exceeds the size limit |
| `415` | Unsupported resume type |
| `429` | Rate limit, daily quota or queue full/timeout |
| `502` | Resume parsed but indexing failed, or all providers failed |
| `503` | No provider configured, or BYOK disabled |

Rate limits (configurable, disabled in tests):

- 120 requests/minute on `/api`
- 10 chat requests/minute per user
- 30 auth requests/15 minutes per IP

Chat-specific error codes: `DAILY_QUOTA_EXCEEDED`, `CHAT_IN_PROGRESS`,
`QUEUE_FULL`, `QUEUE_TIMEOUT`, `CONSENT_REQUIRED`, `ALL_PROVIDERS_FAILED`,
`STOPPED`.

---

## Health

### `GET /api/health`

No auth. `503` only when the database is unavailable.

```json
{
  "status": "ok",
  "version": "2.1.0",
  "time": "2026-12-05T12:00:00.000Z",
  "demo_mode": false,
  "provider": "groq",
  "model": "llama-3.3-70b-versatile",
  "database": "ok",
  "rag": { "ok": true, "mode": "python", "backend": "python-faiss" },
  "llm": {
    "order": ["groq", "gemini", "openrouter", "demo"],
    "active": "groq",
    "available": [
      {
        "name": "groq",
        "label": "Groq",
        "model": "llama-3.3-70b-versatile",
        "configured": true,
        "requires_api_key": true,
        "circuit_open": false,
        "failures": 0,
        "free_tier": "Free tier with daily token and request limits…",
        "key_url": "https://console.groq.com/keys"
      }
    ],
    "retry": { "attemptsPerProvider": 2, "backoffMs": 600, "maxBackoffMs": 5000 },
    "circuit_breaker": { "failureThreshold": 3, "cooldownMs": 60000 }
  },
  "features": {
    "byok": true,
    "consent_required": true,
    "captcha": { "enabled": false },
    "daily_user_message_limit": 30,
    "queue": { "concurrency": 2, "max_queue": 12 }
  }
}
```

If Python is down, `rag.ok` is `false`, `rag.python` contains the error, and the
JS fallback keeps working. Provider health never includes keys.

### `GET /api/status`

Requires auth. Same provider metadata plus this user's quota, queue depth, cache
counters, saved BYOK provider names/timestamps (never keys), consent state and
public CAPTCHA config.

---

## Authentication

### `POST /api/auth/register`

```json
{
  "email": "you@example.com",
  "password": "at-least-8-characters",
  "accept_privacy": true,
  "captcha_token": "optional-widget-token"
}
```

`201 Created`:

```json
{
  "token": "eyJhbGciOiJIUzI1NiIs...",
  "expires_at": "2026-12-05T13:00:00.000Z",
  "user": {
    "id": "2f0d...",
    "email": "you@example.com",
    "created_at": "2026-12-05T12:00:00.000Z",
    "consent_at": "2026-12-05T12:00:00.000Z",
    "consent_version": "2026-12-05",
    "consent_required": true,
    "consent_current": true
  }
}
```

Rules: email is trimmed/lowercased; password is 8–128 chars and at most 72 UTF-8
bytes. Duplicate email → `409`. With `REQUIRE_CONSENT=true` (default), missing
`accept_privacy` → `400 CONSENT_REQUIRED`. When a CAPTCHA is configured, a valid
`captcha_token` is required.

### `POST /api/auth/login`

Same credentials body (no consent/captcha fields needed). Returns the same shape
with `200`. Wrong email or password → generic `401`.

### `GET /api/auth/me`

```json
{
  "user": {
    "id": "2f0d...",
    "email": "you@example.com",
    "created_at": "...",
    "consent_at": "...",
    "consent_version": "2026-12-05",
    "consent_required": true,
    "consent_current": true
  },
  "resume": { "filename": "priya-sharma-resume.pdf", "chunk_count": 4 },
  "quota": { "limit": 30, "used": 3, "remaining": 27, "day": "2026-12-05", "reset_at": "2026-12-06T00:00:00.000Z" }
}
```

`resume` is `null` when none is uploaded.

### `POST /api/auth/consent`

```json
{ "accept_privacy": true }
```

Records the current consent version and returns `{ "user": { ... } }`. Used by the
consent modal for existing accounts after a policy change.

### `POST /api/auth/logout`

Revokes the current session: `{ "ok": true }`. The same token then returns `401`.

### `DELETE /api/auth/account`

```json
{ "password": "current-password" }
```

Deletes the account, sessions, chats, plans, weakness history, stored keys and
resume index. Returns `{ "deleted": true }`. Wrong password → `401`.

---

## Resume

Supported: PDF, DOCX, TXT. Maximum: `MAX_UPLOAD_MB` (default 10 MB). One resume
per user; uploading again replaces the text and rebuilds both indexes.

### `POST /api/resume/upload`

`multipart/form-data` with a single `resume` file field.

```json
{
  "message": "Resume uploaded and indexed.",
  "resume": {
    "filename": "priya-sharma-resume.pdf",
    "mime_type": "application/pdf",
    "chunk_count": 4,
    "backend": "python-faiss"
  }
}
```

### `GET /api/resume`

Returns filename, MIME type, chunk count, timestamps and a 280-character preview,
or `{ "resume": null }`.

### `DELETE /api/resume`

Deletes the text and both search indexes: `{ "deleted": true }`.

---

## Chat

### `POST /api/chat`

Requires auth and (when enabled) recorded consent. Opens a Server-Sent Events
stream.

```json
{
  "message": "Research Google for me and tell me their interview style",
  "request_id": "b1f2c3d4-optional-idempotency-key"
}
```

- `message`: 1–8,000 characters after trimming.
- `request_id`: 8–64 chars of `[A-Za-z0-9_-]`. Generated by the UI. Reusing a
  completed id replays the stored answer. Reusing an id while it is processing
  returns `409 CHAT_IN_PROGRESS`. Reusing it for another user returns `409`.

Before the stream opens, the route can return:

| Status | Code | Meaning |
| --- | --- | --- |
| `403` | `CONSENT_REQUIRED` | Privacy notice not accepted. |
| `429` | `DAILY_QUOTA_EXCEEDED` | Daily allowance used; response includes `quota`. |
| `409` | `CHAT_IN_PROGRESS` | Same request id is still running. |
| `503` | `ALL_PROVIDERS_FAILED` / config | No provider usable. |

A successful response is `200` with:

```http
Content-Type: text/event-stream; charset=utf-8
Cache-Control: no-cache, no-transform
Connection: keep-alive
X-Accel-Buffering: no
```

A heartbeat comment (`: ping`) is sent every 15 seconds.

#### SSE events

```
event: open
data: {"request_id":"b1f2...","quota":{"limit":30,"used":4,"remaining":26},"queue":{"active":0,"waiting":0}}

event: queue
data: {"position":1,"active":2,"waiting":1,"queued":true}

event: iteration
data: {"iteration":1,"max":5}

event: provider_switched
data: {"from":"groq","to":"gemini","reason":"HTTP_429","iteration":1}

event: assistant_delta
data: {"text":"Google's loop is ","iteration":1,"provider":"gemini","model":"gemini-2.5-flash"}

event: assistant_reset
data: {"reason":"STREAM_ERROR","provider":"groq","model":"llama-3.3-70b-versatile","iteration":1}

event: tool_call_start
data: {"id":"call_1","name":"company_research","input":{"company":"Google"},"iteration":1,"provider":"gemini","model":"gemini-2.5-flash"}

event: tool_call_result
data: {"id":"call_1","name":"company_research","result":{"company":"Google"},"is_error":false,"latency_ms":12,"iteration":1,"provider":"gemini","model":"gemini-2.5-flash","cached":false,"repaired":false}

event: final
data: {"text":"...","iterations":2,"usage":{"input_tokens":1234,"output_tokens":456},"tool_calls":2,"provider":"gemini","model":"gemini-2.5-flash","providers_used":["gemini"]}

event: done
data: {"saved":true,"request_id":"b1f2...","provider":"gemini","model":"gemini-2.5-flash","quota":{"limit":30,"used":4,"remaining":26}}
```

| Event | When | Fields |
| --- | --- | --- |
| `open` | Stream accepted | `request_id`, `quota`, `queue`; `replayed:true` on replay |
| `queue` | Waiting/leaving the queue | `position`, `active`, `waiting`, `queued` |
| `iteration` | Start of every agent pass | `iteration`, `max` |
| `provider_switched` | Failover | `from`, `to`, `reason`, `iteration` |
| `provider_retry` | Same-provider retry | `provider`, `attempt`, `max`, `reason` |
| `assistant_delta` | Streamed text | `text`, `iteration`, `provider`, `model` |
| `assistant_reset` | Discard partial text after failover | `reason`, `provider`, `model` |
| `tool_call_start` | Before a tool executes | `id`, `name`, `input`, `iteration`, `provider`, `model` |
| `tool_call_result` | After a tool finishes | `id`, `name`, `result`, `is_error`, `latency_ms`, `cached`, `repaired`, `iteration`, `provider`, `model` |
| `final` | Normal completion | `text`, `iterations`, `usage`, `tool_calls`, `provider`, `model`, `providers_used` |
| `error` | Failure/stop | `message`, `code` |
| `done` | Always last | `saved`, `request_id`, `quota`; `stopped:true` when cancelled |

Notes:

- Tool events are paired by `id`; parallel calls may interleave.
- `cached` means a deterministic tool result was reused. `repaired` means safe
  argument aliases were normalized.
- A tool failure sets `is_error:true` and `result:{ error, code }`; the agent
  continues.
- On `assistant_reset`, discard the partial answer before appending new deltas.
- On failure, the user turn remains in history, no assistant turn is saved, and
  the daily quota is refunded.
- On Stop/disconnect, partial text is saved when present; otherwise the quota is
  refunded.

#### Streaming with curl

```bash
curl -N -X POST http://localhost:3000/api/chat \
  -H "Authorization: Bearer $TOKEN" \
  -H "Content-Type: application/json" \
  -d '{"message":"Make me a 7 day study plan for a backend engineer","request_id":"curl-demo-1"}'
```

---

## Settings and BYOK

BYOK requires `ENCRYPTION_KEY` (32+ chars) and `BYOK_ENABLED=true`. Saved keys
are write-only: no endpoint returns the key or a masked prefix.

### `GET /api/settings`

```json
{
  "byok": {
    "enabled": true,
    "providers": [
      {
        "name": "groq",
        "label": "Groq",
        "model": "llama-3.3-70b-versatile",
        "key_url": "https://console.groq.com/keys",
        "requires_api_key": true,
        "free_tier": "…",
        "configured": false,
        "updated_at": null
      }
    ]
  },
  "privacy": { "version": "2026-12-05", "accepted": true, "current": true },
  "captcha": { "enabled": false }
}
```

### `POST /api/settings/keys`

```json
{ "provider": "groq", "api_key": "gsk_..." }
```

Returns `{ saved, provider, providers, llm }` with sanitized provider metadata.
Unknown provider → `400`; BYOK disabled → `503 BYOK_DISABLED`.

### `DELETE /api/settings/keys/:provider`

Deletes the stored ciphertext: `{ deleted, provider, providers, llm }`.

---

## History

### `GET /api/history`

Last 100 messages, oldest first:

```json
{
  "messages": [
    {
      "id": "…",
      "role": "assistant",
      "content": "…",
      "meta": {
        "provider": "groq",
        "model": "llama-3.3-70b-versatile",
        "tool_calls": 2,
        "iterations": 2,
        "usage": { "input_tokens": 1234, "output_tokens": 456 },
        "providers_used": ["groq"]
      },
      "created_at": "2026-12-05 12:00:00"
    }
  ]
}
```

### `DELETE /api/history`

Deletes all chat messages for the user: `{ "deleted": 42 }`.

---

## Weakness dashboard

### `GET /api/weakness/summary`

Returns tracked scores, trend and recurring issues aggregated from
`weakness_track` tool calls:

```json
{
  "attempts": 3,
  "average_score": 72,
  "trend": [{ "created_at": "…", "score": 68 }],
  "issues": [{ "issue": "no_metrics", "label": "Missing metrics", "count": 2 }],
  "latest": { "score": 81, "issues": [] }
}
```

---

## Study plans

### `GET /api/study-plan/latest`

Most recent persisted plan, or `{ "plan": null }`.

### `GET /api/study-plan/:id`

One plan owned by the user.

### `PATCH /api/study-plan/:id/items/:itemId`

```json
{ "done": true }
```

Toggles a checklist item. Returns the updated plan.

---

## Static frontend

`GET /` serves `frontend/index.html`; assets come from `frontend/`. Non-`/api`
paths fall back to `index.html`. `GET /privacy.html` is the privacy notice.
Missing `/api` routes return JSON `404`.

---

## Quick reference

| Method | Path | Auth | Content type |
| --- | --- | --- | --- |
| `GET` | `/api/health` | No | JSON |
| `GET` | `/api/status` | Yes | JSON |
| `POST` | `/api/auth/register` | No | JSON |
| `POST` | `/api/auth/login` | No | JSON |
| `GET` | `/api/auth/me` | Yes | JSON |
| `POST` | `/api/auth/consent` | Yes | JSON |
| `POST` | `/api/auth/logout` | Yes | JSON |
| `DELETE` | `/api/auth/account` | Yes | JSON |
| `GET` | `/api/settings` | Yes | JSON |
| `POST` | `/api/settings/keys` | Yes | JSON |
| `DELETE` | `/api/settings/keys/:provider` | Yes | JSON |
| `POST` | `/api/resume/upload` | Yes | multipart |
| `GET` | `/api/resume` | Yes | JSON |
| `DELETE` | `/api/resume` | Yes | JSON |
| `POST` | `/api/chat` | Yes | JSON → SSE |
| `GET` | `/api/history` | Yes | JSON |
| `DELETE` | `/api/history` | Yes | JSON |
| `GET` | `/api/weakness/summary` | Yes | JSON |
| `GET` | `/api/study-plan/latest` | Yes | JSON |
| `GET` | `/api/study-plan/:id` | Yes | JSON |
| `PATCH` | `/api/study-plan/:id/items/:itemId` | Yes | JSON |
