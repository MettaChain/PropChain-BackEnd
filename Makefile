# ==============================================================================
# PropChain Backend Makefile (#1716)
# ==============================================================================
# Provides ergonomic developer & CI shortcuts for development, testing, linting,
# Prisma database migrations, and Docker Compose workflows.
#
# Backward Compatibility:
#   - Wraps existing `package.json` scripts without altering npm workflows.
#   - `NPM` and `DOCKER_COMPOSE` can be overridden (e.g. `DOCKER_COMPOSE=docker-compose`).
#
# Security & Operational Impact:
#   - No secrets or credentials are embedded; environment values resolve from `.env`
#     or the caller's shell/CI environment.
#   - Destructive targets (`migrate-reset`, `docker-clean`) require `CONFIRM=1`
#     to prevent accidental data or volume loss.
# ==============================================================================

SHELL := /bin/sh
.DEFAULT_GOAL := help

NPM ?= npm
NPX ?= npx --no-install
DOCKER_COMPOSE ?= docker compose

.PHONY: help \
	install build dev start start-debug start-prod \
	test test-watch test-cov test-db test-all test-i18n \
	lint lint-check format format-check typecheck \
	migrate migrate-deploy migrate-reset db-generate db-seed db-studio \
	docker-build docker-up docker-down docker-restart docker-logs docker-ps docker-clean

##@ General

help: ## Display available Makefile commands
	@awk 'BEGIN {FS = ":.*##"; printf "\nUsage:\n  make \033[36m<target>\033[0m\n"} \
		/^[a-zA-Z0-9_-]+:.*?##/ { printf "  \033[36m%-18s\033[0m %s\n", $$1, $$2 } \
		/^##@/ { printf "\n\033[1m%s\033[0m\n", substr($$0, 5) } ' "$(CURDIR)/Makefile"

##@ Development & Build

install: ## Install project dependencies via npm
	$(NPM) install

dev: ## Start NestJS server in watch (hot-reload) mode
	$(NPM) run start:dev

start: ## Start NestJS server
	$(NPM) run start

start-debug: ## Start NestJS server in debug + watch mode
	$(NPM) run start:debug

start-prod: ## Start compiled production server from dist/
	$(NPM) run start:prod

build: ## Compile NestJS application to dist/
	$(NPM) run build

##@ Testing

test: ## Run unit test suite
	$(NPM) test

test-watch: ## Run unit tests in interactive watch mode
	$(NPM) run test:watch

test-cov: ## Run unit tests with coverage report
	$(NPM) run test:cov

test-db: ## Run database integration tests sequentially
	$(NPM) run test:database

test-all: ## Run unit and database test suites
	$(NPM) run test:all

test-i18n: ## Verify i18n translation catalogue symmetry
	$(NPM) run check:i18n

##@ Code Quality & Linting

lint: ## Run ESLint with automatic fixes
	$(NPM) run lint

lint-check: ## Run ESLint in read-only CI check mode (zero warnings)
	$(NPX) eslint "{src,apps,libs,test}/**/*.ts" --max-warnings=0

format: ## Format TypeScript sources and tests with Prettier
	$(NPM) run format

format-check: ## Verify formatting without modifying files
	$(NPX) prettier --check "src/**/*.ts" "test/**/*.ts"

typecheck: ## Validate strict tsconfig flags and run TypeScript type-check
	$(NPM) run check:tsconfig-strict
	$(NPX) tsc --noEmit

##@ Database & Migrations

migrate: ## Run Prisma migrations in development (prisma migrate dev)
	$(NPM) run migrate

migrate-deploy: ## Apply pending Prisma migrations (production/CI safe)
	$(NPM) run migrate:deploy

migrate-reset: ## Reset database and re-apply migrations (requires CONFIRM=1)
	@if [ "$(CONFIRM)" != "1" ]; then \
		echo "Error: migrate-reset is destructive. Re-run with CONFIRM=1."; \
		exit 1; \
	fi
	$(NPM) run migrate:reset

db-generate: ## Generate Prisma Client artifacts
	$(NPM) run db:generate

db-seed: ## Seed database with initial data
	$(NPM) run db:seed

db-studio: ## Launch Prisma Studio GUI
	$(NPM) run db:studio

##@ Docker

docker-build: ## Build Docker Compose images
	$(DOCKER_COMPOSE) build

docker-up: ## Start Docker Compose stack (app, postgres, pgbouncer, redis) in background
	$(DOCKER_COMPOSE) up -d

docker-down: ## Stop and remove Docker Compose containers
	$(DOCKER_COMPOSE) down

docker-restart: ## Restart Docker Compose services
	$(DOCKER_COMPOSE) restart

docker-logs: ## Tail logs from Docker Compose services
	$(DOCKER_COMPOSE) logs -f

docker-ps: ## Show status of Docker Compose services
	$(DOCKER_COMPOSE) ps

docker-clean: ## Stop containers and remove volumes/orphans (requires CONFIRM=1)
	@if [ "$(CONFIRM)" != "1" ]; then \
		echo "Error: docker-clean deletes persistent volumes. Re-run with CONFIRM=1."; \
		exit 1; \
	fi
	$(DOCKER_COMPOSE) down -v --remove-orphans
