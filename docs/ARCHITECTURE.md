# Architecture

## 1. Design goals

1. **Free to run.** A live LLM is optional. The last provider in the default
   chain is a deterministic demo that still executes the real tools.
2. **Provider-agnostic.** One normalized message/tool shape; adapters own each
   vendor's wire format. No model names or rate limits in application code.
3. **Resilient.** Retry once, fail over to the next provider, stop hammering a
   dead provider with a circuit breaker, and tell the UI what happened.
4. **Safe for weak models and public traffic.** Strict tool validation, graceful
   errors, bounded loops/context/output, quotas, queueing and caching.
5. **Single host, simple ops.** Express + FastAPI + SQLite + Caddy, with named
   volumes and health checks.

## 2. System context

```mermaid
flowchart TB
  subgraph Browser
    SPA[Vanilla JS SPA]
  end
  subgraph Edge
    CADDY[Caddy :80/:443]
  end
  subgraph App
    API[Express API :3000]
    RAG[FastAPI RAG :8000]
  end
  subgraph Data
    DB[(SQLite)]
    FAISS[(FAISS indexes)]
    JSI[(JS indexes)]
  end
  subgraph Providers
    GROQ[Groq]
    GEM[Gemini]
    OR[OpenRouter]
    OLL[Ollama]
    ANT[Anthropic]
    DEMO[Demo]
  end

  SPA -->|HTTPS + SSE| CADDY --> API
  API --> DB
  API --> RAG --> FAISS
  API --> JSI
  API -->|normalized chat| GROQ & GEM & OR & OLL & ANT & DEMO
```

Process boundaries:

- The browser only talks to the backend (through Caddy in production).
- The RAG service is internal, unauthenticated, and trusted only because it is
  network-isolated.
- SQLite is opened only by the backend. One backend replica per database.

## 3. Request lifecycle (chat)

```mermaid
sequenceDiagram
  participant B as Browser
  participant A as Express /api/chat
  participant Q as Request queue
  participant L as Agent loop
  participant R as LLM router
  participant T as Tools
  participant D as SQLite

  B->>A: POST {message, request_id}
  A->>A: auth, consent, rate limit
  A->>D: consume daily quota / replay check
  A-->>B: SSE open + queue position
  A->>Q: acquire(signal)
  Q-->>A: slot released
  A->>D: persist user turn + chat_request
  A->>L: history + summary + ctx
  L->>R: system, messages, 9 tools
  R-->>L: text deltas / toolCalls
  L->>T: validate + repair + cache
  T-->>L: result or graceful error
  L->>R: assistant tool calls + tool results
  R-->>L: final text
  L-->>B: final + done
  L->>D: assistant turn + metadata
```

Idempotency: the browser generates a `request_id`. A completed request replays
its stored answer; an in-flight duplicate gets `409 CHAT_IN_PROGRESS`. The user
message is inserted once, so reconnect/retry cannot duplicate history.

Cancellation: the client closes the SSE connection or presses **Stop**. The
route aborts an `AbortController`, propagates the signal through the router and
provider fetch, persists partial text when present, refunds the quota when
nothing was produced, and closes cleanly.

## 4. LLM layer

```
backend/src/llm/
├── index.js              # router: order, retry, failover, circuit breaker, health
├── providerConfig.js     # merges config/providers.json with env overrides
├── errors.js             # LlmError, AllProvidersFailedError, retryability
├── tools.js              # schema conversion + JSON argument parsing
├── sse.js                # one SSE reader for all HTTP providers
└── providers/
    ├── openaiCompatible.js  # Groq, OpenRouter, Ollama, any compatible endpoint
    ├── gemini.js
    ├── anthropic.js         # optional
    └── demo.js              # real tools, deterministic answer
```

Normalized call:

```js
const result = await llm.chat({
  system,
  messages,      // user/assistant/tool messages, assistant.toolCalls
  tools,         // [{ name, description, input_schema }]
  model,         // optional override
  toolChoice,    // optional, used for the forced final answer
  stream: true,
  signal,
  onEvent,       // text, tool_call, provider_switched, provider_retry, reset
  userKeys       // per-user BYOK overrides
});
// -> { text, toolCalls, stopReason, usage, provider, model, attempts }
```

