# Health Probes

This module exposes Kubernetes-friendly health endpoints used by Docker/K8s probes.

Source: `src/health/health.controller.ts` (controller-only; no service class).

## Endpoints

| Endpoint | Purpose | Success | Failure |
| --- | --- | --- | --- |
| `GET /healthz` | Liveness probe | `200` with `{ status: "ok", timestamp }` while the process is running | n/a (process crash/restart is handled by Kubernetes) |
| `GET /readyz` | Readiness probe | `200` when critical dependencies are healthy | `503` with `Retry-After: 30` when degraded |
| `GET /startupz` | Startup probe | `200` when DB is reachable and required schema tables exist | non-200/error payload when DB/schema is not ready |

### Readiness semantics (`/readyz`)

`/readyz` returns:

```json
{
  "status": "ok|degraded",
  "timestamp": "...",
  "checks": {
    "database": { "status": "ok|error", "latencyMs": 1 },
    "redis": { "status": "ok|error", "latencyMs": 1 },
    "blockchainRpc": { "status": "ok|degraded", "error": "rpc_degraded" },
    "storage": { "status": "ok|error", "error": "storage_unreachable" }
  }
}
```

Checks:
- **Database (critical):** runs `SELECT 1` via Prisma. Failure returns `error: "db_unreachable"`.
- **Redis (critical):** uses `CacheService.getHealthStatus()`. Failure returns `error: "redis_unreachable"`.
- **Blockchain RPC (optional):** only when `BLOCKCHAIN_RPC_URL` is set. Non-OK/timeout is reported as `degraded` (`rpc_degraded`) and does **not** fail readiness by itself.
- **Storage (critical when enabled):** only when `SIGNED_URL_PROVIDER` is set. Misconfigured provider marks readiness degraded with `storage_unreachable`.

Errors are intentionally redacted to stable codes (no connection strings/driver internals).

### Startup semantics (`/startupz`)

`/startupz` verifies:
1. DB connectivity (`SELECT 1`).
2. Required runtime tables exist (`users`, `properties`, `transactions`, `documents`, `sessions`, `api_keys`, `export_jobs`) by probing `information_schema.tables`.

It returns `schemaReady` / `migrationsApplied` booleans and stable error codes (`db_unreachable`, `schema_unready`).

## Kubernetes probe example

```yaml
livenessProbe:
  httpGet: { path: /healthz, port: 3000 }
  initialDelaySeconds: 10
  periodSeconds: 10
readinessProbe:
  httpGet: { path: /readyz, port: 3000 }
  initialDelaySeconds: 10
  periodSeconds: 10
startupProbe:
  httpGet: { path: /startupz, port: 3000 }
  failureThreshold: 30
  periodSeconds: 5
```

## Local verification

```bash
curl -i http://localhost:3000/healthz
curl -i http://localhost:3000/readyz
curl -i http://localhost:3000/startupz
```

If `/readyz` returns `503`, inspect the `checks` object and fix the failing dependency (DB/Redis/storage config) before routing traffic.
