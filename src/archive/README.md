# Data Archival Module

Scheduled and on-demand archival of aging historical database records to compressed newline-delimited JSON (`.ndjson.gz`) files, with admin endpoints for inspection and restoration (Issue #919).

> For daily pruning of audit-style history tables (`transactionHistory` / `loginHistory` at 365 days), see [src/audit/README.md](../audit/README.md). For daily deletion of expired/temporary records, see [`CleanupService`](../database/cleanup.service.ts).

## Files

| File | Purpose |
| :--- | :--- |
| [`archive.module.ts`](archive.module.ts) | Registers and exports `ArchiveService` (imported by `AppModule` and `AdminModule`) |
| [`archive.service.ts`](archive.service.ts) | Weekly archival cron, batched export/delete pipeline, file listing, and restore logic |
| [`archive.service.spec.ts`](archive.service.spec.ts) | Unit tests for archival, retention cutoffs, listing, and restore |

## Retention Rules

Each archived entity has a configurable retention window in days. Records older than `now - retentionDays` are exported and deleted from PostgreSQL:

| Entity | Timestamp Field | Env Variable | Default (days) | Archive File Prefix |
| :--- | :--- | :--- | :--- | :--- |
| `LoginHistory` | `timestamp` | `ARCHIVE_LOGIN_HISTORY_RETENTION_DAYS` | `90` | `login_history` |
| `ActivityLog` | `createdAt` | `ARCHIVE_ACTIVITY_LOG_RETENTION_DAYS` | `180` | `activity_logs` |
| `PropertyView` | `viewedAt` | `ARCHIVE_PROPERTY_VIEW_RETENTION_DAYS` | `365` | `property_views` |

### Storage Configuration

| Variable | Default | Purpose |
| :--- | :--- | :--- |
| `ARCHIVE_STORAGE_PATH` | `./archives` | Directory where `.ndjson.gz` archive files are written and read |

`ArchiveService` ensures `ARCHIVE_STORAGE_PATH` exists on startup and before writing or listing files.

## Archival Job Operation

### Schedule

| Schedule | Handler | Behavior |
| :--- | :--- | :--- |
| `@Cron(CronExpression.EVERY_WEEK)` (Sundays at `00:00` server time) | `ArchiveService.runScheduledArchival()` | Calls `runArchival()` and stores the result in `lastArchiveSummary` |

### Pipeline (`archiveAndDelete`)

For each entity (`LoginHistory`, `ActivityLog`, `PropertyView`) in sequence:

1. **Cutoff calculation**: `cutoff = now - retentionDays * 86_400_000`.
2. **Cursor pagination**: Fetches rows matching `< cutoff` ordered by `id ASC` in batches of `1000` (`BATCH_SIZE`).
3. **Streamed compression**: Writes each row as `{ "__entity": "<EntityName>", ...record }\n` into a gzip stream (`<prefix>_<YYYY-MM-DDTHH-MM-SS>.ndjson.gz`).
4. **Delete**: Deletes the exported batch IDs via `deleteMany({ where: { id: { in: ids } } })`.
5. **Empty-run cleanup**: If `0` rows matched, the empty `.ndjson.gz` file is removed immediately.
6. **Error isolation**: Each entity job catches its own errors and returns `{ entity, archivedCount: 0, archiveFile: null, durationMs, error }` so one failing table does not abort the others.

### Restoration (`restoreFromArchive`)

- Accepts either a filename relative to `ARCHIVE_STORAGE_PATH` or an absolute path.
- Supports both `.ndjson.gz` (gunzipped in memory) and plain `.ndjson` files.
- Re-inserts each record using `prisma.<model>.upsert({ where: { id }, create: record, update: {} })` so existing rows are preserved without overwriting.

## Admin HTTP Endpoints

Exposed via [`AdminController`](../admin/admin.controller.ts) (requires `ADMIN` role JWT + `AdminAuditInterceptor`):

| Method & Path | Description |
| :--- | :--- |
| `GET /admin/archive/files` | List `.ndjson.gz` and `.ndjson` files in `ARCHIVE_STORAGE_PATH` (`name`, `sizeBytes`, `createdAt`) |
| `GET /admin/archive/status` | Return `lastArchiveSummary` from the last scheduled run (`null` if none has run in the current process) |
| `POST /admin/archive/run` | Trigger `ArchiveService.runArchival()` immediately and return `ArchiveRunSummary` |
| `POST /admin/archive/restore` | Restore records from `{ "archiveFile": "<name-or-path>" }`; returns `{ restored, errors }` |

## Concrete Steps & Examples

### 1. Configure retention in `.env`

```env
ARCHIVE_STORAGE_PATH=./archives
ARCHIVE_LOGIN_HISTORY_RETENTION_DAYS=90
ARCHIVE_ACTIVITY_LOG_RETENTION_DAYS=180
ARCHIVE_PROPERTY_VIEW_RETENTION_DAYS=365
```

### 2. Trigger a manual archival run and inspect files

```bash
# Trigger archival on demand (requires ADMIN bearer token)
curl -s -X POST http://localhost:3000/admin/archive/run \
  -H "Authorization: Bearer <ADMIN_ACCESS_TOKEN>"

# List generated archive files
curl -s http://localhost:3000/admin/archive/files \
  -H "Authorization: Bearer <ADMIN_ACCESS_TOKEN>"

# Check status of the last scheduled archival run
curl -s http://localhost:3000/admin/archive/status \
  -H "Authorization: Bearer <ADMIN_ACCESS_TOKEN>"
```

### 3. Inspect an archive file locally

```bash
gzip -dc archives/login_history_2026-12-19T03-00-00.ndjson.gz | head -n 5
```

### 4. Restore records from an archive file

```bash
curl -s -X POST http://localhost:3000/admin/archive/restore \
  -H "Authorization: Bearer <ADMIN_ACCESS_TOKEN>" \
  -H "Content-Type: application/json" \
  -d '{"archiveFile": "login_history_2026-12-19T03-00-00.ndjson.gz"}'
```

## Operational Notes & Gotchas

- **Local disk persistence**: `ARCHIVE_STORAGE_PATH` writes to the local filesystem. In containerized deployments, mount a persistent volume at `ARCHIVE_STORAGE_PATH` (e.g., `/app/archives`) so archives survive redeploys.
- **`PropertyView` restore**: `archivePropertyViews` archives `PropertyView` rows, but `restoreFromArchive` currently only handles `LoginHistory` and `ActivityLog` (attempting to restore a `property_views_*.ndjson.gz` file reports `Unknown entity type: PropertyView` in `errors`).
- **Manual run vs `/admin/archive/status`**: `POST /admin/archive/run` returns the `ArchiveRunSummary` directly in the response, while `lastArchiveSummary` (returned by `GET /admin/archive/status`) is only updated by the scheduled cron (`runScheduledArchival`).
- **Non-transactional export/delete**: Each batch writes to the gzip stream before calling `deleteMany`. If the process crashes mid-run, already-deleted batches remain in the partial archive file and remaining rows are picked up on the next run.
