# Incident Response Runbook

Operational playbooks for triaging and recovering from **Database**, **Redis**, **Blockchain RPC**, and **External Provider** outages in **PropChain-BackEnd**.

> Related guides: [Deployment Runbook](DEPLOYMENT_RUNBOOK.md) · [Rate-Limit Incident Runbook](INCIDENT_RUNBOOK_RATE_LIMIT.md) · [Health Probes](../src/health/README.md) · [Blockchain Module](../src/blockchain/README.md) · [Backup Module](../src/backup/README.md)

---

## 1. Severity & First-Response Triage

### Severity Levels

| Severity | Definition | Examples | Target Response |
| :------- | :--------- | :------- | :-------------- |
| **P1 (Critical)** | Complete API outage or data-loss risk | PostgreSQL unreachable, `/readyz` returning `503` across all replicas, broken auth/login | Immediate page (≤ 5 min) |
| **P2 (High)** | Major subsystem degraded; core reads/writes partially impacted | Redis down (cache/BullMQ/WS degraded), Storage signed URLs failing, Email/CAPTCHA provider down | ≤ 15 min |
| **P3 (Medium)** | Non-critical dependency degraded with graceful fallback | Blockchain RPC degraded (`rpc_degraded`), Geocoding timeouts, single-provider webhook delays | Next business hour / ≤ 1 hr |

### First-Response Commands (Run Within First 2 Minutes)

```bash
# 1. Check Kubernetes health probes
curl -i "$BASE_URL/healthz"
curl -i "$BASE_URL/readyz"
curl -i "$BASE_URL/startupz"

# 2. Check Prometheus metrics (if METRICS_PORT is configured)
curl -fsSL "http://<INTERNAL_HOST>:${METRICS_PORT:-3000}/metrics" \
  -H "Authorization: Bearer <METRICS_BEARER_TOKEN>" | grep -E "http_request|process_resident_memory"

# 3. Tail structured JSON application logs (AppLogger)
kubectl -n propchain logs -l app=propchain-api --tail=200 --since=10m
# or Docker Compose:
docker compose logs --tail=200 app
```

`/readyz` returns stable, redacted error codes so you can identify the failing dependency immediately:

