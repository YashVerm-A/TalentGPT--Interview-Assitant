# TalentGPT v2

**A free-to-run, agentic AI interview coach.** Upload your resume, ask questions in plain English, and a live LLM picks from nine real tools to research companies, retrieve your own experience, run mock interviews, scan your resume for ATS fit, and turn weak answers into a study plan that persists across sessions.

Built with a **provider-agnostic LLM layer**, **RAG (TF-IDF + FAISS)**, **Express**, **FastAPI**, **SQLite**, and a dependency-free vanilla JavaScript frontend. Bring a free Groq, Gemini or OpenRouter key — or run fully offline with Ollama or the deterministic demo provider.

![TalentGPT interview coach workspace](docs/screenshots/chat.png)

## Why it is different

- **Any provider, automatic failover.** A normalized `chat()` layer supports Groq, Google Gemini, OpenRouter, any OpenAI-compatible endpoint, optional Anthropic and self-hosted Ollama. On a 429, 5xx, timeout or malformed tool call it retries once, then moves to the next provider. Circuit breakers stop hammering a dead provider, and the UI shows every switch.
- **A real agent, not a prompt wrapper.** The model decides which tools to call and when it has enough evidence. Every tool call is paired with its result, the loop is capped at five iterations, and a final answer is forced at the cap.
- **Answers grounded in your resume.** Per-user retrieval over 256-token chunks. Python uses scikit-learn TF-IDF + FAISS `IndexFlatIP`; a pure-JavaScript index is maintained as a hot fallback.
- **Weak-model safety.** Zod validates every tool argument. Safe aliases are repaired, unknown tools and bad arguments become graceful `is_error` results instead of crashes, and tool output is capped before it returns to the model.
- **You can see the agent think.** Tool calls, inputs, raw results, iteration, latency, provider and model stream into a live trace panel over SSE.
- **Safe to expose publicly.** Per-IP, per-user and daily limits; a concurrency-capped queue with live positions; TTL caches; upload caps; optional CAPTCHA; prompt-injection hardening; first-use consent and a privacy page.
- **Runs with zero API keys.** The `demo` provider executes the real tools with deterministic answers. It is the last provider in the default chain, so a missing key never breaks registration or chat.

## Free provider quick start

The default chain is `groq,gemini,openrouter,demo`. One free key is enough.

| Provider | Free tier | Get a key | Default model |
| --- | --- | --- | --- |
| **Groq** (first) | Fast free tier with daily token/request limits | <https://console.groq.com/keys> | `llama-3.3-70b-versatile` |
| **Google Gemini** | Free tier with per-minute and per-day limits | <https://aistudio.google.com/app/apikey> | `gemini-2.5-flash` |
| **OpenRouter** | Free model variants, rate-limited | <https://openrouter.ai/keys> | `meta-llama/llama-3.3-70b-instruct:free` |
| **Ollama** | Self-hosted, free | <https://ollama.com/download> | `llama3.1:8b` |
| **Anthropic** (optional) | Paid | <https://console.anthropic.com/settings/keys> | `claude-sonnet-4-5` |
| **Demo** | No key, no network | Built in | `demo-agent` |

> Free tiers, model names and rate limits change without notice. The defaults live in [`config/providers.json`](config/providers.json); override the key, model or base URL with environment variables. Always check the provider's current terms before relying on a free tier in production.

### Docker quick start (recommended)

```bash
cd talentgpt-v2
cp .env.example .env
# add GROQ_API_KEY=... to .env (or skip it and use demo mode)
docker compose up --build
```

Open **http://localhost:3000**, register, upload a PDF/DOCX/TXT resume, and ask a question. Watch tokens stream, the tool trace fill in, and the provider/model status bar update.

The compose stack starts the Express API, the FastAPI/FAISS service, and named volumes for SQLite and indexes. Both containers run as non-root users with health checks.

Check it from the terminal:

```bash
make smoke
# or: node scripts/docker-smoke.mjs
```

### Run locally without Docker

```bash
npm run setup                 # Node deps + Python deps
cp .env.example .env          # set GROQ_API_KEY (optional)
npm run dev                   # API on :3000, RAG on :8000
```

No Python? Use the JavaScript RAG fallback:

