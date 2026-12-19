# Production Deployment Runbook

This runbook covers production deployments, database migrations, rollbacks, and post-deploy smoke tests for **PropChain-BackEnd**.

> Related guides: [Incident Runbook](INCIDENT_RUNBOOK.md) · [Rate-Limit Incident Runbook](INCIDENT_RUNBOOK_RATE_LIMIT.md) · [Health Probes](../src/health/README.md) · [Backup Module](../src/backup/README.md)

---

## 1. Pre-Deployment Checklist

Verify every item before promoting a release to production:

- [ ] **CI & quality gates passed** (`.github/workflows/ci.yml` and `.github/workflows/dependency-audit.yml`):
  ```bash
  npm ci
  npm run check:tsconfig-strict
  npm run typecheck
  npm run lint:check
  npm run format:check
  npm run test:all
  npm run test:cov
  npm run build
  ```
- [ ] **Migrations validated for destructive SQL & schema validity**:
  ```bash
  npx ts-node scripts/validate-migrations.ts
  npx prisma validate
  ```
- [ ] **Production environment variables verified** (`src/utils/validate-env.ts` aborts boot if any required variable is missing or invalid):
  - `NODE_ENV=production`
  - `DATABASE_URL` (pointing to PgBouncer `:6432` with `?pgbouncer=true` when `PGBOUNCER_ENABLED=true`, or direct PostgreSQL `:5432`)
  - `JWT_SECRET` and `JWT_REFRESH_SECRET` (each **>= 32 characters**)
  - `RECAPTCHA_SECRET` (required unless `CAPTCHA_BYPASS=true`; **never** bypass in production)
  - `REDIS_HOST`, `REDIS_PORT`, `REDIS_PASSWORD` (and `REDIS_DB`)
  - `CORS_ORIGINS` (explicit comma-separated origins; wildcard `*` is rejected in production in `src/main.ts`)
  - `TRUST_PROXY` (set to your reverse-proxy hop count/CIDR so `RateLimitGuard` hashes real client IPs from `X-Forwarded-For`)
  - If `BLOCKCHAIN_ENABLED=true`: `BLOCKCHAIN_RPC_URL` (valid `http(s)` non-placeholder URL), `BLOCKCHAIN_CONTRACT_ADDRESS` (valid non-zero EIP-55 checksummed address), `BLOCKCHAIN_PRIVATE_KEY` (`0x`-prefixed 32-byte hex), and optional `BLOCKCHAIN_RPC_URLS` fallback list
  - Optional dedicated metrics listener: `METRICS_PORT` + `METRICS_BEARER_TOKEN`
- [ ] **Runtime prerequisites confirmed**:
  - Node.js **>= 20** (enforced at boot in `src/main.ts`)
  - PostgreSQL **>= 14** (15/16 recommended) and Redis **>= 6** (7 recommended)
  - `pg_dump` and `psql` available on `PATH` if `/admin/backups/*` is used
- [ ] **Pre-deploy database backup captured** (mandatory whenever a release includes Prisma migrations):
  ```bash
  # Option A: Trigger via Admin Backup API
  curl -fsSL -X POST "https://<API_HOST>/admin/backups/run" \
    -H "Authorization: Bearer <ADMIN_ACCESS_TOKEN>"

  # Option B: Direct pg_dump (run against direct Postgres, not PgBouncer transaction mode)
  pg_dump --clean --if-exists --no-owner --no-privileges --format=plain \
    --file="pre-deploy-$(date -u +%Y%m%dT%H%M%SZ).sql" \
    "$DIRECT_DATABASE_URL"
  ```

---

## 2. Database Migration Procedure

> **Important:** Prisma migrations require DDL statements and advisory locks. When using PgBouncer in `transaction` pool mode (`docker-compose.yml`), run `prisma migrate deploy` against a **direct PostgreSQL connection** (`DIRECT_DATABASE_URL` on port `5432`), not PgBouncer (`:6432`).

### Step 1: Inspect pending migrations

```bash
DATABASE_URL="$DIRECT_DATABASE_URL" npx prisma migrate status
```

Confirm only expected migrations from the target release are listed as pending and there is no schema drift.

### Step 2: Apply migrations (expand-and-contract)

```bash
DATABASE_URL="$DIRECT_DATABASE_URL" npm run migrate:deploy
```

