# CloudPulse developer commands. See docs/SETUP.md.
.PHONY: install dev dev-api dev-monitor dev-web e2e db-start db-stop db-reset test test-db test-unit test-agent agent check build load

TEST_DB_URL ?= postgres://postgres:postgres@localhost:5433/postgres

install:
	pnpm install

db-start:
	cd packages/db && npx supabase start

db-stop:
	cd packages/db && npx supabase stop

db-reset:
	cd packages/db && npx supabase db reset

dev-api:
	pnpm --filter @cloudpulse/api dev

# Runs the cron Worker locally; trigger a tick with: curl 'http://localhost:8788/__scheduled?cron=*+*+*+*+*'
dev-monitor:
	pnpm --filter @cloudpulse/monitor exec wrangler dev --test-scheduled --port 8788

dev-web:
	pnpm --filter @cloudpulse/web dev

# Runs API and web together (database must already be running: make db-start).
dev:
	pnpm --parallel --filter @cloudpulse/api --filter @cloudpulse/web dev

# pgTAP runs inside the test-db container, so only Docker is needed on the host.
test-db:
	docker compose up -d --build --wait test-db
	docker compose exec -T -e DATABASE_ADMIN_URL=postgres://postgres:postgres@localhost:5432/postgres test-db bash /repo/scripts/test-db.sh

test-unit:
	pnpm --filter @cloudpulse/shared test
	pnpm --filter @cloudpulse/core test
	pnpm --filter @cloudpulse/web test
	docker compose up -d --wait test-db
	TEST_DATABASE_ADMIN_URL=$(TEST_DB_URL) pnpm --filter @cloudpulse/api test
	TEST_DATABASE_ADMIN_URL=$(TEST_DB_URL) pnpm --filter @cloudpulse/monitor test

test-agent:
	cd services/agent && gofmt -l . && go vet ./... && go test ./...

# Builds the agent for this machine into ./dist (releases use .github/workflows/agent-release.yml).
agent:
	cd services/agent && go build -trimpath -o ../../dist/cloudpulse-agent ./cmd/cloudpulse-agent

test: test-db test-unit test-agent

check:
	pnpm format:check
	pnpm lint
	pnpm typecheck

build:
	pnpm --filter @cloudpulse/web build
	pnpm --filter @cloudpulse/api build

# Playwright end-to-end: web + API (wrangler dev) + Postgres + fake auth, all local.
e2e:
	docker compose up -d --wait test-db
	TEST_DATABASE_ADMIN_URL=$(TEST_DB_URL) pnpm --filter @cloudpulse/e2e e2e

# Local-only load test against wrangler dev and local Postgres (never production). docs/LOAD_TEST.md
load:
	pnpm --filter @cloudpulse/load load
