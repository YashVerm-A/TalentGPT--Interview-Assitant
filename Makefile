# TalentGPT v2 — common operations.
#
#   make up        build and start the dev/single-host stack (http://localhost:3000)
#   make test      backend + RAG tests, then lint
#   make backup    snapshot SQLite + FAISS indexes into ./backups/<timestamp>/
#   make restore BACKUP=backups/<timestamp>
#   make prod-up   production stack with Caddy + automatic HTTPS

SHELL := /bin/bash
COMPOSE ?= docker compose
PROD_COMPOSE ?= docker compose -f docker-compose.prod.yml
BACKUP ?=

.PHONY: help up down logs ps test test-backend test-rag lint smoke demo backup restore prod-up prod-down prod-logs build audit

help:
	@sed -n '2,9p' Makefile | sed 's/^# \{0,1\}//'

up:
	$(COMPOSE) up -d --build
	@echo "TalentGPT is starting on http://localhost:$${PORT:-3000}"

down:
	$(COMPOSE) down

logs:
	$(COMPOSE) logs -f --tail=200

ps:
	$(COMPOSE) ps

test: test-backend test-rag lint

test-backend:
	npm run test:backend

test-rag:
	npm run test:rag

lint:
	npm run lint

smoke:
	node scripts/docker-smoke.mjs

demo:
	DEMO_MODE=true $(COMPOSE) up -d --build
	@echo "Demo mode: real tools, deterministic answers, no provider key."

backup:
	./scripts/backup.sh

restore:
	@test -n "$(BACKUP)" || (echo "Usage: make restore BACKUP=backups/<timestamp>" && exit 1)
	./scripts/restore.sh "$(BACKUP)"

build:
	$(COMPOSE) build

audit:
	npm audit --omit=dev

prod-up:
	$(PROD_COMPOSE) up -d --build

prod-down:
	$(PROD_COMPOSE) down

prod-logs:
	$(PROD_COMPOSE) logs -f --tail=200