| `checks.<name>` | Error Code | Fails `/readyz` (`503`)? | Playbook |
| :-------------- | :--------- | :----------------------- | :------- |
| `database` | `db_unreachable` | **Yes** | [Playbook A: Database & PgBouncer](#2-playbook-a-database--pgbouncer-outage) |
| `redis` | `redis_unreachable` | **Yes** | [Playbook B: Redis Outage](#3-playbook-b-redis-outage) |
| `blockchainRpc` | `rpc_degraded` | **No** (degraded only) | [Playbook C: Blockchain RPC Outage](#4-playbook-c-blockchain-rpc-outage) |
| `storage` | `storage_unreachable` | **Yes** (when `SIGNED_URL_PROVIDER` set) | [Playbook D: External Provider Outages](#5-playbook-d-external-provider-outages) |

---

## 2. Playbook A: Database & PgBouncer Outage

### Symptoms

- `GET /readyz` returns `503` with `checks.database.error: "db_unreachable"`.
- `GET /startupz` returns `db_unreachable` or `schema_unready`.
- Logs show Prisma connection errors (`P1001`, `P1002`, `P2024` pool timeout) or PgBouncer pool exhaustion.
- Login lockout tracking (`login_attempts`) and all DB-backed API routes fail with `500`/`503`.

### Diagnosis

```bash
# 1. Test PgBouncer (port 6432) and direct PostgreSQL (port 5432) separately
pg_isready -h "$PGBOUNCER_HOST" -p 6432 -U propchain
pg_isready -h "$POSTGRES_HOST" -p 5432 -U propchain

# 2. Inspect PgBouncer pool saturation (if PgBouncer is reachable)
psql "postgresql://propchain:${POSTGRES_PASSWORD}@${PGBOUNCER_HOST}:6432/pgbouncer" \
  -c "SHOW POOLS;" -c "SHOW STATS;"

# 3. Inspect active/blocked queries and connection limits on PostgreSQL directly
psql "$DIRECT_DATABASE_URL" -c "
  SELECT state, count(*)
  FROM pg_stat_activity
  WHERE datname = current_database()
  GROUP BY state;
"

psql "$DIRECT_DATABASE_URL" -c "
  SELECT pid, now() - query_start AS duration, wait_event_type, state, left(query, 120)
  FROM pg_stat_activity
  WHERE state <> 'idle'
  ORDER BY duration DESC
  LIMIT 15;
"

# 4. Verify Prisma migration state if /startupz reports schema_unready
DATABASE_URL="$DIRECT_DATABASE_URL" npx prisma migrate status
```

### Mitigation & Recovery

1. **PgBouncer down or wedged while PostgreSQL is healthy**:
   - Restart PgBouncer (`docker compose restart pgbouncer` or `kubectl -n propchain rollout restart deployment/pgbouncer`).
   - If PgBouncer cannot be recovered quickly, temporarily point `DATABASE_URL` directly to PostgreSQL (`:5432`, without `?pgbouncer=true`) and set `PGBOUNCER_ENABLED=false`, keeping `PGBOUNCER_POOL_SIZE` conservative (e.g. `10`) to avoid exhausting `max_connections`.
2. **Connection pool exhaustion / runaway query**:
   - Terminate long-running blocking queries safely on PostgreSQL:
     ```sql
     SELECT pg_cancel_backend(<pid>);
     -- Only if cancel does not stop it:
     SELECT pg_terminate_backend(<pid>);
     ```
   - Review `PGBOUNCER_POOL_SIZE`, `PGBOUNCER_MAX_DB_CONNECTIONS`, and `PGBOUNCER_POOL_TIMEOUT` before scaling replicas.
3. **PostgreSQL primary failure / corruption**:
   - Trigger managed DB failover (RDS/Cloud SQL) or promote standby replica.
   - If point-in-time recovery or backup restore is required, follow **Scenario C** in [DEPLOYMENT_RUNBOOK.md](DEPLOYMENT_RUNBOOK.md#scenario-c-full-database-rollback-destructive--incompatible-schema-change) using `psql --single-transaction`.

### Verification

```bash
curl -fsSL "$BASE_URL/startupz"
curl -fsSL "$BASE_URL/readyz"
```

Confirm `checks.database.status == "ok"` and latency returns to normal baseline.

---

## 3. Playbook B: Redis Outage

### Symptoms

- `GET /readyz` returns `503` with `checks.redis.error: "redis_unreachable"` (`CacheService.getHealthStatus()` fails).
- **Rate limiting degrades to fail-open**: `RateLimitGuard` catches Redis errors, logs `Rate limit check error:`, and allows traffic through (preventing a total outage, but removing rate-limit protection until Redis recovers).
- **Background jobs stall**: BullMQ queues (e.g., `mail` email delivery queue) stop processing or accumulate stalled jobs.
- **Realtime fan-out degrades**: `@socket.io/redis-adapter` cannot broadcast WebSocket events (`/notifications`, `/analytics`) across multiple replicas.
- **Cache misses spike**: DB load increases as cached reads fall through to PostgreSQL.

> If Redis is **up** but rate limits are misfiring or keys are accumulating, follow [INCIDENT_RUNBOOK_RATE_LIMIT.md](INCIDENT_RUNBOOK_RATE_LIMIT.md).

### Diagnosis

```bash
# 1. Check Redis connectivity and auth
redis-cli -h "$REDIS_HOST" -p "${REDIS_PORT:-6379}" ${REDIS_PASSWORD:+-a "$REDIS_PASSWORD"} ping

# 2. Check memory, eviction, persistence (AOF), and client count
redis-cli -h "$REDIS_HOST" -p "${REDIS_PORT:-6379}" ${REDIS_PASSWORD:+-a "$REDIS_PASSWORD"} INFO memory
redis-cli -h "$REDIS_HOST" -p "${REDIS_PORT:-6379}" ${REDIS_PASSWORD:+-a "$REDIS_PASSWORD"} INFO clients
redis-cli -h "$REDIS_HOST" -p "${REDIS_PORT:-6379}" ${REDIS_PASSWORD:+-a "$REDIS_PASSWORD"} INFO persistence

# 3. Check container/pod logs for OOMKills or AOF corruption
docker compose logs --tail=100 redis
# or: kubectl -n propchain describe pod -l app=redis
```

### Mitigation & Recovery

1. **Redis process down / OOMKilled**:
   - Restart Redis or fail over to standby replica.
   - Increase memory limit and confirm eviction policy (`maxmemory-policy allkeys-lru` for cache instances; note BullMQ recommends `noeviction` on dedicated queue instances so jobs are not evicted).
2. **Redis full (`OOM command not allowed when used memory > 'maxmemory'`)**:
   - Clear non-critical cache keys first (do **not** run `FLUSHALL` if BullMQ shares the same Redis DB):
     ```bash
     # Inspect key prefixes safely with SCAN (never KEYS in large production DBs)
     redis-cli --scan --pattern "rate-limit:*" | head -n 20
     ```
   - Temporarily set `CACHE_WARMING_ENABLED=false` if startup/periodic cache warming is amplifying memory pressure during recovery.
3. **Post-recovery reconciliation**:
   - Restart API pods if `ioredis` / Socket.IO adapter clients remain stuck in disconnected state.
   - Inspect BullMQ failed/delayed jobs via the Admin Queue endpoints (`/admin/*`) and retry any failed email/notification jobs.

### Verification

```bash
redis-cli -h "$REDIS_HOST" -p "${REDIS_PORT:-6379}" ping   # Expect: PONG
curl -fsSL "$BASE_URL/readyz"                             # Expect: checks.redis.status == "ok"
```

---

## 4. Playbook C: Blockchain RPC Outage

### Symptoms

- `GET /readyz` returns `200` (or `503` if another critical check failed) with `checks.blockchainRpc: { "status": "degraded", "error": "rpc_degraded" }`.
- `POST /api/blockchain/record-transaction` or `POST /api/blockchain/verify-transaction` fails or times out.
- `GET /api/blockchain/rpc/gas-price` returns graceful fallback (`N/A`).
- Periodic 30-second RPC health checks log consecutive failures.

### Diagnosis

```bash
# 1. Check blockchain module status and RPC provider health
curl -fsSL "$BASE_URL/api/blockchain/status" \
  -H "Authorization: Bearer <ADMIN_ACCESS_TOKEN>"

curl -fsSL "$BASE_URL/api/blockchain/rpc/health" \
  -H "Authorization: Bearer <ADMIN_ACCESS_TOKEN>"

# 2. Trigger an immediate RPC health check
curl -fsSL -X POST "$BASE_URL/api/blockchain/rpc/health/check" \
  -H "Authorization: Bearer <ADMIN_ACCESS_TOKEN>"

# 3. Test primary and fallback RPC endpoints directly
curl -fsSL -X POST "$BLOCKCHAIN_RPC_URL" \
  -H "Content-Type: application/json" \
  -d '{"jsonrpc":"2.0","method":"eth_blockNumber","params":[],"id":1}'
```

### Mitigation & Recovery

1. **Primary RPC provider rate-limited or down**:
   - `BlockchainService` automatically fails over to healthy URLs configured in `BLOCKCHAIN_RPC_URLS` (comma-separated fallbacks).
   - If all configured RPC URLs are unhealthy, update `BLOCKCHAIN_RPC_URL` / `BLOCKCHAIN_RPC_URLS` to a healthy provider (e.g., Alchemy, Infura, QuickNode) and roll out the config change.
2. **Severe chain/RPC instability causing request backlogs**:
   - Disable on-chain operations cleanly by setting `BLOCKCHAIN_ENABLED=false` and restarting replicas. Core real-estate, auth, property, and off-chain transaction APIs continue operating normally.
3. **Reconciliation after RPC recovery**:
   - Do **not** mark uncertain transactions as confirmed during an outage.
   - Once `GET /api/blockchain/rpc/health` reports healthy, verify each pending/uncertain hash:
     ```bash
     curl -fsSL -X POST "$BASE_URL/api/blockchain/verify-transaction" \
       -H "Authorization: Bearer <ADMIN_ACCESS_TOKEN>" \
       -H "Content-Type: application/json" \
       -d '{"transactionHash":"0x<TX_HASH>"}'
     ```
   - Re-submit `POST /api/blockchain/record-transaction` only for `COMPLETED` transactions confirmed absent on-chain.

### Verification

- `GET /api/blockchain/rpc/health` shows at least one healthy provider with normal latency.
- `GET /readyz` shows `checks.blockchainRpc.status == "ok"`.

---

## 5. Playbook D: External Provider Outages

### D1. Storage / Signed URL Provider (`SIGNED_URL_PROVIDER`)

- **Impact**: `GET /readyz` returns **`503`** with `checks.storage.error: "storage_unreachable"` when `SIGNED_URL_PROVIDER` is enabled. Document uploads and signed download URLs (`/documents`) fail.
- **Diagnosis**:
  - Inspect `checks.storage` in `GET /readyz` and check logs for credential/bucket/network errors.
  - Verify cloud storage status page (S3/GCS/R2) and confirm IAM/access keys have not expired.
- **Mitigation**:
  - Rotate expired storage credentials or switch endpoint region/bucket config and reload replicas.
  - Verify `GET /readyz` returns `checks.storage.status == "ok"` and test a document metadata/download request.

### D2. reCAPTCHA Provider (`RECAPTCHA_SECRET` / Google reCAPTCHA v3)

- **Impact**: Auth endpoints protected by CAPTCHA (`POST /auth/login`, `POST /auth/register`) fail verification or return elevated rejections.
- **Diagnosis**:
  - Check outbound connectivity to Google's siteverify endpoint and inspect `CAPTCHA_THRESHOLD` (default `0.5`).
  - Confirm `RECAPTCHA_SECRET` was not rotated or revoked.
- **Mitigation**:
  - If Google reCAPTCHA is experiencing elevated false-low scores, temporarily lower `CAPTCHA_THRESHOLD` (e.g. `0.3`) while monitoring `login_attempts` and fraud alerts.
  - **Only as a last-resort emergency P1 mitigation** during a confirmed Google reCAPTCHA global outage: temporarily set `CAPTCHA_BYPASS=true` while tightening WAF/rate-limit rules, and revert immediately once Google recovers.

### D3. Email / SMTP & Webhook Provider (`mail` BullMQ Queue)

- **Impact**: Verification emails, password-reset links, and campaign/digest emails fail or back up in the BullMQ `mail` queue; inbound delivery webhooks (`/webhooks/email`) may stop arriving.
- **Diagnosis**:
  - Check BullMQ queue depth and failed jobs via Admin Queue endpoints (`/admin/*`).
  - Verify SMTP/API credentials, provider status page, and domain sender reputation/rate quotas.
- **Mitigation**:
  - Switch SMTP/provider credentials to backup relay if available.
  - Once the provider recovers, replay failed jobs from the `mail` queue via `/admin/*` (avoid replaying expired password-reset tokens—prompt affected users to re-request).

### D4. Geocoding Provider (`GEOCODING_PROVIDER`: `nominatim` / `google`)

- **Impact**: Property address geocoding slows down or fails (bounded by `GEOCODING_TIMEOUT_MS`, default `5000` ms).
- **Diagnosis**:
  - Check logs for `GEOCODING_TIMEOUT_MS` timeouts or HTTP `429`/`403` from `NOMINATIM_BASE_URL` (ensure `GEOCODING_USER_AGENT` is set per Nominatim policy).
- **Mitigation**:
  - Fail over between providers by setting `GEOCODING_PROVIDER=google` (with `GOOGLE_GEOCODING_API_KEY`) or `GEOCODING_PROVIDER=nominatim`, and keep `GEOCODING_TIMEOUT_MS` tight (`3000`–`5000` ms) so property creation does not stall.

### D5. Google OAuth2 (`GOOGLE_CLIENT_ID` / `GOOGLE_CLIENT_SECRET`) & SMS Providers

- **Impact**: Social login (`/api/auth/google/callback`) or SMS notifications fail; email/password login and in-app/WebSocket notifications remain unaffected.
- **Diagnosis & Mitigation**:
  - Check provider status pages and verify callback URL (`GOOGLE_CALLBACK_URL`) and credentials.
  - Communicate workaround to users (sign in with email/password; check in-app notifications) until the third-party provider recovers.

---

## 6. Post-Incident Checklist

- [ ] Confirm `/healthz`, `/readyz`, `/startupz`, and `/metrics` are green for **at least 30 minutes**.
- [ ] Reconcile any queued jobs (BullMQ `mail` queue), pending blockchain records, or temporary config overrides (e.g. `CAPTCHA_BYPASS`, `BLOCKCHAIN_ENABLED`, `CACHE_WARMING_ENABLED`).
- [ ] Export relevant logs, `/readyz` snapshots, and Prometheus graphs into the incident ticket.
- [ ] Write a blameless post-mortem within 48 hours for all P1/P2 incidents with concrete action items (alerts, timeouts, fallbacks, or runbook updates).
