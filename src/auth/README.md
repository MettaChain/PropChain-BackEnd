# Auth & RBAC

This module handles authentication, session/token lifecycle, 2FA, API keys, and role-based access control.

## Main components

- **Controller:** `src/auth/auth.controller.ts` (`/auth` routes)
- **Service:** `src/auth/auth.service.ts` (business logic)
- **Guards:** `src/auth/guards/` (`JwtAuthGuard`, `RolesGuard`, `FreshTwoFactorGuard`, `ApiKeyAuthGuard`, `AuthRouteRateLimitGuard`, etc.)
- **Decorators:** `@Roles(...)`, `@CurrentUser()`, `@AuthRouteLimit(...)`

## Roles and guards

Roles are defined by `UserRole` (Prisma enum): `USER`, `AGENT`, `ADMIN`.

- `JwtAuthGuard` validates `Authorization: Bearer <accessToken>` and attaches `request.authUser`.
- `RolesGuard` reads `@Roles(...)` metadata and returns `403` when the authenticated role is not allowed.
- `FreshTwoFactorGuard` is used for sensitive actions (e.g. password change, 2FA disable/recovery regeneration) when fresh 2FA verification is required.
- `ApiKeyAuthGuard` protects API-key-authenticated endpoints (e.g. `/auth/api-keys/validate`).
- `AuthRouteRateLimitGuard` applies per-route limits (e.g. register/password reset).

Example:

```ts
@UseGuards(JwtAuthGuard, RolesGuard)
@Roles(UserRole.ADMIN)
@Post('2fa/admin/force-disable')
adminForceDisableTwoFactor(...) {}
```

## Auth endpoints (high level)

- `POST /auth/register` — create account, send verification email (rate limited).
- `POST /auth/login` — email/password login (returns tokens or 2FA challenge depending on account state).
- `POST /auth/refresh` — rotate/refresh tokens (rate limited).
- `POST /auth/logout` / `POST /auth/logout-all` — revoke current/all sessions.
- `GET /auth/me` — current authenticated user profile.
- `POST /auth/password-reset/request` — request reset token by email (generic success response).
- `POST /auth/password-reset/reset` — reset password with token.
- `POST /auth/change-password` — change password for authenticated user (requires JWT + fresh 2FA guard).
- `POST /auth/2fa/*` and `GET/DELETE /auth/2fa/devices*` — 2FA setup/verify/disable/recovery/devices.
- `POST/GET/PATCH/DELETE /auth/api-keys*` — API key management (JWT protected); `GET /auth/api-keys/validate` (API key protected).

See `src/auth/auth.controller.ts` for the full route list and DTOs.

## Password reset/token behavior

- **Request (`/auth/password-reset/request`)**: looks up the user by email; for valid, non-blocked accounts it invalidates prior unused reset tokens, creates a new reset token record with an expiry, and emails the reset link/token. The endpoint returns a generic success message to avoid account enumeration.
- **Reset (`/auth/password-reset/reset`)**: validates token existence/expiry/unused state, validates new password policy/history rules, updates the password hash, marks the reset token used, and revokes active sessions/tokens as appropriate.
- **Token safety**: reset tokens are single-use and time-limited; expired/used tokens are rejected. Password changes also invalidate existing sessions/tokens to prevent stale-session reuse.

## Sessions and tokens (summary)

- Access/refresh JWTs are signed with configured secrets (`JWT_SECRET`, `JWT_REFRESH_SECRET`, min 32 chars).
- Refresh tokens are persisted/validated server-side (hashed) and rotated on refresh; logout revokes session/token state.
- Login/registration flows integrate rate limiting and security checks (captcha/fraud/risk controls where configured).

## Concrete examples

```bash
# Login
curl -X POST http://localhost:3000/api/auth/login \
  -H "Content-Type: application/json" \
  -d '{"email":"user@example.com","password":"StrongPass123!"}'

# Request password reset
curl -X POST http://localhost:3000/api/auth/password-reset/request \
  -H "Content-Type: application/json" \
  -d '{"email":"user@example.com"}'
```

For role matrix details see `docs/RBAC_Permission_Matrix.md`; for rate-limit behavior see `docs/LOGIN_RATE_LIMITING.md`.