Stop reasons normalize to `end`, `tool_use`, `length`, `content_filter` or
`error`. Assistant tool-call history and tool-result pairing are converted to
OpenAI `tool_calls`/`tool`, Gemini `functionCall`/`functionResponse`, or
Anthropic `tool_use`/`tool_result` blocks.

### Failover and circuit breaker

```mermaid
stateDiagram-v2
  [*] --> Groq
  Groq --> Groq: retryable once with backoff
  Groq --> Gemini: still failing / 429 / 5xx / timeout / malformed tool call
  Gemini --> Gemini: retry once
  Gemini --> OpenRouter: still failing
  OpenRouter --> OpenRouter: retry once
  OpenRouter --> Demo: still failing
  Demo --> [*]: deterministic answer
  Groq --> Open: 3 failures
  Gemini --> Open: 3 failures
  OpenRouter --> Open: 3 failures
  Open --> [*]: cooldown, then probe again
```

- Per-provider attempts and backoff come from `config/providers.json`.
- A provider is skipped while its circuit is open; failures reset on success.
- `provider_switched` is emitted to SSE whenever the chain advances.
- If a provider streamed text before failing, `assistant_reset` tells the UI to
  discard the partial answer before the next provider starts.
- Malformed tool-call JSON is retryable and triggers failover.
- User abort is never retried.

### Demo provider

The demo provider uses the same tool schemas and a deterministic planner. It
chooses tools from the user's message, executes them for real, then composes an
answer from the results. This is why `demo` is a useful last resort rather than
a fake chat.

## 5. Agent loop

Invariants:

1. The loop runs at most `AGENT_MAX_ITERATIONS` (default 5).
2. Every assistant tool call gets exactly one tool result with the same id.
3. Tool results are capped (`MAX_TOOL_RESULT_CHARS`, default 12,000).
4. Invalid/unknown tools never throw into the stream; they become `is_error`.
5. At the cap, a final request is made with `tools: []` and `toolChoice: 'none'`.
6. Usage is summed across provider calls, including failover attempts.
7. Provider/model are attached to every trace entry and the final metadata.

Tool execution:

- `prepareToolCall` parses JSON strings, applies safe aliases (`q` → `query`,
  `topK` → `top_k`), and validates with Zod.
- `executeToolRepairing` returns `{ ok, result }` or a safe error with a code.
- Deterministic tools are cached per user + resume version + input hash.
- `executeTool` remains the strict throwing API for tests and direct callers.

## 6. Queue, quota, cache

```mermaid
flowchart LR
  C[Chat request] --> RL[Rate limiter]
  RL --> QU[Daily quota]
  QU -->|allowed| Q{Bounded queue}
  Q -->|slot free| W[Worker]
  Q -->|full| E1[429 queue full]
  Q -->|timeout| E2[429 queue timeout]
  W --> PC{Prompt cache?}
  PC -->|hit| R[Replay answer]
  PC -->|miss| AG[Agent]
  AG --> TC{Tool cache?}
  TC -->|hit| AG
  TC -->|miss| T[Execute tool]
```

- Queue: FIFO, `concurrency=2`, `maxQueue=12`, `timeout=45s`; positions stream.
- Quota: UTC daily counter in SQLite, consumed before the agent runs, refunded
  on failure or an empty stopped response.
- Prompt cache: 60 seconds, per user, excludes side-effect prompts and reconnects.
- Tool cache: 5 minutes, per user, invalidated by resume `updated_at`.
- Caches are in-memory, bounded, and never written to disk.

## 7. RAG design

- **Chunking:** 256 tokens with 40 overlap (tiktoken in Python; approximation in JS).
- **Vectors:** per-user scikit-learn TF-IDF (unigrams + bigrams), L2-normalized.
- **Index:** FAISS `IndexFlatIP` = exact cosine similarity.
- **Persistence:** joblib/FAISS under `RAG_DATA_DIR`; JSON under `DATA_DIR/indexes`.
- **Fallback:** Python first when `RAG_MODE=python`; timeout/5xx uses the JS
  index. Ingestion writes both so fallback never loses the resume.