### Step 3: Verify migration state

```bash
DATABASE_URL="$DIRECT_DATABASE_URL" npx prisma migrate status
```

Expected output: `Database schema is up to date!`

> **Note on Docker entrypoint:** `docker-entrypoint.sh` executes `npx prisma migrate deploy` before `exec node dist/main`. For multi-replica Kubernetes or rolling deployments, run migrations once in a dedicated pre-deploy Job/hook (using `$DIRECT_DATABASE_URL`) rather than letting multiple replicas race on startup.

---

## 3. Production Deployment Steps

### Option A: Container / Docker Compose Deployment

1. **Pull or build the tagged release image**:
   ```bash
   docker compose build app
   ```
2. **Apply migrations** (if not handled by a separate release job; see Section 2).
3. **Roll out the updated application container**:
   ```bash
   docker compose up -d --no-deps app
   ```
4. **Watch startup logs** to confirm `validateEnvironment()`, Prisma connection, Redis cache, and `PropChain API running` complete cleanly:
   ```bash
   docker compose logs -f --tail=100 app
   ```

### Option B: Kubernetes Rolling Deployment

1. **Run migration Job** against `$DIRECT_DATABASE_URL` (`npx prisma migrate deploy`).
2. **Update the deployment image** to the immutable release tag/digest:
   ```bash
   kubectl -n propchain set image deployment/propchain-api \
     api="ghcr.io/mettachain/propchain-backend:<RELEASE_TAG>"
   ```
3. **Monitor rollout status** (Kubernetes gates traffic on `/startupz`, `/readyz`, and `/healthz` probes defined in `src/health/README.md`):
   ```bash
   kubectl -n propchain rollout status deployment/propchain-api --timeout=300s
   ```

### Option C: Bare-Metal / VM Deployment

```bash
npm ci --omit=dev
npm run db:generate
npm run build
DATABASE_URL="$DIRECT_DATABASE_URL" npm run migrate:deploy
NODE_ENV=production npm run start:prod
```

---

## 4. Post-Deployment Smoke-Test Checklist

Run these checks immediately after the new release starts serving traffic. Replace `BASE_URL` with your production endpoint (e.g., `https://api.propchain.example.com`).

### 1. Liveness, Startup, and Readiness Probes

```bash
# Liveness (expect HTTP 200: {"status":"ok",...})
curl -fsSL "$BASE_URL/healthz"

# Startup & schema verification (expect HTTP 200: schemaReady=true, migrationsApplied=true)
curl -fsSL "$BASE_URL/startupz"

# Readiness (expect HTTP 200; inspect database, redis, storage, blockchainRpc checks)
curl -fsSL "$BASE_URL/readyz"
```

Verify in the `/readyz` JSON payload:
- `status` is `"ok"`
- `checks.database.status` is `"ok"`
- `checks.redis.status` is `"ok"`
- `checks.storage.status` is `"ok"` (if `SIGNED_URL_PROVIDER` is configured)
- `checks.blockchainRpc.status` is `"ok"` (if `BLOCKCHAIN_RPC_URL` is configured; `"degraded"` is non-fatal to `/readyz` but should be investigated)

### 2. Core API, Versioning, and Validation Checks

```bash
# OpenAPI spec reachable
curl -fsSL "$BASE_URL/api/openapi.json" | head -c 200

# Public read endpoint + rate-limit & version headers
curl -i "$BASE_URL/properties/search?limit=1"
# Expect HTTP 200 and headers: X-RateLimit-Limit, X-RateLimit-Remaining, X-RateLimit-Reset

# Strict validation check (unknown field must return HTTP 400, not 500)
curl -s -o /dev/null -w "%{http_code}\n" -X POST "$BASE_URL/auth/login" \
  -H "Content-Type: application/json" \
  -d '{"email":"smoke@example.com","password":"x","unexpectedField":true}'
# Expect: 400
```

### 3. Authenticated & Subsystem Checks (with smoke-test credentials)

