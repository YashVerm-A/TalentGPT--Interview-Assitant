# Deploying TalentGPT v2

This guide takes a fresh Linux VPS to a public HTTPS deployment with Caddy,
SQLite persistence, backups and an optional self-hosted Ollama model.

## 1. What you need

- A VPS with **2 vCPU / 2 GB RAM** minimum (4 GB if you enable Ollama).
- Docker Engine 24+ with the Compose plugin.
- A domain or subdomain, e.g. `coach.example.com`.
- Ports **80** and **443** open in the firewall.
- Optional: a free Groq/Gemini/OpenRouter API key. Without one the stack still
  runs in deterministic demo mode.

## 2. DNS

Create an `A` record (and `AAAA` if you use IPv6) pointing the hostname at the
server's public IP. Wait for propagation:

```bash
dig +short coach.example.com
```

Caddy needs DNS to resolve before it can issue a certificate.

## 3. Install Docker

```bash
curl -fsSL https://get.docker.com | sh
sudo usermod -aG docker "$USER"
newgrp docker
docker version
docker compose version
```

## 4. Get the code and configure

```bash
git clone <your-repository-url> talentgpt-v2
cd talentgpt-v2
cp .env.example .env
```

Generate the two secrets:

```bash
node -e "console.log('JWT_SECRET=' + require('crypto').randomBytes(48).toString('hex'))"
node -e "console.log('ENCRYPTION_KEY=' + require('crypto').randomBytes(32).toString('base64url'))"
```

Edit `.env`:

```dotenv
DOMAIN=coach.example.com
ACME_EMAIL=you@example.com

JWT_SECRET=<generated>
ENCRYPTION_KEY=<generated>
BYOK_ENABLED=true            # optional personal API keys

LLM_PROVIDERS=groq,gemini,openrouter,demo
GROQ_API_KEY=gsk_...
# GEMINI_API_KEY=...
# OPENROUTER_API_KEY=...

DAILY_USER_MESSAGE_LIMIT=30
CHAT_CONCURRENCY=2
CHAT_QUEUE_SIZE=12
REQUIRE_CONSENT=true
```

`JWT_SECRET` is mandatory in production. When `BYOK_ENABLED=true`,
`ENCRYPTION_KEY` is mandatory too. The app refuses to start otherwise.

## 5. Start the production stack

```bash
docker compose -f docker-compose.prod.yml up -d --build
docker compose -f docker-compose.prod.yml ps
```

What starts:

| Service | Exposure | Purpose |
| --- | --- | --- |
| `caddy` | public `80`, `443` | TLS termination, compression, SSE-friendly proxying |
| `backend` | internal only | Express API + static frontend |
| `rag-service` | internal only | FastAPI + FAISS |
| `ollama` | internal only, profile `ollama` | Optional self-hosted models |

Caddy retries certificate issuance automatically. Watch it:

```bash
docker compose -f docker-compose.prod.yml logs -f caddy
```

Then open `https://coach.example.com`.

## 6. Verify the deployment

```bash
curl -fsS https://coach.example.com/api/health | jq
SMOKE_BASE_URL=https://coach.example.com node scripts/docker-smoke.mjs
```

The smoke test registers a throwaway account, uploads a sample resume, opens a
live SSE chat, and asserts that tool calls and a final answer were streamed.

Health output includes the provider chain, configured flags, circuit state and
the active model. It never includes keys.

## 7. Backups

```bash
make backup
# backups/20261205T101500Z/{talentgpt.db,indexes.tgz,providers.json}
```

The script uses SQLite's online backup API, so it is safe while the app is
running. Backups contain personal data: keep them mode `600`, encrypt them at
rest, and copy them off-host. A simple cron job:

```cron
15 3 * * * cd /srv/talentgpt-v2 && ./scripts/backup.sh >> /var/log/talentgpt-backup.log 2>&1
```

Restore:

```bash
make restore BACKUP=backups/20261205T101500Z
```

Restore stops the backend, replaces the database, restores the JS index
directory, and starts the backend again. Test a restore on a staging host before
you need it.

## 8. Updating

```bash
git pull
docker compose -f docker-compose.prod.yml up -d --build
docker compose -f docker-compose.prod.yml ps
curl -fsS https://coach.example.com/api/health >/dev/null && echo healthy
```

SQLite migrations run automatically at startup and are additive. Take a backup
before major upgrades.

## 9. Logs and monitoring

```bash
docker compose -f docker-compose.prod.yml logs -f --tail=200 backend
docker compose -f docker-compose.prod.yml logs -f --tail=200 caddy
```

Each container uses Docker's `json-file` driver with `max-size=10m` and
`max-file=3`. Monitor:

- `GET /api/health` — database, RAG and provider status.
- Container health checks in `docker compose ps`.
- HTTP 5xx rate and latency at Caddy.
- Disk usage of the `backend-data` and `rag-data` volumes.

## 10. Optional Ollama

```bash
docker compose -f docker-compose.prod.yml --profile ollama up -d
docker compose -f docker-compose.prod.yml exec ollama ollama pull llama3.1:8b
```

Set in `.env` and restart the backend:

```dotenv
LLM_PROVIDERS=ollama,demo
OLLAMA_BASE_URL=http://ollama:11434/v1
OLLAMA_MODEL=llama3.1:8b
```

Ollama is not published to the host. Expect model quality and speed to depend
heavily on CPU/GPU and RAM.

## 11. Hardening checklist

- [ ] `JWT_SECRET` and `ENCRYPTION_KEY` are unique and backed up in a password manager.
- [ ] `CORS_ORIGIN` is empty (same-origin) or lists exact origins.
- [ ] `REQUIRE_CONSENT=true` and the privacy page is updated with your contact.
- [ ] A CAPTCHA is enabled on public registration if you see bot signups.
- [ ] `DAILY_USER_MESSAGE_LIMIT`, concurrency and queue sizes match your provider quota.
- [ ] Ports 3000 and 8000 are **not** reachable from the internet.
- [ ] Backups run and a restore has been tested.
- [ ] `npm audit --omit=dev` and image rebuilds are part of your maintenance.
- [ ] Provider keys are rotated if they were ever pasted into a chat or log.
- [ ] Uptime monitoring checks `/api/health` and the public URL.

## 12. Troubleshooting

**Certificate not issued.** Confirm DNS points at the server, ports 80/443 are
open, and the `caddy` logs show the ACME challenge. Rate limits from Let's
Encrypt require waiting if you retry too often.

**Backend restarts at boot.** Check `docker compose logs backend`. In production
the most common cause is a missing/weak `JWT_SECRET`, or `BYOK_ENABLED=true`
without `ENCRYPTION_KEY`.

**Everything is in demo mode.** Health shows the active provider. Add a key and
ensure the provider name is in `LLM_PROVIDERS` (`groq,gemini,openrouter,demo`).

**429 from a provider.** The router retries once, then switches. The UI shows a
`provider_switched` trace entry. If all providers are limited, users get a
friendly "all providers unavailable" message and their quota is refunded.

**Queue is always full.** Raise `CHAT_CONCURRENCY` only if your provider quota
allows it; otherwise reduce the daily limit or add another provider.

**SQLite disk grows.** Chat history is capped in prompts but not automatically
deleted. Use the account/history deletion controls, or schedule retention SQL
against the `backend-data` volume.

## 13. Single-host scope

SQLite is a single-writer database. Run **one** backend replica. To scale
horizontally later, move to Postgres and a shared cache/queue; the provider and
agent layers are already stateless.
