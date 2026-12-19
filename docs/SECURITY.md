# PropChain Security Guide

## Authentication Flow

### JWT + Refresh Token Rotation

```
Login Request
    │
    ▼
┌─────────────────────┐
│  Validate Credentials│  bcrypt compare
└──────────┬──────────┘
           │
           ▼
┌─────────────────────┐
│  Generate Tokens     │
│  ├── Access Token    │  Short-lived (15 min)
│  │   (JWT, signed)   │  Contains: userId, role, jti
│  └── Refresh Token   │  Long-lived (7 days)
│      (JWT, signed)   │  Contains: userId, jti, tokenFamily
└──────────┬──────────┘
           │
           ▼
┌─────────────────────┐
│  Store Session       │  DB record with jti, IP, user agent
└─────────────────────┘

Token Refresh Flow:
  1. Client sends refresh token
  2. Server validates token is not blacklisted
  3. Server generates NEW access + refresh token pair
  4. Old refresh token is blacklisted
  5. Token family tracked for reuse detection

Token Reuse Detection:
  - If a blacklisted refresh token is reused →
    all tokens in that family are invalidated
  - User must re-authenticate
```

### Google OAuth2 Flow

```
1. Client redirects to Google OAuth consent screen
2. Google redirects back with authorization code
3. Backend exchanges code for tokens
4. Backend fetches user profile from Google
5. Find or create user in database
6. Issue JWT tokens
```

## Role-Based Access Control (RBAC)

### Roles

| Role  | Level | Description                                     |
| ----- | ----- | ----------------------------------------------- |
| USER  | 10    | Standard user - browse, favorite, basic actions |
| AGENT | 50    | Property management, listings, transactions     |
| ADMIN | 100   | Full system access, all permissions             |

### Permission Matrix

| Resource     | create | read | update | delete | approve | verify |
| ------------ | ------ | ---- | ------ | ------ | ------- | ------ |
| users        | ADMIN  | ALL  | ADMIN  | ADMIN  | -       | -      |
| properties   | AGENT+ | ALL  | OWNER+ | OWNER+ | ADMIN   | -      |
| transactions | AGENT+ | ALL  | AGENT+ | -      | -       | -      |
| documents    | ALL    | ALL  | OWNER  | -      | -       | ADMIN  |

### Guard Chain

```
Request → AuthGuard(JWT) → RolesGuard → RequirePermissions → Controller
```

Each guard checks:

1. `AuthGuard`: Valid JWT, not blacklisted, session exists
2. `RolesGuard`: User role meets minimum level
3. `RequirePermissions`: User has specific resource:action permission

## Rate Limiting

### Strategy

| Tier    | Limit        | Window | Scope        |
| ------- | ------------ | ------ | ------------ |
| General | 100 requests | 1 min  | Per IP       |
| Auth    | 5 requests   | 15 min | Per IP+email |
| Write   | 30 requests  | 1 min  | Per user     |
| Search  | 60 requests  | 1 min  | Per user     |

### Implementation

- **Guards**: `RateLimitGuard` checks limits before controller
- **Storage**: Redis counters with TTL
- **Headers**: `X-RateLimit-Limit`, `X-RateLimit-Remaining`, `X-RateLockout-Reset`
- **Lockout**: After `maxAttempts` failures, account is temporarily locked

### Login Rate Limiting

```
Attempt 1-4:  Track failures, return 401
Attempt 5:    Lock account for 15 minutes, return 429
After lockout: Reset failure counter
```

## Input Validation

### Global ValidationPipe

```typescript
app.useGlobalPipes(
  new ValidationPipe({
    whitelist: true, // Strip unknown properties
    forbidNonWhitelisted: true, // Throw on unknown properties
    transform: true, // Auto-transform to DTO types
    transformOptions: {
      enableImplicitConversion: true,
    },
  }),
);
```

### DTO Validation

- All request bodies validated via `class-validator`
- String fields: `@IsString()`, `@MaxLength()`
- Numeric fields: `@IsNumber()`, `@Min()`, `@Max()`
- Arrays: `@IsArray()`, `@ArrayUnique()`
- UUIDs: `@IsUUID('4', { each: true })`

### SQL Injection Prevention

- All queries through Prisma ORM (parameterized)
- No raw SQL unless using `Prisma.$queryRaw` with template literals

## CORS Configuration

```typescript
app.enableCors({
  origin: process.env.ALLOWED_ORIGINS?.split(',') || ['http://localhost:3000'],
  methods: 'GET,HEAD,PUT,PATCH,POST,DELETE,OPTIONS',
  credentials: true,
  allowedHeaders: 'Content-Type,Authorization,X-Request-ID',
});
```

## Content Security Policy

Default CSP headers (configurable):

```
default-src 'self';
script-src 'self';
style-src 'self' 'unsafe-inline';
img-src 'self' data: https:;
font-src 'self';
connect-src 'self' wss:;
frame-ancestors 'none';
base-uri 'self';
form-action 'self';
```

## Sensitive Data Protection

### What We Never Commit

- `.env` files (in `.gitignore`)
- JWT secrets
- Database passwords
- API keys
- Private keys
- Session tokens

### Password Handling

- Stored as bcrypt hashes (12 rounds)
- Password history tracked (prevent reuse)
- Minimum 8 characters enforced
- Stored in `users` table, never in logs

### EXIF Data Stripping

All uploaded property images have EXIF metadata removed:

- GPS coordinates (privacy)
- Camera serial numbers
- Timestamps
- Software identifiers