- **Isolation:** indexes keyed by user id.

## 8. Data model

| Table | Purpose |
| --- | --- |
| `users` | Email, bcrypt hash, consent timestamp/version. |
| `sessions` | Revocable JWT sessions. |
| `resumes` | One resume per user: text, filename, chunk count. |
| `chat_messages` | Persisted user/assistant turns with metadata JSON. |
| `chat_requests` | Idempotency: status, response text, message ids, meta. |
| `usage_daily` | Per-user daily message counter. |
| `user_provider_keys` | AES-256-GCM ciphertext, IV, auth tag per provider. |
| `study_plans`, `study_plan_items` | Persisted plan and checklist state. |
| `weakness_findings` | Per-answer scores and recurring issues. |

Migrations are additive and run at startup.

## 9. Frontend

- No build step; ES modules served by Express.
- `fetch` + manual SSE parser (EventSource cannot send `Authorization`).
- Reconnect uses the same `request_id`, discards partial text on
  `assistant_reset`, and never duplicates the user bubble.
- Stop button aborts the fetch; the server persists partial text or refunds.
- Status bar shows active provider/model, daily quota and demo/live state.
- Live trace shows tool input/result, latency, iteration, provider/model,
  cache hits, repaired arguments and provider switches.
- Settings covers BYOK, privacy, history deletion and account deletion.
- Consent modal is enforced before chat when required.
- Study-plan checkboxes update optimistically and roll back on failure.
- Responsive drawers and keyboard shortcuts: Enter sends, Shift+Enter newline,
  Cmd/Ctrl+K focuses, Escape closes overlays.

## 10. Deployment topology

```mermaid
flowchart LR
  U[Internet] -->|80/443| C[Caddy]
  C -->|3000 internal| B[backend]
  B -->|8000 internal| R[rag-service]
  B --- V1[(backend-data)]
  R --- V2[(rag-data)]
  C --- V3[(caddy-data)]
  B -. optional .-> O[ollama]
```

- Production publishes only Caddy ports.
- Backend and RAG run as non-root with health checks.
- Ollama is an opt-in profile on the internal network.
- SQLite and indexes use named volumes.
- Caddy disables buffering for `/api/chat` so SSE stays live.

## 11. Failure handling

| Failure | Behavior |
| --- | --- |
| Provider 429/5xx/timeout | Retry once, then next provider; UI shows switch. |
| Provider returns malformed tool JSON | Retry, then failover. |
| All providers fail | Friendly 502/SSE error, quota refunded. |
| Tool throws / unknown / bad args | `is_error` result, loop continues. |
| RAG down | JS fallback; health reports degraded. |
| Client disconnect / Stop | Abort signal, partial save, refund if empty. |
| Queue full/timeout | 429 with a friendly message and retry hint. |
| Duplicate request id | Replay completed answer or 409 while running. |
| Restart | SQLite + volumes persist accounts, resumes, history, plans. |

## 12. Testing strategy

- Node test runner, isolated temp DB and RAG dir per test.
- Provider adapters tested against mocked `fetch` and SSE bodies.
- Router tested for retry, failover, switch events, circuit opening and BYOK.
- Queue, cache, quota, AES-GCM/BYOK, tool repair and rate limiting have direct tests.
- Agent invariants: pairing, cap, forced final, graceful tool errors, history.
- Python: chunking, ingest/search, ranking, isolation, persistence, HTTP.
- Docker E2E: health, register, upload, SSE chat, tool trace, restart persistence.
- CI builds both images and runs the compose smoke test.

## 13. Deliberate trade-offs

- **In-memory queue/cache:** simple and fast, correct for one backend replica.
  Horizontal scaling needs Redis or Postgres.
- **No vector database:** per-user TF-IDF keeps free hosting cheap and predictable.
- **Deterministic demo:** less impressive than a fake LLM, but honest, testable,
  and always available.
- **One backend replica:** SQLite simplicity over distributed writes.
- **Curated knowledge:** company/salary tools are hand-maintained, so they never
  hallucinate live data but can go stale.
