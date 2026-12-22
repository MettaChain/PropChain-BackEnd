# PropChain - Blockchain-Powered Real Estate Platform

A modern, scalable backend API for real estate transactions built with NestJS and PostgreSQL

## 🚀 Features

- **User Management** - Registration, authentication, and profile management
- **Property Listings** - Create, manage, and search property listings
- **Transaction Tracking** - Record and track real estate transactions
- **Tax Strategy Suggestions** - Store informational, non-binding tax structuring suggestions for transactions
- **Document Management** - Store and manage property-related documents
- **Role-Based Access Control** - USER, AGENT, ADMIN roles with route protection
- **Rate Limiting & Auth Throttling** - Tiered user/API-key quotas, per-client auth route limits, and login brute-force lockout (see [Rate Limiting & Auth Throttling](#-rate-limiting--auth-throttling))
- **Clean Architecture** - Modular, testable, and maintainable code structure
- **Fraud Detection** - Login and listing risk rules with alerts and auto-block
- **Search** - Filters, facets, autocomplete and privacy-aware analytics
- **Real-time Notifications** - WebSocket, in-app and SMS delivery
- **Blockchain Recording** - On-chain transaction recording
- **Operations** - Scheduled backups, audit retention, Redis caching, Prometheus metrics, K8s health probes
- **CI/CD Pipeline** - Lint, migration safety, tests, coverage and build jobs (see [Deployment & CI](#-deployment--ci))

## 🔐 Role-Based Access Control (RBAC)

The application implements comprehensive RBAC with three user roles:

### User Roles

- **USER**: Default role for registered users. Can create properties and manage their own data.
- **AGENT**: Can manage properties and assist with transactions.
- **ADMIN**: Full system access including user management, property administration, and system configuration.

### Route Protection

Routes are protected using decorators:

```typescript
@UseGuards(JwtAuthGuard, RolesGuard)
@Roles(UserRole.ADMIN)
@Get('admin/users')
getAllUsers() {
  // Only admins can access
}
```

### Default Role Assignment

New users are automatically assigned the `USER` role upon registration.

## 🔑 Password Reset

The application provides secure password reset functionality via email:

### Password Reset Flow

1. **Request Reset**: User submits email address
2. **Token Generation**: Secure reset token created (expires in 1 hour)
3. **Email Delivery**: Reset link sent to user's email
4. **Token Validation**: Token verified on password reset
5. **Password Update**: New password hashed and stored

### API Endpoints

```bash
# Request password reset
POST /auth/password-reset/request
{
  "email": "user@example.com"
}

# Reset password with token
POST /auth/password-reset/reset
{
  "token": "reset-token-here",
  "newPassword": "NewSecurePassword123!"
}
```

### Security Features

- **Token Expiration**: Reset tokens expire after 1 hour
- **Single Use**: Tokens can only be used once
- **Password History**: Prevents reuse of recent passwords
- **Rate Limiting**: Previous tokens invalidated on new request
- **Blocked User Protection**: No emails sent to blocked accounts

## 🚦 Rate Limiting & Auth Throttling

PropChain enforces multi-layered rate limiting and authentication throttling to protect endpoints against brute-force attacks, credential stuffing, and noisy-neighbor traffic while keeping client retry behavior predictable.

### Enforcement Layers

1. **Global Request Rate Limiter (`RateLimitGuard` + `RateLimitHeadersInterceptor`)**
   - Registered globally in `src/main.ts` and backed by Redis/cache (`CACHE_MANAGER`) using fixed-window counters (`src/auth/rate-limit.service.ts`).
   - **Fail-open resilience**: If the cache store is temporarily unreachable, the guard logs the error and allows traffic rather than causing an outage.
   - **Proxy-safe IP keying**: `X-Forwarded-For` is ignored unless `TRUST_PROXY` is enabled (`app.set('trust proxy', ...)`). Resolved client IP addresses are SHA-256 hashed before being written to cache keys.
2. **Per-Client Route Throttling (`AuthRouteRateLimitGuard`, `UsersRouteRateLimitGuard`, `PropertiesRouteRateLimitGuard`)**
   - Isolates sensitive unauthenticated auth routes per client IP hash (`rate-limit:scope:auth-route:<METHOD path>:<sha256(ip)>`) and expensive authenticated routes per user ID so one abusive caller cannot exhaust shared capacity for other users.
   - Investment routes additionally apply an in-memory per-IP guard (`InvestmentRateLimitGuard`: `30` requests / minute).
3. **Login Brute-Force Lockout (`LoginRateLimitService`)**
   - Tracks all `POST /auth/login` attempts (including non-existent emails, preventing account enumeration) in the PostgreSQL `login_attempts` table with IP and User-Agent metadata.
   - Locks the target email after `LOGIN_MAX_ATTEMPTS` failed attempts within `LOGIN_LOCKOUT_MINUTES` and auto-unlocks once the window expires.

### Rate Limit Quotas

#### Caller & Tier Buckets (`RateLimitGuard`)

| Caller Type | Bucket Scope | Limit | Window | Monthly Quota |
| :---------- | :----------- | :---- | :----- | :------------ |
| Unauthenticated client | Per IP (`rate-limit:ip:<hash>`) | `1,000` requests | `15 minutes` | — |
| Authenticated user (`free` tier, default) | Per User ID (`rate-limit:user:<id>`) | `100` requests | `1 hour` | `10,000` |
| Authenticated user (`premium` tier) | Per User ID (`rate-limit:user:<id>`) | `5,000` requests | `1 hour` | `500,000` |
| Authenticated user (`enterprise` tier) | Per User ID (`rate-limit:user:<id>`) | `50,000` requests | `1 hour` | Unlimited |
| API Key (`ApiKeyAuthGuard`) | Per Principal (`rate-limit:user:<id>`) | `10,000` requests | `1 hour` | `1,000,000` |
| Authenticated user + IP | Combined (`rate-limit:user-ip:<id>:<hash>`) | `200` requests | `15 minutes` | — |

#### Auth & Sensitive Endpoint Limits

| Endpoint | Per-Caller Limit (Route Guard) | Shared Endpoint Bucket (`ENDPOINT_RATE_LIMITS`) |
| :------- | :----------------------------- | :---------------------------------------------- |
| `POST /auth/register` | `5` / `1 hour` (per IP) | `5` / `1 hour` |
| `POST /auth/login` | `LOGIN_MAX_ATTEMPTS` (`5` failed / `30 min` per email) | `5` / `15 minutes` |
| `POST /auth/refresh` | `30` / `15 minutes` (per IP) | `20` / `1 hour` |
| `POST /auth/password-reset/request` | `5` / `1 hour` (per IP) | — (`POST /auth/request-password-reset`: `3` / `1 hour`) |
| `POST /auth/password-reset/reset` | `10` / `1 hour` (per IP) | — |
| `POST /auth/verify-email` | `10` / `15 minutes` (per IP) | — |
| `POST /auth/email/resend` | `3` / `1 hour` (per IP) | `3` / `1 hour` |
| `POST /auth/api-keys` | Tier + User/IP bucket | `10` / `1 hour` |
| `POST /users/email/resend` | — | `5` / `1 hour` |
| `POST /users/email/verify` | — | `10` / `15 minutes` |
| `GET /users` · `POST /users` | `POST /users`: `10` / `1 hour` (admin) | `100` / `1 minute` · `10` / `1 hour` |
| `GET /users/search` | `60` / `1 minute` (per admin) | — |
| `GET /users/me/statistics` · `GET /users/me/login-history` | `30` / `1 minute` (per user) | — |
| `GET /properties` · `POST /properties` | `POST /properties`: `30` / `1 hour` (per user) | `100` / `1 minute` · `20` / `1 hour` |
| `GET /properties/search` | — | `60` / `1 minute` |
| `GET /properties/:id/report` | `15` / `1 hour` (per user) | — |
| `POST /properties/bulk/{status,delete}` · `bulk/export` | `20` / `1 hour` · `10` / `1 hour` (per admin) | — |
| `GET /dashboard` | — | `100` / `1 minute` |

### Response Headers & Client Expectations

Every response handled by `RateLimitGuard` / `RateLimitHeadersInterceptor` includes standard rate-limit headers:

| Header | Format | Meaning |
| :----- | :----- | :------ |
| `X-RateLimit-Limit` | Integer | Maximum requests permitted in the active window |
| `X-RateLimit-Remaining` | Integer | Remaining requests before throttling triggers (`0` when exhausted) |
| `X-RateLimit-Reset` | Unix timestamp (**seconds**) | Epoch time when the active rate-limit window resets |
| `Retry-After` | Integer (**seconds**) | Seconds to wait before retrying (sent on `429 Too Many Requests`) |

**What clients should expect:**

- **HTTP `429 Too Many Requests` (rate limit / route throttle exceeded)**:
  ```json
  {
    "statusCode": 429,
    "message": "Too many requests. Please try again later.",
    "retryAfter": 842
  }
  ```
  Clients **must not** retry tight-looped requests on `429`. Always wait `Retry-After` seconds (or `max(0, X-RateLimit-Reset - nowEpochSeconds)`) plus small random jitter before retrying.
- **HTTP `401 Unauthorized` (login brute-force lockout)**:
  When `POST /auth/login` exceeds `LOGIN_MAX_ATTEMPTS`, the server returns `401 Unauthorized` with the remaining lockout duration (e.g., `"Account temporarily locked due to too many failed login attempts. Please try again in 30 minutes."`). Clients should prompt the user to wait, reset their password, or query `POST /auth/login-status`.

### Concrete Steps & Examples

#### 1. Inspect rate-limit headers on a request

```bash
curl -i http://localhost:3000/properties/search?city=Austin
# HTTP/1.1 200 OK
# X-RateLimit-Limit: 60
# X-RateLimit-Remaining: 59
# X-RateLimit-Reset: 1766009400
```

#### 2. Check login lockout status & unlock an account (Admin)

```bash
# Check whether an email is currently locked out
curl -s -X POST http://localhost:3000/auth/login-status \
  -H "Content-Type: application/json" \
  -d '{"email": "user@example.com"}'

# Manually clear a login lockout (requires ADMIN bearer token)
curl -s -X POST http://localhost:3000/auth/unlock-account \
  -H "Authorization: Bearer <ADMIN_ACCESS_TOKEN>" \
  -H "Content-Type: application/json" \
  -d '{"email": "user@example.com"}'
```

#### 3. Client retry helper honoring `Retry-After` and `X-RateLimit-Reset`

```typescript
export async function fetchWithRateLimitRetry(
  url: string,
  init?: RequestInit,
  maxRetries = 3,
): Promise<Response> {
  for (let attempt = 0; attempt <= maxRetries; attempt++) {
    const res = await fetch(url, init);
    if (res.status !== 429 || attempt === maxRetries) {
      return res;
    }

    const retryAfterHeader = Number(res.headers.get('Retry-After'));
    const resetEpochSec = Number(res.headers.get('X-RateLimit-Reset'));
    const nowSec = Math.floor(Date.now() / 1000);

    const waitSeconds = Number.isFinite(retryAfterHeader) && retryAfterHeader > 0
      ? retryAfterHeader
      : Number.isFinite(resetEpochSec) && resetEpochSec > nowSec
        ? resetEpochSec - nowSec
        : Math.pow(2, attempt);

    const jitterMs = Math.floor(Math.random() * 500);
    await new Promise((resolve) => setTimeout(resolve, waitSeconds * 1000 + jitterMs));
  }
  throw new Error('Unreachable');
}
```

#### 4. Admin rate-limit inspection & counter reset

```bash
# View configured global, tier, and endpoint limits
curl -s http://localhost:3000/admin/rate-limits/summary \
  -H "Authorization: Bearer <ADMIN_ACCESS_TOKEN>"

# Inspect or reset a specific user's counter (also supports ip/:ip/reset, endpoint/:endpoint/reset, api-key/:apiKey/reset)
curl -s http://localhost:3000/admin/rate-limits/user/<USER_ID> \
  -H "Authorization: Bearer <ADMIN_ACCESS_TOKEN>"
curl -i -X DELETE http://localhost:3000/admin/rate-limits/user/<USER_ID>/reset \
  -H "Authorization: Bearer <ADMIN_ACCESS_TOKEN>"
```

Further reading: [Login Rate Limiting Guide](docs/LOGIN_RATE_LIMITING.md) · [Rate-Limit Incident Runbook](docs/INCIDENT_RUNBOOK_RATE_LIMIT.md) · [Security Guide](docs/SECURITY.md).

## 📋 Prerequisites

- Node.js >= 18.0.0
- PostgreSQL >= 14
- npm >= 10.0.0
- Redis >= 6 (cache, WebSocket presence, BullMQ queues)

## 🛠️ Local Setup (Quickstart)

### 1) Install dependencies

```bash
npm install
```

### 2) Configure environment

Copy the documented template in [`.env.example`](.env.example) (all variables are grouped there with `[REQUIRED]`, `[CONDITIONAL]`, and `[OPTIONAL]` notes and defaults):

```bash
cp .env.example .env
```

Generate strong 256-bit JWT secrets (`>= 32` characters, enforced at boot):

```bash
openssl rand -hex 32   # run twice for JWT_SECRET and JWT_REFRESH_SECRET
```

Set at least these required/local-dev values in `.env`:

- `DATABASE_URL` (PostgreSQL connection string)
- `JWT_SECRET` and `JWT_REFRESH_SECRET` (`>= 32` chars each)
- `REDIS_HOST` / `REDIS_PORT` (and `REDIS_PASSWORD` if your Redis requires auth)
- `CAPTCHA_BYPASS=true` (or provide a valid `RECAPTCHA_SECRET`)
- `BLOCKCHAIN_ENABLED=false` (or configure `BLOCKCHAIN_RPC_URL`, `BLOCKCHAIN_CONTRACT_ADDRESS`, and `BLOCKCHAIN_PRIVATE_KEY`)

Common local defaults (match [`.env.example`](.env.example) / `docker-compose.yml`):

```env
DATABASE_URL=postgresql://propchain:propchain@localhost:5432/propchain
JWT_SECRET=<generated-hex-32>
JWT_REFRESH_SECRET=<generated-hex-32>
REDIS_HOST=localhost
REDIS_PORT=6379
PORT=3000
CAPTCHA_BYPASS=true
BLOCKCHAIN_ENABLED=false
```

### 3) Start PostgreSQL and Redis

Option A (local services): run PostgreSQL 14+ and Redis 6+ locally and ensure they match your `.env`.

Option B (Docker infra only):

```bash
docker compose up -d postgres redis pgbouncer
```

If you use PgBouncer locally, point `DATABASE_URL` to port `6432` (see `docker-compose.yml`).

## 🐳 Docker Workflow (#1175)

A production `Dockerfile` is included and `docker-compose.yml` wires up the
full stack (`app`, `postgres`, `pgbouncer`, `redis`).

### 1) Configure environment

Create a `.env` (or export vars) for compose overrides. Required/important values:

- `POSTGRES_PASSWORD` (used by postgres/pgbouncer/app)
- `JWT_SECRET` and `JWT_REFRESH_SECRET` (must each be >= 32 chars or the app refuses to boot)
- Optional: `APP_PORT`, `POSTGRES_PORT`, `REDIS_PORT`, `REDIS_PASSWORD`

### 2) Build and start

```bash
docker compose up --build -d
```

This starts Postgres/Redis/PgBouncer first (with healthchecks), then the `app`.

### 3) Migration flow (automatic)

On container startup, `docker-entrypoint.sh` runs:

```bash
npx prisma migrate deploy
node dist/main
```

So pending Prisma migrations are applied before the API starts. To inspect migration/startup logs:

```bash
docker compose logs -f app
```

### 4) Healthcheck flow

- `postgres`: `pg_isready`
- `pgbouncer`: `pg_isready -h localhost -p 6432`
- `redis`: `redis-cli ping`
- `app`: HTTP probe to `GET /healthz` (compose healthcheck)

Verify manually:

```bash
curl -fsSL http://localhost:3000/healthz
curl -fsSL http://localhost:3000/readyz
curl -fsSL http://localhost:3000/startupz
```

`/readyz` returns `200` only when critical dependencies are healthy (DB/Redis; storage when enabled). See `src/health/README.md`.

### 5) Stop / reset

```bash
docker compose down        # stop containers
docker compose down -v     # also remove pg/redis volumes (destructive)
```

## ⚙️ Configuration

All environment variables are grouped and documented with `[REQUIRED]`, `[CONDITIONAL]`, and `[OPTIONAL]` notes, defaults, and examples in [`.env.example`](.env.example).

Copy [`.env.example`](.env.example) to `.env` (or `.env.local`, which takes precedence) and adjust values for your environment:

```bash
cp .env.example .env
```

### Core & Boot-Validated Environment Variables

| Variable                          | Requirement | Description                                                              | Default                                       |
| :-------------------------------- | :---------- | :----------------------------------------------------------------------- | :-------------------------------------------- |
| `DATABASE_URL`                    | Required    | PostgreSQL connection string                                             | —                                             |
| `JWT_SECRET`                      | Required    | JWT signing secret (`>= 32` chars)                                       | —                                             |
| `JWT_REFRESH_SECRET`              | Required    | JWT refresh token secret (`>= 32` chars)                                 | —                                             |
| `RECAPTCHA_SECRET`                | Conditional | Google reCAPTCHA secret (required at boot unless `CAPTCHA_BYPASS=true`)  | —                                             |
| `CAPTCHA_BYPASS`                  | Optional    | Bypass reCAPTCHA verification (`true` for dev/test only)                 | `false`                                       |
| `CAPTCHA_THRESHOLD`               | Optional    | Failed login attempts before CAPTCHA is required                         | `3`                                           |
| `BLOCKCHAIN_ENABLED`              | Optional    | Enable on-chain recording (`true` validates RPC, contract, private key)  | `false` when unset (`true` in `.env.example`) |
| `BLOCKCHAIN_NETWORK`              | Optional    | EVM network name                                                         | `sepolia`                                     |
| `BLOCKCHAIN_RPC_URL`              | Conditional | Ethereum `http(s)` RPC endpoint (required if `BLOCKCHAIN_ENABLED=true`)  | —                                             |
| `BLOCKCHAIN_CONTRACT_ADDRESS`     | Conditional | EIP-55 contract address (required if `BLOCKCHAIN_ENABLED=true`)          | —                                             |
| `BLOCKCHAIN_PRIVATE_KEY`          | Conditional | `0x`-prefixed 32-byte key (required if `BLOCKCHAIN_ENABLED=true`)        | —                                             |
| `SIGNED_URL_PROVIDER`             | Conditional | Document storage (`s3`, `gcs`, `azure`; required in `production`)        | —                                             |
| `AUDIT_ARCHIVE_STORAGE`           | Conditional | Audit archive backend (`local` or `s3`; must not be `local` in prod)     | `local`                                       |
| `PORT`                            | Optional    | Server port                                                              | `3000`                                        |
| `NODE_ENV`                        | Optional    | Environment mode (`development`, `test`, `production`)                   | `development`                                 |
| `BASE_URL`                        | Optional    | Public root URL of this API server                                       | `http://localhost:3000`                       |
| `API_URL`                         | Optional    | Full API base URL for email links                                        | `http://localhost:3000/api`                   |
| `FRONTEND_URL`                    | Optional    | Frontend application URL for email links                                 | `http://localhost:3000`                       |
| `CORS_ORIGINS`                    | Optional    | Comma-separated allowed origins                                          | `http://localhost:3000`                       |
| `TRUST_PROXY`                     | Optional    | Express `trust proxy` setting for `X-Forwarded-For` in rate limits       | `false` (unset)                               |
| `JWT_ACCESS_EXPIRES_IN`           | Optional    | Access token expiration                                                  | `15m`                                         |
| `JWT_REFRESH_EXPIRES_IN`          | Optional    | Refresh token expiration                                                 | `7d`                                          |
| `BCRYPT_ROUNDS`                   | Optional    | Password hashing rounds                                                  | `12`                                          |
| `PASSWORD_HISTORY_LIMIT`          | Optional    | Password history limit                                                   | `5`                                           |
| `PASSWORD_MIN_LENGTH`             | Optional    | Minimum password length                                                  | `8`                                           |
| `PASSWORD_REQUIRE_UPPERCASE`      | Optional    | Require uppercase in password                                            | `true`                                        |
| `PASSWORD_REQUIRE_LOWERCASE`      | Optional    | Require lowercase in password                                            | `true`                                        |
| `PASSWORD_REQUIRE_DIGIT`          | Optional    | Require digit in password                                                | `true`                                        |
| `PASSWORD_REQUIRE_SPECIAL`        | Optional    | Require special char in password                                         | `true`                                        |
| `PASSWORD_SPECIAL_CHARS`          | Optional    | Allowed special characters                                               | `!@#$%^&*()_+-=[]{}|;:",./<>?`                |
| `AVATAR_UPLOAD_DIR`               | Optional    | Directory for user avatar uploads                                        | `./uploads/avatars`                           |
| `AVATAR_MAX_FILE_SIZE`            | Optional    | Max avatar file size in bytes                                            | `5242880`                                     |
| `DEBUG_PII`                       | Optional    | Enable PII debugging in auth logs                                        | `false`                                       |
| `EMAIL_VERIFICATION_EXPIRES_IN`   | Optional    | Email verification token TTL                                             | `24h`                                         |
| `GOOGLE_CLIENT_ID`                | Optional    | Google OAuth2 client ID                                                  | —                                             |
| `GOOGLE_CLIENT_SECRET`            | Optional    | Google OAuth2 client secret                                              | —                                             |
| `GOOGLE_CALLBACK_URL`             | Optional    | Google OAuth2 callback URL                                               | `/api/auth/google/callback`                   |
| `BACKUP_STORAGE_PATH`             | Optional    | Directory for DB backup files                                            | `./backups`                                   |
| `PG_DUMP_PATH`                    | Optional    | Path to `pg_dump` binary                                                 | `pg_dump`                                     |
| `PSQL_PATH`                       | Optional    | Path to `psql` binary                                                    | `psql`                                        |
| `PROPERTY_IMAGES_UPLOAD_DIR`      | Optional    | Directory for property images                                            | `./uploads/properties`                        |
| `PROPERTY_IMAGE_MAX_SIZE`         | Optional    | Max property image size in bytes                                         | `10485760`                                    |
| `PROPERTY_IMAGE_MAX_PER_PROPERTY` | Optional    | Max images per property                                                  | `30`                                          |
| `GEOCODING_PROVIDER`              | Optional    | Geocoding provider (`nominatim` or `google`)                             | `nominatim`                                   |
| `NOMINATIM_BASE_URL`              | Optional    | Nominatim API base URL                                                   | `https://nominatim.openstreetmap.org`         |
| `GEOCODING_USER_AGENT`            | Optional    | User agent for geocoding requests                                        | `PropChain-Backend/1.0 (geocoding)`           |
| `GEOCODING_TIMEOUT_MS`            | Optional    | Geocoding request timeout (ms)                                           | `5000`                                        |
| `GOOGLE_GEOCODING_API_KEY`        | Conditional | Google Geocoding API key (auto-selects `google` provider when set)       | —                                             |
| `FRAUD_ALERT_RECIPIENTS`          | Optional    | Comma-separated fraud alert emails                                       | —                                             |
| `TRUSTED_DEVICE_TTL_DAYS`         | Optional    | Lifetime of a remembered 2FA device, in days                             | `30`                                          |
| `LOGIN_MAX_ATTEMPTS`              | Optional    | Failed login attempts within window before account lockout               | `5`                                           |
| `LOGIN_LOCKOUT_MINUTES`           | Optional    | Account lockout window and duration in minutes                           | `30`                                          |
| `PGBOUNCER_ENABLED`               | Optional    | Connect through PgBouncer (disables Prisma's built-in pool)              | `false`                                       |
| `PGBOUNCER_POOL_SIZE`             | Optional    | Prisma `connection_limit` / Docker PgBouncer `DEFAULT_POOL_SIZE`         | `10` (Prisma) / `20` (Docker)                 |
| `PGBOUNCER_POOL_TIMEOUT`          | Optional    | Prisma pool timeout in ms (`pool_timeout`); PgBouncer-owned when enabled | `10000`                                       |
| `CACHE_WARMING_ENABLED`           | Optional    | Enable startup and periodic cache warming                                | `true`                                        |
| `CACHE_WARMING_INTERVAL`          | Optional    | Interval between cache warming cycles (ms)                               | `1800000` (30 min)                            |
| `TEST_DATABASE_URL`               | Optional    | PostgreSQL URL for integration tests                                     | —                                             |

See [`.env.example`](.env.example) for SMS (`TWILIO_*`, `AWS_*`), webhooks, archival/cleanup retention, tracing, Prometheus metrics (`METRICS_*`), and Docker Compose overrides.

## 🗄️ Database Setup

```bash
# Generate Prisma Client
npm run db:generate

# Run migrations
npm run migrate

# (Optional) Seed database
npm run db:seed
```

Seeding is scoped by `SEED_ENV` (default `development`). Re-running the same
scope is idempotent because the completed scope is marked in the database.
Set `SEED_RESET=true` only when a destructive reset is intended. Production
seeding is blocked unless `SEED_ALLOW_IN_PRODUCTION=true` is set explicitly.

## 🏃 Running the App

```bash
# Development mode
npm run start:dev

# Production mode
npm run build
npm run start:prod
```

### Verified quickstart path (local)

```bash
npm install
cp .env.example .env
# set DATABASE_URL, JWT_SECRET, JWT_REFRESH_SECRET, REDIS_*
docker compose up -d postgres redis pgbouncer   # optional but recommended
npm run db:generate
npm run migrate
npm run start:dev
curl -fsSL http://localhost:3000/healthz
```

If the app fails to boot, confirm Postgres/Redis are reachable and JWT secrets are at least 32 characters.

## 🧪 Testing

Jest picks up every `*.spec.ts` file under `src/` and `test/` (`jest.config.js`).

| Command                 | What it runs                                                              |
| ----------------------- | ------------------------------------------------------------------------- |
| `npm test`              | All unit + e2e specs (excludes `test/database/`)                          |
| `npm run test:database` | DB-backed suites in `test/database/`, serially (`--runInBand`)            |
| `npm run test:all`      | `npm test` then `test:database`. **This is what CI runs**                 |
| `npm run test:cov`      | Tests with coverage; fails below the thresholds in `jest.config.js`       |
| `npm run test:watch`    | Watch mode                                                                |
| `npm run test:debug`    | Run Jest under the Node inspector                                         |
| `npm run check:i18n`    | Translation key symmetry check (`src/i18n/translations.symmetry.spec.ts`) |

Test layout:

```
src/**/*.spec.ts     # unit tests next to the code
test/unit/           # cross-module unit tests
test/e2e/            # HTTP-level tests (admin API, documents, disputes, auth…)
test/database/       # integration tests against a real Postgres (TEST_DATABASE_URL)
test/{admin,auth,backup,cache,sessions,transactions,users}/  # feature suites
```

For database-backed tests, set `TEST_DATABASE_URL` to a dedicated test database. `test/database/prisma-test-helpers.ts` cleans fixtures and resets seeded state between suites.

**Coverage thresholds** (enforced by `test:cov`) are a global baseline of 24% statements / 16% branches / 17% functions / 24% lines, with stricter per-module floors for `src/auth/`, `src/documents/`, `src/sessions/` and others. See `jest.config.js`.

> Note: `jest.config.js` lists `/test/database/` in `testPathIgnorePatterns`, which also applies when that path is passed on the CLI. Check that `npm run test:database` actually executes suites (`npx jest test/database --listTests`) before relying on it.

## 📁 Project Structure

The full architecture write-up is in [docs/architecture.md](docs/architecture.md).

```
src/
├── main.ts                 # Bootstrap: Swagger (/api/docs), metrics listener, global pipes
├── app.module.ts           # Root module: wires feature modules, global filters & interceptors
├── app.controller.ts
│
├── auth/                   # JWT + refresh tokens, API keys, MFA, login rate limiting, RBAC guards
├── users/                  # Profiles, preferences, avatars, KYC docs, activity logs, CSV import, search
├── sessions/               # Active session listing & revocation
├── properties/             # Listings, images, geocoding, expiry, tax strategy (properties/tax)
├── transactions/           # Transaction lifecycle, disputes, timeline, cancellation, audit
├── documents/              # Upload, versioning, signed download URLs, expiry
├── blockchain/             # On-chain recording, contracts, blockchain audit trail
├── commissions/            # Agent commission calculation
├── trust-score/            # User trust score + leaderboard
├── fraud/                  # Fraud rules, alerts, auto-block
├── admin/                  # Admin back office + BullMQ queue management
├── search/                 # Property search, facets, autocomplete, analytics
├── notifications/          # In-app, WebSocket presence, SMS
├── email/                  # Email service, BullMQ mail processor, templates, provider webhooks
├── backup/                 # pg_dump backups, schedule, retention, restore
├── archive/                # Data archival strategy (#919)
├── audit/                  # Audit history retention / pruning
├── cache/                  # Redis cache, warming, invalidation, metrics
├── …                       # every other module is listed in the Modules table below
│
├── common/                 # Filters, interceptors, logger, request-id middleware, security utils
├── config/                 # Swagger/OpenAPI config & API docs controller
├── database/               # PrismaService, cleanup cron (#920)
├── i18n/                   # Translations + localized errors (#964)
├── versioning/             # API versioning, deprecation headers
└── types/, utils/          # Shared types and helpers

prisma/
├── schema.prisma           # Database schema
├── migrations/             # Migration history (validated in CI)
└── seed.ts                 # Seed data

scripts/
├── setup.sh                # One-command dev onboarding (#926)
├── validate-migrations.ts  # Blocks destructive migrations (CI)
└── benchmark.ts            # API benchmark (benchmark workflow)

test/                       # Unit, e2e and DB integration suites
docs/                       # Guides & runbooks
```

## 🧩 Modules

### API module map (key domains)

| Domain | Module(s) | Base route(s) | Purpose |
| --- | --- | --- | --- |
| Auth & users | `src/auth`, `src/users` | `/api/auth`, `/api/users` | Registration/login, JWT refresh, password reset, 2FA, API keys, RBAC/user profile |
| Properties | `src/properties` | `/api/properties`, `/v1/properties` | Property CRUD/listing management, media/amenities/search-facing property operations |
| Transactions | `src/transactions` | `/api/transactions` | Transaction lifecycle, milestones, documents, audit/tax-strategy related flows |
| Payments | `src/payments` | `/api/payments` | Payment intents/processing and payment status APIs |
| Blockchain | `src/blockchain` | `/api/blockchain` | On-chain recording/verification, explorer links, RPC health/gas status |
| Supporting domains | `src/search`, `src/notifications`, `src/fraud`, `src/documents`, `src/health` | `/api/search`, `/api/notifications`, `/api/fraud`, `/api/documents`, `/healthz` | Discovery, messaging, risk controls, files, and ops probes |

Status: ✅ imported by `AppModule` (directly or transitively) · ⚠️ code exists but the module is **not imported anywhere**, so its routes and jobs are inactive.

| Module                | Purpose                                                                         | Base route(s)                         | Status | Docs                                                                                                                                              |
| --------------------- | ------------------------------------------------------------------------------- | ------------------------------------- | ------ | ------------------------------------------------------------------------------------------------------------------------------------------------- |
| `admin`               | Admin back office: users, moderation, fraud, backups, archive, API keys, queues | `/admin/*`                            | ✅     | [README](src/admin/README.md)                                                                                                                     |
| `analytics`           | Request/usage analytics + realtime dashboard feed (WS `/analytics`)             | `/analytics`, WS `/analytics`         | ✅     |                                                                                                                                                   |
| `archive`             | Data archival strategy & restore                                                | via `/admin/archive/*`                | ✅     | [README](src/archive/README.md)                                                                                                                   |
| `audit`               | Daily archive + prune of history tables (365 days)                              | (cron only)                           | ✅     | [README](src/audit/README.md)                                                                                                                     |
| `auth`                | Login, JWT/refresh, API keys, MFA, rate limiting, RBAC                          | `/auth`, `/admin/rate-limits`         | ✅     | [Auth & Users](docs/Auth_and_User_APIs.md), [Rate limiting](#-rate-limiting--auth-throttling), [Login rate limiting](docs/LOGIN_RATE_LIMITING.md), [RBAC matrix](docs/RBAC_Permission_Matrix.md)     |
| `backup`              | `pg_dump` backups, schedule, retention, restore                                 | via `/admin/backups/*`                | ✅     | [README](src/backup/README.md)                                                                                                                    |
| `blockchain`          | On-chain recording & contract integration                                       | `/blockchain`                         | ✅     | [Integration guide](docs/Blockchain_Integration_Guide.md), [Recording](docs/Blockchain_Recording.md), [Quickstart](docs/QUICKSTART_BLOCKCHAIN.md) |
| `cache`               | Global Redis cache, warming, invalidation, stats                                | `/cache`                              | ✅     | [README](src/cache/README.md)                                                                                                                     |
| `commissions`         | Agent commissions                                                               | `/commissions`                        | ✅     |                                                                                                                                                   |
| `common`              | Filters, interceptors, logger, middleware                                       | n/a                                   | ✅     | [Coding patterns](docs/CODING_PATTERNS.md)                                                                                                        |
| `config`              | Swagger / OpenAPI setup, API docs                                               | `/api/docs`                           | ✅     |                                                                                                                                                   |
| `content`             | CMS-style content                                                               | `/content`                            | ⚠️     |                                                                                                                                                   |
| `dashboard`           | User dashboard stats                                                            | `/dashboard`                          | ✅     |                                                                                                                                                   |
| `database`            | Prisma service, expired-record cleanup cron                                     | n/a                                   | ✅     | [Optimize queries](docs/Optimize_Queries.md)                                                                                                      |
| `documents`           | Uploads, versions, signed download URLs, expiry                                 | `/documents`                          | ✅     | [Document metadata](docs/Document_Metadata.md), [CDN for assets](docs/CDN_for_Assets.md)                                                          |
| `duplicate-detection` | Duplicate listing detection & merge                                             | `/properties/duplicates`              | ⚠️     |                                                                                                                                                   |
| `email`               | Email service, `mail` queue processor, templates, provider webhooks             | `/webhooks/email`                     | ✅     | [Templates](docs/Email_Templates.md), [Campaigns](docs/Email_Campaigns.md)                                                                        |
| `email-digest`        | Scheduled digest emails                                                         | `/email-digest`                       | ⚠️     |                                                                                                                                                   |
| `favorites`           | Saved properties                                                                | `/favorites`                          | ✅     |                                                                                                                                                   |
| `fraud`               | Fraud rules, alerts, auto-block                                                 | via `/admin/fraud/*`                  | ✅     | [README](src/fraud/README.md)                                                                                                                     |
| `health`              | Kubernetes probes                                                               | `/healthz`, `/readyz`, `/startupz`    | ✅     |                                                                                                                                                   |
| `i18n`                | Translations, localized errors                                                  | n/a                                   | ✅     |                                                                                                                                                   |
| `integrations`        | External integration adapters                                                   | `/integrations`                       | ✅     | [Adapters](docs/integration-adapters.md)                                                                                                          |
| `metrics`             | Prometheus metrics                                                              | `/metrics` (+ `METRICS_PORT`)         | ✅     | [Monitor performance](docs/Monitor_Performance.md)                                                                                                |
| `mortgage-calculator` | Mortgage calculations                                                           | `/mortgage-calculator`                | ✅     |                                                                                                                                                   |
| `neighborhoods`       | Neighborhood data                                                               | `/neighborhoods`                      | ⚠️     |                                                                                                                                                   |
| `notifications`       | In-app + WebSocket + SMS notifications                                          | `/notifications`, WS `/notifications` | ✅     | [README](src/notifications/README.md)                                                                                                             |
| `open-house`          | Open-house scheduling                                                           | `/open-house`                         | ✅     |                                                                                                                                                   |
| `properties`          | Listings, images, geocoding, expiry, tax strategies                             | `/properties`                         | ✅     | [README](src/properties/README.md), [Tax strategy](docs/Tax_Strategy_Suggestions.md)                                                              |
| `property-comparison` | Side-by-side comparison                                                         | `/property-comparison`                | ✅     |                                                                                                                                                   |
| `property-views`      | View tracking                                                                   | `/property-views`                     | ✅     |                                                                                                                                                   |
| `reports`             | Report scheduling utilities (no Nest module)                                    | n/a                                   | n/a    | [Generate reports](docs/Generate_Reports.md)                                                                                                      |
| `search`              | Property search, facets, autocomplete, analytics                                | `/search`                             | ✅     | [README](src/search/README.md), [Analytics privacy](docs/Search_Analytics_Privacy.md)                                                             |
| `sessions`            | Session listing & revocation                                                    | `/sessions`                           | ✅     |                                                                                                                                                   |
| `support-tickets`     | Support ticketing                                                               | `/support-tickets`                    | ✅     | [Handle support](docs/Handle_Support.md)                                                                                                          |
| `tracing`             | Request tracing interceptor                                                     | n/a                                   | ⚠️     |                                                                                                                                                   |
| `tracking`            | Event tracking                                                                  | `/track`                              | ✅     |                                                                                                                                                   |
| `transactions`        | Transactions, disputes, timeline, audit                                         | `/transactions`, `/disputes`          | ✅     | [README](src/transactions/README.md)                                                                                                              |
| `trust-score`         | Trust score & leaderboard                                                       | `/trust-score`                        | ✅     |                                                                                                                                                   |
| `users`               | Profiles, preferences, avatars, verification, activity logs, CSV import, search | `/users/*`, `/admin/activity-logs`    | ✅     | [Users](docs/users.md), [User management](docs/User_Management.md), [Audit logs](docs/View_Audit_Logs.md), [Avatars](src/users/README-AVATAR.md)  |
| `versioning`          | API versioning & deprecation headers                                            | n/a                                   | ✅     | [API versioning](docs/API_VERSIONING.md)                                                                                                          |
| `webhooks`            | Outbound signed webhooks with retry/backoff                                     | `/webhooks`                           | ⚠️     | [README](src/webhooks/README.md)                                                                                                                  |

More guides: [DEVELOPMENT.md](docs/DEVELOPMENT.md), [SECURITY.md](docs/SECURITY.md), [LOAD_TESTS.md](docs/LOAD_TESTS.md), [Deployment runbook](docs/DEPLOYMENT_RUNBOOK.md), [Incident runbook](docs/INCIDENT_RUNBOOK.md), [Rate-limit incident runbook](docs/INCIDENT_RUNBOOK_RATE_LIMIT.md), [CHANGELOG guide](docs/CHANGELOG_GUIDE.md).

### Realtime Analytics Feed

Admins and agents can subscribe to aggregate dashboard metrics over Socket.IO
(namespace `analytics`) by passing a valid access token:

```js
const socket = io('/analytics', { auth: { token: accessToken } });
socket.on('analytics:snapshot', (snapshot) => {
  /* queue depth, fraud alerts, property/transaction deltas */
});
socket.on('analytics:heartbeat', ({ timestamp }) => {
  /* liveness */
});
```

Snapshots are cached for a few seconds and pushed every 5 s (with a 10 s
heartbeat), so additional subscribers do not increase database load. The
Socket.IO Redis adapter fans each emission out across replicas.

## 📚 Module Docs

- [Fraud rules & operator response](src/fraud/README.md)
- [Search API (filters/facets/privacy)](src/search/README.md)
- [Blockchain recording (config/lifecycle/reconciliation)](src/blockchain/README.md)
- [Notifications (channels/templates/failures)](src/notifications/README.md)

## 🔧 Available Scripts

| Command                                      | Description                                          |
| -------------------------------------------- | ---------------------------------------------------- |
| `bash scripts/setup.sh`                      | One-command local environment setup                  |
| `npm run build`                              | Compile with `nest build` (cleans `dist/` first)     |
| `npm run start`                              | Start once                                           |
| `npm run start:dev`                          | Start in watch mode                                  |
| `npm run start:debug`                        | Watch mode with debugger                             |
| `npm run start:prod`                         | Run compiled `dist/main`                             |
| `npm run lint`                               | ESLint with `--fix` over `src` and `test`            |
| `npm run lint:check`                         | ESLint check (zero warnings, non-mutating, CI)       |
| `npm run format`                             | Prettier write over `src` and `test`                 |
| `npm run format:check`                       | Prettier format verification (non-mutating, CI)      |
| `npm test` / `npm run test:*`                | See [Testing](#-testing)                             |
| `npm run check:i18n`                         | Translation key symmetry check                       |
| `npm run migrate`                            | `prisma migrate dev`                                 |
| `npm run migrate:deploy`                     | `prisma migrate deploy` (production)                 |
| `npm run migrate:reset`                      | Drop and re-apply all migrations (**destroys data**) |
| `npm run db:generate`                        | Generate Prisma Client                               |
| `npm run db:seed` / `npm run seed`           | Seed the database                                    |
| `npm run db:studio`                          | Open Prisma Studio                                   |
| `npx ts-node scripts/validate-migrations.ts` | Check migrations for destructive changes             |
| `npx ts-node scripts/benchmark.ts`           | Run API benchmarks against a running app             |

A Husky **pre-commit** hook runs `lint-staged`: `eslint --fix --max-warnings=0` + Prettier on staged `*.ts`, and Prettier on `*.json` / `*.md`.

## 📊 Database Schema

### Core Models

- **User** - Platform users (buyers, sellers, agents, admins)
- **Property** - Real estate listings with detailed information
- **Transaction** - Property transactions with blockchain integration
- **Document** - Property-related documents and files

The authoritative schema is [prisma/schema.prisma](prisma/schema.prisma). It also covers sessions, fraud alerts, webhooks, backups, notifications, search analytics and more.

## 🔐 Environment Variables

Create a `.env` file based on `.env.example` (`.env.local` takes precedence if present):

```env
DATABASE_URL=postgresql://user:password@localhost:5432/propchain
PORT=3000
JWT_SECRET=your-secret-key            # at least 32 chars
JWT_REFRESH_SECRET=your-refresh-key   # at least 32 chars
REDIS_HOST=localhost
REDIS_PORT=6379
```

Module-specific variables (fraud, webhooks, SMS, backups, cache, audit archive) are documented in each module's README.

## 🚢 Deployment & CI

### GitHub Actions

| Workflow                                                       | Jobs                                                                                                                                                                                                                                                                                                                                                               | Trigger                                                                                    |
| -------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------ |
| [`ci.yml`](.github/workflows/ci.yml)                           | `lint` (tsconfig strictness, ESLint zero-warning check, Prettier format check) · `validate-migrations` (static destructive-SQL check + clean empty-DB Postgres 15 `prisma migrate deploy` & `migrate status`) · `test` (Postgres 15 → `prisma migrate deploy` → `npm run test:all` → `npm run test:cov`) · `build` · `deploy-staging` (`develop`) · `deploy-production` (`main`) | ⚠️ **Currently disabled.** The `on:` block is commented out                                |
| [`dependency-audit.yml`](.github/workflows/dependency-audit.yml) | `dependency-audit` (`npm audit --omit=dev --audit-level=high` gate + full JSON report artifact & summary)                                                                                                                                                                                                                                                          | Weekly Monday 04:00 UTC, `package*.json` pushes/PRs (`main`, `develop`), `workflow_dispatch` |
| [`benchmark.yml`](.github/workflows/benchmark.yml)             | Boots the app against Postgres 15 + Redis 7, runs `scripts/benchmark.ts`, uploads results, comments on the PR                                                                                                                                                                                                                                                      | ⚠️ **Currently disabled** (was: PRs, weekly Monday 06:00 UTC, manual)                      |

All jobs use Node 20 and minimal read-only `GITHUB_TOKEN` permissions (`contents: read`). The deploy jobs are **placeholders** (`echo` only). No real deployment is automated yet.

**CI Operational & Security Notes:**
- **npm Dependency Caching (`ci.yml`)**: All Node jobs use `actions/setup-node@v4` with `cache: 'npm'` pinned to `cache-dependency-path: package-lock.json` and `npm ci --prefer-offline --no-audit --no-fund`, caching only `~/.npm` (never `node_modules`) so lockfile integrity verification and native builds remain safe and deterministic.
- **Lint & Format (`lint` job)**: Uses non-mutating `npm run lint:check` and `npm run format:check` so CI never silently alters tracked files; developers can still run `npm run lint` and `npm run format` locally to auto-fix issues.
- **Migration Safety (`validate-migrations` job)**: Validates `prisma/schema.prisma`, scans SQL for destructive DDL/DML, and applies all migrations from scratch against an isolated ephemeral Postgres 15 container (`prisma migrate deploy` + `prisma migrate status`) so broken or out-of-order migrations fail before deployment without touching shared databases.
- **Dependency Vulnerability Scanning (`dependency-audit.yml`)**: Enforces a blocking `high`/`critical` audit gate on production dependencies (`--omit=dev`) to prevent shipping exploitable runtime packages while avoiding dev-tooling false positives, and uploads the full `npm-audit-report.json` artifact for 30 days.

Until `ci.yml` triggers are re-enabled, run the same checks locally before opening a PR:

```bash
npm ci
npm run check:tsconfig-strict
npm run lint:check
npm run format:check
npx ts-node scripts/validate-migrations.ts
npx prisma validate
npm audit --omit=dev --audit-level=high
npm run test:all
npm run test:cov
npm run build
```

### Docker

See [Docker Workflow](#-docker-workflow-1175) above. The image entrypoint (`docker-entrypoint.sh`) runs `prisma migrate deploy` before `node dist/main`.

### Manual Deployment

```bash
npm ci
npm run build
npm run migrate:deploy
npm run start:prod
```

Runtime requirements beyond Node: PostgreSQL, Redis (cache, presence, BullMQ), and `pg_dump`/`psql` on the PATH if backups are used.

For step-by-step production deployment, migration, rollback, smoke-test, and outage recovery procedures, see [Deployment Runbook](docs/DEPLOYMENT_RUNBOOK.md) and [Incident Runbook](docs/INCIDENT_RUNBOOK.md).

## 📝 API Endpoints

Routes are served **without a global prefix** (e.g. `/properties`, not `/api/properties`). The complete, always-current reference is the Swagger UI:

- `GET /api/docs`: Swagger UI
- `GET /api/openapi.json`: OpenAPI spec

### Health Check

- `GET /healthz`: liveness
- `GET /readyz`: readiness
- `GET /startupz`: startup probe
- `GET /metrics`: Prometheus metrics (served on `METRICS_PORT` instead when set)

### Users & Properties

See the [module table](#-modules) for base routes, and [docs/Auth_and_User_APIs.md](docs/Auth_and_User_APIs.md) / [src/properties/README.md](src/properties/README.md) for details.

### Tax Strategy Suggestions

- `GET /transactions/:transactionId/tax-strategies` - List tax strategy suggestions for a transaction
- `POST /transactions/:transactionId/tax-strategies` - Create a tax strategy suggestion
- `PATCH /transactions/:transactionId/tax-strategies/:strategyId` - Update a tax strategy suggestion

Tax strategy suggestions are informational only and are not legal or tax advice. See [docs/Tax_Strategy_Suggestions.md](docs/Tax_Strategy_Suggestions.md) for usage details.

## 📚 Key Docs

- [Production deployment runbook (deploy, migrations, rollback, smoke tests)](docs/DEPLOYMENT_RUNBOOK.md)
- [Incident response runbook (DB, Redis, blockchain, provider outages)](docs/INCIDENT_RUNBOOK.md)
- [Health probes (Kubernetes / readiness-liveness-startup)](src/health/README.md)
- [Auth & RBAC (roles, guards, password reset/tokens)](src/auth/README.md)
- [Prisma query optimization (extensions)](api-extensions/docs/prisma-query-optimization.md)
- [Docker/Compose workflow](#-docker-workflow-1175)

### Extension Guides

- [API versioning](api-extensions/docs/api-versioning.md) — version negotiation, deprecation headers, and compatibility patterns.
- [Error handling & i18n](api-extensions/docs/error-handling-and-i18n.md) — canonical error envelope and locale resolution.
- [Security best practices](api-extensions/docs/security-best-practices.md) — auth, secrets, uploads, and verification guidance.
- [Testing strategies](api-extensions/docs/testing-strategies.md) — unit vs e2e patterns and how to run tests/CI.

## 🤝 Contributing

See [CONTRIBUTING.md](CONTRIBUTING.md) for contribution guidelines, branch naming conventions, PR expectations, and local test/lint instructions.

See [CHANGELOG.md](CHANGELOG.md) for release notes and changelog policy.

1. Fork the repository
2. Create your feature branch (`git checkout -b feature/amazing-feature`)
3. Commit your changes (`git commit -m 'Add amazing feature'`)
4. Push to the branch (`git push origin feature/amazing-feature`)
5. Open a Pull Request

## 📄 License

This project is licensed under the MIT License.

## 👥 Support

For support, email support@propchain.com or join our Slack channel

## Developer Requirements — TypeScript & Linting

- **TypeScript strict mode:** The project now enables `strict` TypeScript checks. The base config is in [tsconfig.json](tsconfig.json#L1).
- **Key compiler flags enforced:** `strict`, `noImplicitAny`, `strictNullChecks`, `useUnknownInCatchVariables` and `noImplicitOverride` are enabled for app builds via [tsconfig.app.json](tsconfig.app.json#L1), which must not override them to `false`. Only `strictPropertyInitialization` is relaxed (NestJS DI-injected properties).
- **Guard:** `npm run check:tsconfig-strict` ([scripts/check-tsconfig-strict.js](scripts/check-tsconfig-strict.js)) fails if either config weakens these flags; CI runs it in the lint job.
- **ESLint rules:** `@typescript-eslint/no-explicit-any` is set to `error` and explicit boundary/return types are encouraged via `@typescript-eslint/explicit-module-boundary-types` and `@typescript-eslint/explicit-function-return-type` (set to `warn`). See [.eslintrc.js](.eslintrc.js#L1).

Local checks before committing/pushing:

```bash
# Install
npm ci

# Run linter (auto-fixable issues)
npm run lint

# Verify tsconfig strict flags are intact
npm run check:tsconfig-strict

# Build to verify TypeScript strict checks
npm run build
```

CI: `.github/workflows/ci.yml` defines lint (zero warnings), migration validation, tests and build jobs, but its triggers are **currently commented out**. See [Deployment & CI](#-deployment--ci).