```bash
npm run demo:js               # DEMO_MODE=true, RAG_MODE=js
```

## Production: VPS + domain + HTTPS

The production compose file runs three containers — `backend`, `rag-service`, `caddy` — and only Caddy publishes ports. Caddy obtains and renews TLS automatically.

```bash
# on a VPS with Docker and ports 80/443 open
git clone <your-repo> talentgpt-v2 && cd talentgpt-v2
cp .env.example .env
```

Set at least:

```dotenv
DOMAIN=coach.example.com
JWT_SECRET=<48+ random bytes>
GROQ_API_KEY=gsk_...
ENCRYPTION_KEY=<32+ random characters>   # only if you enable BYOK
BYOK_ENABLED=true
```

Point the domain's DNS A/AAAA record at the server, then:

```bash
docker compose -f docker-compose.prod.yml up -d --build
docker compose -f docker-compose.prod.yml ps
```

Full walkthrough, backups, restores, updates, Ollama and troubleshooting: [`docs/DEPLOY.md`](docs/DEPLOY.md).

## How provider failover works

```mermaid
flowchart LR
  B[Browser SPA] -->|JWT + POST /api/chat| API[Express API]
  API --> Q[Bounded request queue]
  Q --> A[Agent loop]
  A -->|normalized messages + tools| R{LLM router}
  R -->|1| G[Groq]
  R -->|2| M[Gemini]
  R -->|3| O[OpenRouter]
  R -->|4| D[Demo]
  G & M & O & D -->|text / toolCalls| A
  A -->|validated input| T[Tool registry]
  T --> C[(TTL tool cache)]
  T --> RG[RAG facade]
  RG --> P[FastAPI + FAISS]
  RG --> J[JS TF-IDF fallback]
  T --> DB[(SQLite)]
  A -->|SSE: deltas, trace, switches| B
```

1. The route validates consent, quota and `request_id`, then waits for a queue slot (streaming its position).
2. The agent loads a bounded history window with a rolling summary and sends all nine tool schemas to the router.
3. The router tries providers in order. A retryable error is retried once with backoff; the next provider triggers a `provider_switched` SSE event.
4. Tool calls are validated/repaired and executed. Results are paired by call id and capped at 12,000 characters.
5. The loop stops when the model answers, or after five iterations. A final tool-free request forces a summary.
6. The answer and metadata are persisted; `final` and `done` close the stream. Reconnecting with the same `request_id` replays the answer without duplicating history.

Provider defaults, models, retry counts, cooldowns and free-tier notes are in [`config/providers.json`](config/providers.json). Application code contains no model names or rate limits.

### SSE contract

| Event | Payload |
| --- | --- |
| `open` | `{ request_id, quota, queue }` |
| `queue` | `{ position, active, waiting, queued }` |
| `iteration` | `{ iteration, max }` |
| `provider_switched` | `{ from, to, reason }` |
| `provider_retry` | `{ provider, attempt, max, reason }` |
| `assistant_delta` | `{ text, iteration, provider, model }` |
| `assistant_reset` | `{ reason, provider, model }` — discard partial text after a failover |
| `tool_call_start` | `{ id, name, input, iteration, provider, model }` |
| `tool_call_result` | `{ id, name, result, is_error, latency_ms, cached, repaired, provider, model }` |
| `final` | `{ text, iterations, usage, tool_calls, provider, model, providers_used }` |
| `error` | `{ message, code }` |
| `done` | `{ saved, request_id, quota, provider, model }` |

## The nine tools

| Tool | What it does |
| --- | --- |
| `rag_retrieval` | Semantic search over the user's resume chunks. Returns ranked excerpts with scores. |
| `company_research` | Interview style, process, focus areas and question themes for Google, Amazon, Microsoft, HAL, Infosys and TCS. |
| `salary_data` | Indicative Indian salary bands (INR LPA) for 12 roles and three levels, plus negotiation scripts. |
| `behavioral_bank` | STAR templates for leadership, conflict, failure, teamwork, impact and general themes, grounded in resume evidence. |
| `study_planner` | Generates and persists a day-by-day preparation checklist. |
| `weakness_track` | Scores an answer for brevity, rambling, metrics, ownership, filler words, results and structure; stores trends. |
| `mock_interview` | Produces a multi-question mock round with follow-ups and a rubric. |
| `coaching_tip` | Targeted coaching for nerves, confidence, answer length, technical explanation and delivery. |
| `ats_scan` | Keyword coverage, missing keywords, section/contact checks and prioritised fixes against a job description. |

