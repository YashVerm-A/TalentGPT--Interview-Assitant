#!/usr/bin/env bash
# Restore a snapshot made by scripts/backup.sh.
# Usage: ./scripts/restore.sh backups/20261205T101500Z
set -euo pipefail

cd "$(dirname "$0")/.."

SRC="${1:-}"
if [ -z "$SRC" ]; then
  echo "Usage: $0 backups/<timestamp>" >&2
  exit 1
fi
if [ ! -f "$SRC/talentgpt.db" ]; then
  echo "No talentgpt.db found in $SRC" >&2
  exit 1
fi

COMPOSE_FILE="${COMPOSE_FILE:-docker-compose.yml}"
SERVICE="${BACKEND_SERVICE:-backend}"
DC="${DOCKER_COMPOSE:-docker compose}"

echo "==> Stopping $SERVICE"
$DC -f "$COMPOSE_FILE" stop "$SERVICE"

echo "==> Restoring SQLite database"
$DC -f "$COMPOSE_FILE" run --rm --no-deps --entrypoint sh "$SERVICE" \
  -c 'rm -f /app/data/talentgpt.db-wal /app/data/talentgpt.db-shm'
$DC -f "$COMPOSE_FILE" cp "$SRC/talentgpt.db" "$SERVICE:/app/data/talentgpt.db"

if [ -f "$SRC/indexes.tgz" ]; then
  echo "==> Restoring RAG indexes"
  $DC -f "$COMPOSE_FILE" run --rm --no-deps -v "$PWD/$SRC:/backup:ro" \
    --entrypoint sh "$SERVICE" \
    -c 'rm -rf /app/data/indexes && tar -xzf /backup/indexes.tgz -C /app/data'
fi

echo "==> Starting $SERVICE"
$DC -f "$COMPOSE_FILE" start "$SERVICE"
echo "==> Restore complete"
