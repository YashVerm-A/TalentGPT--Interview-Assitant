#!/usr/bin/env bash
# Snapshot the SQLite database and RAG indexes from the running stack.
# Usage: ./scripts/backup.sh [backup-dir]
set -euo pipefail

cd "$(dirname "$0")/.."

COMPOSE_FILE="${COMPOSE_FILE:-docker-compose.yml}"
SERVICE="${BACKEND_SERVICE:-backend}"
OUT="${1:-backups/$(date -u +%Y%m%dT%H%M%SZ)}"

mkdir -p "$OUT"
chmod 700 "$OUT"

echo "==> Creating a consistent SQLite backup"
# better-sqlite3's online backup API avoids copying a half-written WAL.
"${DOCKER_COMPOSE:-docker compose}" -f "$COMPOSE_FILE" exec -T "$SERVICE" \
  node --input-type=module -e "
    import Database from 'better-sqlite3';
    const source = new Database(process.env.DB_PATH || '/app/data/talentgpt.db');
    await source.backup('/tmp/talentgpt-backup.db');
    source.close();
  "
"${DOCKER_COMPOSE:-docker compose}" -f "$COMPOSE_FILE" cp \
  "$SERVICE:/tmp/talentgpt-backup.db" "$OUT/talentgpt.db"

echo "==> Archiving RAG indexes"
if "${DOCKER_COMPOSE:-docker compose}" -f "$COMPOSE_FILE" exec -T "$SERVICE" \
  sh -c 'test -d /app/data/indexes && tar -czf /tmp/talentgpt-indexes.tgz -C /app/data indexes'; then
  "${DOCKER_COMPOSE:-docker compose}" -f "$COMPOSE_FILE" cp \
    "$SERVICE:/tmp/talentgpt-indexes.tgz" "$OUT/indexes.tgz"
else
  echo "    (no JS index directory yet; Python RAG data lives in the rag-data volume)"
fi

if [ -f config/providers.json ]; then
  cp config/providers.json "$OUT/providers.json"
fi

chmod 600 "$OUT"/*
echo "==> Backup written to $OUT"
echo "    Contains personal data. Keep it private and rotate it off-host."
