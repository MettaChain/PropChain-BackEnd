# Example: NestJS Interceptor with RxJS Operators

`ResponseEnvelopeInterceptor` implements `NestInterceptor` and demonstrates the
three most common uses of RxJS operators inside a NestJS interceptor. It is a
self-contained example — copy the two files into a module to use it.

| Concern                 | RxJS operator           | What it does                                                          |
| ----------------------- | ----------------------- | --------------------------------------------------------------------- |
| Timeout                 | `timeout`               | Fails the stream after `timeoutMs` (default `10_000`)                 |
| Logging / timing        | `tap`                   | Logs method, path and duration on success and failure                 |
| Response transformation | `map`                   | Wraps handler output in `{ success, data, meta }`                     |
| Error handling          | `catchError`            | `HttpException` passes through; timeouts → 408; unknown → sanitized 500 |

## Response envelope

Every successful handler result is wrapped as:

```json
{
  "success": true,
  "data": { "id": "1", "name": "Sunset Villa" },
  "meta": {
    "timestamp": "2026-12-18T12:00:00.000Z",
    "path": "/examples/interceptor/properties/1",
    "durationMs": 3
  }
}
```

`meta.path` uses `request.originalUrl` (falling back to `request.url`), so it
includes the query string. `meta.timestamp` is an ISO-8601 string generated when
the response is mapped.

## Error behavior

`catchError` runs last and converts failures via `toHttpException`:

| Incoming error              | Result                                                              |
| --------------------------- | ------------------------------------------------------------------- |
| `HttpException` (e.g. `NotFoundException`) | Re-thrown unchanged — Nest exception filters handle it normally |
| `TimeoutError` (from `timeout`)           | `RequestTimeoutException` → **408** `Request exceeded <ms>ms`   |
| Anything else               | `InternalServerErrorException` → **500** `An unexpected error occurred` (details logged server-side only, never leaked) |

## Lifecycle

```
request -> [code before next.handle()] -> route handler -> [operators piped on next.handle()] -> response
```

Operator order inside `intercept()` matters: `timeout` → `tap` → `map` →
`catchError`. Because `map` runs before `catchError`, timeouts and errors never
get wrapped in the success envelope.

## Usage

```ts
@Controller('examples/interceptor')
@UseInterceptors(ResponseEnvelopeInterceptor)   // controller scope (shown)
export class InterceptorExampleController { ... }

// method scope
@Get('properties/:id')
@UseInterceptors(ResponseEnvelopeInterceptor)
findOne() { ... }

// global scope
app.useGlobalInterceptors(new ResponseEnvelopeInterceptor());
// or, with DI, in a module:
providers: [{ provide: APP_INTERCEPTOR, useClass: ResponseEnvelopeInterceptor }];
```

The interceptor takes an optional `timeoutMs` constructor argument
(`DEFAULT_REQUEST_TIMEOUT_MS = 10_000`). To customize it through DI, use a
factory provider:

```ts
{ provide: APP_INTERCEPTOR, useFactory: () => new ResponseEnvelopeInterceptor(5_000) }
```

## Try it

```bash
# Run the unit tests (mocked ExecutionContext + CallHandler)
npx jest api-extensions/examples/interceptor --runInBand
```

`interceptor-example.controller.ts` exposes two routes once mounted:

- `GET /examples/interceptor/properties/1` → `200` with the envelope above
- `GET /examples/interceptor/properties/999` → `404` (HttpException passthrough)
- `GET /examples/interceptor/boom` → `500` with the sanitized message

## Files

- `response-envelope.interceptor.ts` - the interceptor
- `interceptor-example.controller.ts` - controller-scoped usage (plus notes on method/global scope)
- `response-envelope.interceptor.spec.ts` - unit tests using a mocked `ExecutionContext` and `CallHandler`

## See also

- `api-extensions/interceptors/` - production interceptors: `audit-trail.interceptor.ts`,
  `rate-limit-headers.interceptor.ts`, `request-sanitization.interceptor.ts`,
  `response-field-filtering.interceptor.ts`, and more
- `api-extensions/docs/interceptors-with-rxjs.md` - full interceptor/RxJS guide
