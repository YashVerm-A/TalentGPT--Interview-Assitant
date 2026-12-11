#
# TalentGPT v2 backend image.
# Build from the repository root:
#   docker build -f backend/Dockerfile -t talentgpt-backend .
#
# The image contains the Express API and the static frontend. The Python RAG
# service runs in its own container (see rag-service/Dockerfile).

# ---------------------------------------------------------------------------
# Dependencies
# The full Node image carries the toolchain in case a prebuilt better-sqlite3
# binary is unavailable for the target platform.
# ---------------------------------------------------------------------------
FROM node:22-bookworm AS deps

WORKDIR /app

COPY package.json package-lock.json ./
COPY backend/package.json ./backend/package.json

RUN npm ci --omit=dev --no-audit --no-fund

# ---------------------------------------------------------------------------
# Runtime
# ---------------------------------------------------------------------------
FROM node:22-bookworm-slim AS runtime

ENV NODE_ENV=production \
    PORT=3000 \
    DATA_DIR=/app/data \
    PROVIDERS_CONFIG_PATH=/app/config/providers.json

WORKDIR /app

RUN apt-get update \
    && apt-get install -y --no-install-recommends ca-certificates \
    && rm -rf /var/lib/apt/lists/*

COPY --from=deps /app/node_modules ./node_modules
COPY package.json package-lock.json ./
COPY backend/package.json ./backend/package.json
COPY backend/src ./backend/src
COPY frontend ./frontend
COPY config ./config

RUN mkdir -p /app/data && chown -R node:node /app

USER node

EXPOSE 3000

HEALTHCHECK --interval=30s --timeout=5s --start-period=20s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:3000/api/health').then((r) => process.exit(r.ok ? 0 : 1)).catch(() => process.exit(1))"

CMD ["node", "backend/src/server.js"]