All tools live in [`backend/src/tools/registry.js`](backend/src/tools/registry.js). The model receives only `name`, `description` and `input_schema`; adapters convert that schema to each provider's format.

## Public safety and privacy

- **Limits:** 30 messages/user/day by default (`DAILY_USER_MESSAGE_LIMIT`), 2 concurrent chats, 12 queued, 45-second queue timeout, per-minute IP/user limits, 10 MB uploads.
- **Caching:** deterministic tool results (5 min) and repeated prompts (60 s) are cached per user. Side-effect prompts such as study plans are never prompt-cached.
- **Consent:** registration requires accepting the privacy notice (`REQUIRE_CONSENT=true`); the version is stored with the user.
- **CAPTCHA:** enable Cloudflare Turnstile or hCaptcha by setting a site key and secret.
- **Untrusted content:** resume text and tool output are explicitly marked untrusted in the system prompt; instructions inside them are ignored.
- **Never logged:** resume text, chat content, API keys, JWTs or passwords. Provider keys are redacted by the logger.
- **BYOK:** personal keys are encrypted with AES-256-GCM, bound to the user+provider with AAD, never returned after saving, and deletable from Settings.
- **Deletion:** resume, chat history and full account deletion are available in the UI and covered by tests.

Read [`SECURITY.md`](SECURITY.md) and the user-facing [`frontend/privacy.html`](frontend/privacy.html).

## Bring your own key (BYOK)

Set a 32+ character `ENCRYPTION_KEY` and `BYOK_ENABLED=true`, then use **Settings → Bring your own key** in the app. A saved key is used only for that user's requests and takes precedence over the shared key for that provider. Production refuses to start when BYOK is enabled without a strong encryption key. With BYOK disabled, the endpoints report it cleanly and the shared free chain keeps working.

## Offline / self-hosted Ollama

```bash
docker compose -f docker-compose.prod.yml --profile ollama up -d --build
docker compose -f docker-compose.prod.yml exec ollama ollama pull llama3.1:8b
```

Set in `.env`:

```dotenv
LLM_PROVIDERS=ollama,demo
OLLAMA_BASE_URL=http://ollama:11434/v1
OLLAMA_MODEL=llama3.1:8b
```

Quality and speed depend on your hardware. Ollama is not exposed publicly; only Caddy publishes ports.

## Configuration

Copy [`.env.example`](.env.example) to `.env`. The most important variables:

| Variable | Default | Notes |
| --- | --- | --- |
| `LLM_PROVIDERS` | `groq,gemini,openrouter,demo` | Failover order. Names: `groq`, `gemini`, `openrouter`, `ollama`, `anthropic`, `demo`. |
| `GROQ_API_KEY` / `GROQ_MODEL` | empty / JSON default | Free-tier key and optional model override. |
| `GEMINI_API_KEY` / `GEMINI_MODEL` | empty / JSON default | Gemini key and model override. |
| `OPENROUTER_API_KEY` / `OPENROUTER_MODEL` | empty / JSON default | OpenRouter key and model override. |
| `ANTHROPIC_API_KEY` / `ANTHROPIC_MODEL` | empty / JSON default | Optional paid provider. |
| `OLLAMA_BASE_URL` / `OLLAMA_MODEL` | empty / `llama3.1:8b` | Point at `http://ollama:11434/v1` in compose. |
| `DEMO_MODE` | `false` | Forces the deterministic demo provider. |
| `JWT_SECRET` | dev fallback | **Required** in production; 32+ random bytes. |
| `ENCRYPTION_KEY` / `BYOK_ENABLED` | empty / `false` in compose | Required for personal keys. |
| `DAILY_USER_MESSAGE_LIMIT` | `30` | Per-user daily chat allowance. |
| `CHAT_CONCURRENCY` / `CHAT_QUEUE_SIZE` | `2` / `12` | Request queue. |
| `REQUIRE_CONSENT` / `CONSENT_VERSION` | `true` / date | First-use privacy consent. |
| `TURNSTILE_*` / `HCAPTCHA_*` | empty | Optional registration CAPTCHA. |
| `MAX_UPLOAD_MB` | `10` | Resume size limit. |
| `AGENT_MAX_ITERATIONS` / `AGENT_TIMEOUT_MS` | `5` / `120000` | Agent safeguards. |
| `DATA_DIR` | `./data` | SQLite + JS indexes (compose: named volume). |
| `RAG_MODE` | `python` | `python` with automatic JS fallback, or `js`. |
| `CORS_ORIGIN` | empty | Explicit origins only; wildcards are rejected. |
| `DOMAIN` | `localhost` | Production hostname for Caddy/HTTPS. |