This happens automatically in the image optimization pipeline.

## Security Headers

Additional security headers applied via middleware:

```
X-Content-Type-Options: nosniff
X-Frame-Options: DENY
X-XSS-Protection: 1; mode=block
Strict-Transport-Security: max-age=31536000; includeSubDomains
Referrer-Policy: strict-origin-when-cross-origin
Permissions-Policy: camera=(), microphone=(), geolocation=()
```

## Fraud Detection

### Pattern Detection

| Pattern                        | Severity | Auto-Block |
| ------------------------------ | -------- | ---------- |
| Excessive failed logins        | HIGH     | Yes        |
| Shared IP multiple accounts    | MEDIUM   | No         |
| Multiple IPs for one account   | HIGH     | No         |
| New device login               | LOW      | No         |
| Token reuse detected           | CRITICAL | Yes        |
| Rapid property listings        | MEDIUM   | No         |
| Duplicate property addresses   | LOW      | No         |
| High-value listing new account | HIGH     | No         |

### Investigation Workflow

```
Alert Created → Assigned to Admin → Investigate → Resolve/Dismiss
                                        │
                                        ├── Add notes
                                        ├── Block/unblock user
                                        └── Escalate if needed
```

## Audit Logging

All sensitive operations are logged:

- Login/logout events
- Role changes
- Property CRUD
- Transaction state changes
- Document uploads/downloads
- Admin actions

Logs include: userId, action, IP, user agent, timestamp, entity details.

## Threat Model: Auth, Payments, and Blockchain Flows

This section records the trust boundaries and the main abuse cases for the
authentication, payment, and blockchain recording flows. Use it when reviewing
changes to those areas.

### Trust Boundaries

| Boundary | Untrusted side | Trusted side | Controls |
| -------- | -------------- | ------------ | -------- |
| Public client to API | Browsers, mobile apps, API keys | NestJS controllers and guards | HTTPS, JWT/API-key validation, RBAC and permission guards, rate limiting, DTO validation |
| API to PostgreSQL | Request payloads and query input | Prisma data access layer | Parameterised Prisma queries, input sanitisation, least-privilege database user |
| API to Redis | Rate-limit and cache keys | Redis store | Hashed client identifiers, namespaced keys, connection timeouts and fallback behaviour |
| API to email provider | Reset and verification links | Email provider | Single-use hashed tokens, short expiry, retry with backoff |
| API to blockchain RPC | Signed transaction requests and RPC responses | Chain provider | Server-side keys, bounded retries, response validation, immutable audit records |
| API to webhooks and integrations | User-supplied callback URLs | Outbound HTTP client | URL allow/deny checks, private and metadata IP blocking, DNS re-resolution before connect |
| Admin to admin API | Admin sessions | Admin endpoints | JWT + role guard, fresh 2FA for sensitive actions, audit interceptor |
| Storage to users | Uploaded documents and images | Document download service | Magic-byte checks, size and MIME limits, filename sanitisation, signed URLs |

### Auth Abuse Cases

- **Credential stuffing and brute force**: mitigated by per-account lockout
  after failed attempts, per-IP rate limits on sensitive auth routes such as
  registration and password reset, and captcha support. Residual risk:
  distributed botnets with many IPs.
- **Token theft and replay**: short-lived access tokens, refresh-token rotation,
  blacklisting of revoked tokens, and token-family reuse detection. Access
  tokens must never be logged.
- **Password reset abuse**: reset tokens are random, stored only as SHA-256
  hashes, single-use, and expire. Requesting a new token invalidates older
  ones. Residual risk: email account compromise.
- **Privilege escalation**: every role change and admin action must pass the
  RBAC and permission guards and is recorded in the audit log. Admin routes
  require an admin role and fresh two-factor verification where configured.
- **Account enumeration**: login and reset responses should not reveal whether
  an email exists.

### Payment Abuse Cases

- **Duplicate charges and replay**: requests should carry an idempotency key so
  retried webhooks or callbacks return the original payment rather than
  creating a new one. Reusing a key with different payment details is rejected.
- **Amount and currency tampering**: amounts must be positive and currencies
  restricted to the supported allow-list; values are sanitised before storage.
- **Forged or replayed provider callbacks**: callbacks must be verified and
  idempotent before payment state changes. Suspicious patterns raise fraud
  alerts and may auto-block the account.
- **Refund abuse**: refund operations are idempotent per transaction and
  limited to authorised roles.

### Blockchain Abuse Cases

- **Unauthorised recording**: only server-side signers hold keys. Client input
  never controls the signing key or destination contract.
- **Tampered payloads**: transaction data is hashed deterministically from
  validated property and transaction records. Hashes and on-chain references
  are stored for later verification.
- **Failed or dropped recordings**: recording is retried with bounded backoff;
  persistent failures remain in a failed state for reconciliation and are
  visible through audit records and health checks.
- **RPC compromise or outage**: RPC responses are treated as untrusted input.
  Timeouts and retry caps limit the impact of a slow or malicious provider.
- **Replay of recorded transactions**: recording checks existing blockchain
  references before submitting a new transaction.

### Review Checklist

- Does the change cross a trust boundary listed above?
- Are new inputs validated and sanitised at the boundary?
- Are secrets, tokens and personal data excluded from logs and responses?
- Are new endpoints covered by authentication, authorisation and rate limits?
- Are state-changing operations idempotent and audit logged?
- Are failure paths safe (fail closed for auth and payments, bounded retries
  for external providers)?
