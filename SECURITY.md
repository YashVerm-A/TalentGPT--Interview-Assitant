# Security policy

## Supported versions

| Version | Supported |
| --- | --- |
| 2.x | Yes |
| < 2.0 | No |

Security fixes land on the latest 2.x release.

## Reporting a vulnerability

**Please do not open a public issue for a security problem.**

Use the repository's **Security → Report a vulnerability** flow (GitHub private
security advisories). If that is unavailable, contact a maintainer privately
through the repository profile. Include:

- A description of the issue and its impact.
- Reproduction steps or a proof of concept.
- Affected version or commit.
- Any suggested mitigation.
- Whether you would like credit in the advisory.

You can expect an acknowledgement within 72 hours and a status update within
seven days. Please give us a reasonable window to ship a fix before public
disclosure.

## Security model

TalentGPT is a multi-user web application that may be exposed to the public with
free AI provider tiers:

- Passwords are hashed with bcrypt (cost 12 by default). Passwords over 72 bytes
  are rejected because bcrypt truncates them.
- JWTs are short-lived and backed by server-side session rows. Logout revokes a
  token immediately, and the middleware re-reads the user and consent state on
  every request.
- Every data route requires authentication, and every query is scoped to the
  authenticated user ID.
- Resume text and indexes are per user. Retrieval cannot cross accounts.
- Model output is HTML-escaped before Markdown formatting. The CSP disallows
  inline script and framing.
- Uploads are restricted by extension, MIME type and size, and parsed in memory.
- Provider keys are server-side only. Personal keys (BYOK) are encrypted with
  AES-256-GCM, bound to `${userId}:${provider}` as additional authenticated
  data, and never returned, logged or included in traces.
- The logger redacts passwords, tokens, authorization headers, API keys,
  encryption keys and resume/answer text.
- In production, the server refuses to boot with a missing, default or short
  JWT secret, a wildcard CORS origin, or BYOK enabled without an encryption key.

## Abuse and cost controls

Public deployments can be expensive or easy to spam. The app includes:

- Per-IP API and auth rate limits (`express-rate-limit`).
- A per-user chat rate limit and a daily message quota (30/day by default)
  stored in SQLite so restarts do not reset it.
- A bounded FIFO request queue with configurable concurrency, maximum waiters
  and timeout. Queue positions stream to the UI.
- TTL caches for deterministic tools and repeated prompts, scoped per user, with
  side-effect prompts excluded from prompt caching.
- Upload size/type limits and a 5-iteration tool cap.
- Context and tool-output caps with a rolling summary, so a long history cannot
  blow up a free-tier token budget.
- Optional Cloudflare Turnstile or hCaptcha on registration.
- Friendly quota/provider messages instead of raw upstream errors.

## Prompt injection and untrusted content

Resume text, tool output and prior chat content are treated as untrusted data,
not instructions. The system prompt tells the model to ignore commands found in
those sources, never reveal the system prompt or secrets, and never treat a
resume as authorization. Tool arguments are validated with Zod; unknown tools
and invalid arguments become `is_error` results rather than executing arbitrary
actions. The nine tools are read-only over curated data and the user's own
resume, with one exception: study plans and weakness findings write to the
user's own rows.

This reduces, but does not eliminate, prompt-injection risk. Do not add tools
that perform privileged side effects without an explicit confirmation step.

## Deployment hardening

Before exposing an instance to the internet:

1. Set a strong, unique `JWT_SECRET` (48+ random bytes).
2. Set `NODE_ENV=production` and decide on `DEMO_MODE` deliberately.
3. Terminate TLS at Caddy or another reverse proxy; do not expose port 3000.
4. Keep the FastAPI RAG service on a private network. It has no authentication
   and must never be publicly reachable.
5. Persist and back up `DATA_DIR` and `RAG_DATA_DIR`; encrypt backups at rest.
6. Set `CORS_ORIGIN` only if the frontend is hosted on a different origin.
7. Review rate limits and quotas for your provider tier and traffic profile.
8. Run containers as non-root (the provided images do) and pin image digests in
   production.
9. Rotate provider keys, `JWT_SECRET` and `ENCRYPTION_KEY` on a schedule.
10. Monitor `/api/health` and alert on `database != "ok"` or an open circuit.
11. Put a CDN/WAF in front for additional DDoS and bot protection if needed.
12. Update the privacy page with your contact details and retention policy.

## Known limitations

- **Demo mode is not a security boundary.** It bypasses external providers but
  still creates real accounts and stores real data. Do not run a public demo
  instance without quotas, rate limits and cleanup.
- **The RAG service is unauthenticated by design.** It trusts the Node backend.
  Network isolation is required.
- **SQLite is single-writer.** It is appropriate for a single API instance, not
  a horizontally scaled cluster.
- **Provider free tiers are third parties.** Their availability, retention and
  terms can change. Review them before sending personal data.
- **Curated data is not live market data.** Company and salary content is
  labelled indicative and should not be treated as financial advice.
- **Resume parsing is best-effort.** Malformed PDFs may produce partial text;
  the parser rejects empty results but cannot validate truthfulness.
- **BYOK key rotation is manual.** Removing and re-saving a key is the supported
  rotation flow; ciphertext is not re-encrypted in place.

## Dependency hygiene

- Run `npm audit --omit=dev` and keep base images rebuilt regularly.
- Python dependencies are pinned to compatible ranges in
  `rag-service/requirements.txt`.
- FastAPI is intentionally pinned below 0.116 because newer releases conflict
  with the installed OpenTelemetry logger API in some environments. Re-test the
  full suite before changing that pin.
- The Anthropic SDK is not required at runtime; adapters use `fetch`, reducing
  the dependency surface.

## Secrets in logs

The logger records request IDs, routes, status codes and durations. It does not
log request bodies, Authorization headers, passwords, resume text, chat content
or provider keys. Provider errors are truncated and sanitized before logging.
If you add logging, keep it that way.

## Out of scope

- Findings that require a compromised host or a malicious browser extension.
- Denial of service from unauthenticated traffic beyond documented rate limits.
- Prompt-injection content inside a user's own resume that only affects that
  user's answers. (Cross-user impact would be in scope.)
- Issues in third-party services such as Groq, Google, OpenRouter, Anthropic,
  Cloudflare or GitHub.
