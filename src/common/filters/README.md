# Standardized Exception Filters (`src/common/filters/`)

All global exception filters serialize errors exclusively through `buildErrorResponse()` (`src/common/contracts/error-response.ts`), guaranteeing one consistent API error envelope across every failure path:

```json
{
  "success": false,
  "statusCode": 400,
  "code": "VALIDATION_ERROR",
  "message": "Validation failed",
  "details": [
    {
      "field": "email",
      "message": "email must be a valid email",
      "code": "IS_EMAIL",
      "constraints": { "is_email": "email must be a valid email" }
    }
  ],
  "traceId": "0f9c7b1e-...",
  "timestamp": "2026-12-17T00:00:00.000Z",
  "path": "/api/v2/auth/register",
  "language": "en"
}
```

## Filter Responsibilities

| Filter                      | Handled Exceptions                                            | Canonical `code`                                        |
| --------------------------- | ------------------------------------------------------------- | ------------------------------------------------------- |
| `ValidationExceptionFilter` | `BadRequestException` (DTO `ValidationPipe` & manual 400s)    | `VALIDATION_ERROR` (validation arrays) or `BAD_REQUEST` |
| `PrismaExceptionFilter`     | `Prisma.PrismaClientKnownRequestError` (`P2000`–`P2025`, etc.) | Mapped HTTP status code (`CONFLICT`, `NOT_FOUND`, etc.) |
| `HttpExceptionFilter`       | All other `HttpException` subclasses                          | `statusCodeToErrorCode(status)` or explicit `code`      |
| `AllExceptionsFilter`       | Fallback `@Catch()` for uncaught errors & interceptor objects | Preserves status/code if present, else `INTERNAL_ERROR` |

## Backward Compatibility

- **`errors` Legacy Alias**: Whenever structured `details` are present, `errors` is populated with the exact same payload so v1 and legacy SDK consumers continue working without breaking changes.
- **Language Resolution**: Shared `resolveRequestLanguage()` honors `request.user.languagePreference`, `request.authUser.languagePreference`, `x-language`, and `accept-language` consistently across all four filters.
- **Interceptor Interoperability**: `AllExceptionsFilter` preserves `statusCode`, `code`, `message`, and `details`/`errors` on pre-formatted error envelopes emitted by `ResponseFormatInterceptor` instead of coercing them to `500`.

## Security & Operational Impact

- **Production Error Redaction**: `AllExceptionsFilter` masks raw uncaught `Error.message` values when `NODE_ENV === 'production'`, returning localized generic `500` messages to prevent leaking database queries, file paths, or internal service details while still logging full diagnostics server-side.
- **Stack & Driver Code Suppression**: `stack` and `prismaCode` are emitted strictly when `NODE_ENV === 'development'` and omitted in `test` and `production`.
- **Trace Correlation**: Every filter extracts `traceId` from `request.traceId` or `x-trace-id` (`null` when unavailable) so client error reports correlate directly with structured server logs.