```bash
# Admin rate-limit summary (verifies JWT auth + RBAC + Redis)
curl -fsSL "$BASE_URL/admin/rate-limits/summary" \
  -H "Authorization: Bearer <ADMIN_ACCESS_TOKEN>"

# Blockchain status (when BLOCKCHAIN_ENABLED=true)
curl -fsSL "$BASE_URL/api/blockchain/status" \
  -H "Authorization: Bearer <ADMIN_ACCESS_TOKEN>"
curl -fsSL "$BASE_URL/api/blockchain/rpc/health" \
  -H "Authorization: Bearer <ADMIN_ACCESS_TOKEN>"
```

### 4. Metrics & Logs Verification

```bash
# Prometheus metrics (use METRICS_PORT and bearer token if configured)
curl -fsSL "http://<INTERNAL_HOST>:${METRICS_PORT:-3000}/metrics" \
  -H "Authorization: Bearer <METRICS_BEARER_TOKEN>" | head -n 20
```

- Confirm structured JSON logs (`AppLogger`) show no spike in `5xx` responses, unhandled rejections, or `db_unreachable` / `redis_unreachable` errors.
- Observe error rate, p95 latency, and DB/Redis connection counts for **15 minutes** before closing the deployment.

---

## 5. Rollback Procedure

### Scenario A: Application-Only Rollback (Additive / Backward-Compatible Migrations)

When the failure is in application code and any applied migrations are backward-compatible (new nullable columns, new tables, new indexes):

1. **Revert the deployment to the previous known-good image/commit**:
   ```bash
   # Kubernetes
   kubectl -n propchain rollout undo deployment/propchain-api
   kubectl -n propchain rollout status deployment/propchain-api --timeout=300s

   # Docker Compose (after checking out previous release tag)
   git checkout "<PREVIOUS_RELEASE_TAG>"
   docker compose up -d --build --no-deps app
   ```
2. **Re-run the Smoke-Test Checklist** (Section 4) to confirm `/healthz`, `/readyz`, and core routes recover.

### Scenario B: Failed Migration Recovery (`prisma migrate deploy` errored mid-run)

If a migration fails partway through, Prisma records it as failed in `_prisma_migrations` and blocks subsequent deploys:

1. **Inspect failed migration state**:
   ```bash
   DATABASE_URL="$DIRECT_DATABASE_URL" npx prisma migrate status
   ```
2. **Revert any partially applied DDL manually** (or restore from the pre-deploy backup if state is uncertain).
3. **Mark the failed migration as rolled back** so Prisma clears the lock:
   ```bash
   DATABASE_URL="$DIRECT_DATABASE_URL" npx prisma migrate resolve --rolled-back "<MIGRATION_NAME>"
   ```
4. **Roll back the application** to the previous release tag (Scenario A).

### Scenario C: Full Database Rollback (Destructive / Incompatible Schema Change)

> **Warning:** Restoring a backup replaces the database with the pre-deploy snapshot. Any writes committed after the backup was taken will be lost. Coordinate a brief maintenance window first.

1. **Stop or scale down API replicas** to stop incoming writes:
   ```bash
   kubectl -n propchain scale deployment/propchain-api --replicas=0
   # or: docker compose stop app
   ```
2. **Restore the pre-deploy backup**:
   ```bash
   # Option A: Direct psql restore in a single transaction (preferred when app is scaled down)
   psql --single-transaction --set ON_ERROR_STOP=1 \
     --file="pre-deploy-<TIMESTAMP>.sql" \
     "$DIRECT_DATABASE_URL"

   # Option B: Via Admin Backup API (only if API is still running in maintenance mode)
   curl -fsSL -X POST "$BASE_URL/admin/backups/<BACKUP_ID>/restore" \
     -H "Authorization: Bearer <ADMIN_ACCESS_TOKEN>"
   ```
3. **Deploy the previous application release** and scale replicas back up.
4. **Verify migration status and smoke tests**:
   ```bash
   DATABASE_URL="$DIRECT_DATABASE_URL" npx prisma migrate status
   curl -fsSL "$BASE_URL/startupz"
   curl -fsSL "$BASE_URL/readyz"
   ```

---

## 6. Post-Rollback Actions

- Preserve container logs, `/readyz` output, and failing migration output for root-cause analysis.
- Do **not** re-attempt deployment until the failure is reproduced and covered by a test or migration validation check.
- If the incident caused user-facing downtime, follow the communication and post-mortem steps in [INCIDENT_RUNBOOK.md](INCIDENT_RUNBOOK.md).