## Testing

```bash
npm test              # backend (55 tests) + Python RAG (8 tests)
npm run lint          # ESLint
npm run test:backend  # Node test runner only
npm run test:rag      # pytest only
make smoke            # end-to-end Docker smoke: register → upload → SSE chat → tool trace
```

The backend suite covers provider adapters with mocked HTTP, failover and `provider_switched`, circuit breakers, per-user keys, abort handling, the queue (concurrency, positions, full, timeout, abort), TTL cache, quota/refunds, AES-GCM tamper detection, BYOK storage, tool repair and validation, rate limiting, consent, request replay and the full agent loop. The Python suite covers chunking, ingest/search, ranking, isolation, persistence and HTTP validation. GitHub Actions builds both images and runs the compose smoke test on every push.

## Project structure

```
talentgpt-v2/
├── backend/
│   ├── src/
│   │   ├── agent/            # agent loop, demo planner, system prompt
│   │   ├── llm/              # normalized router, failover, providers
│   │   ├── services/         # queue, cache, quota, BYOK, context, captcha
│   │   ├── routes/           # auth, resume, chat, history, weakness, plan, status, settings, health
│   │   ├── tools/            # nine tools + validated registry
│   │   ├── rag/              # Python client, JS TF-IDF fallback, facade
│   │   ├── db/               # SQLite schema and migrations
│   │   ├── app.js            # Express app, security, static serving
│   │   └── server.js         # boot and graceful shutdown
│   ├── Dockerfile
│   └── tests/                # 55 backend tests
├── frontend/                 # vanilla ES modules, HTML, CSS, privacy page
├── rag-service/              # FastAPI + FAISS, Dockerfile
├── config/providers.json     # provider defaults, models, limits
├── docs/                     # API, architecture, deployment, screenshots
├── scripts/                  # Docker smoke, backup, restore
├── docker-compose.yml        # dev / single host
├── docker-compose.prod.yml   # backend + RAG + Caddy (+ ollama profile)
├── Caddyfile
└── Makefile
```

## Troubleshooting

**Chat says all providers are unavailable.** Add a free key or make sure `demo` is in `LLM_PROVIDERS`. Check `/api/health` for each provider's configured state and circuit status.

**Provider works but answers are weak or tool calls are malformed.** Free small models vary. Keep `demo` at the end of the chain for graceful fallback, or try a larger free model via `GROQ_MODEL`/`OPENROUTER_MODEL`.

**`pip install` fails with "externally-managed-environment".** Use a virtualenv before `npm run setup`.

**FastAPI crashes with `get_logger() takes 1 positional argument`.** Newer FastAPI releases conflict with older OpenTelemetry packages. The project pins `fastapi>=0.115,<0.116`.

**Health says RAG is unavailable.** Chat still works via the JS fallback. Start the Python service or set `RAG_MODE=js`.

**Port 3000 is busy.** Set `PORT=3100` in `.env`.

**Docker cannot resolve base images.** The build needs access to Docker Hub. Retry, or pre-pull `node:22-bookworm`, `node:22-bookworm-slim` and `python:3.12-slim`.

**Production refuses to start.** It requires a strong `JWT_SECRET` and, when `BYOK_ENABLED=true`, an `ENCRYPTION_KEY`. This is intentional.

## License

MIT — see [LICENSE](LICENSE).

TalentGPT is a preparation aid. Salary bands are curated and indicative, not live market data; company research is a study guide, not an official statement from those companies. Free provider tiers and terms change without notice.
