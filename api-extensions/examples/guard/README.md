# Example: NestJS Guard with a Custom Decorator

`PermissionGuard` implements `CanActivate` and works with the custom
`@RequirePermission()` decorator built on `SetMetadata`. It is a self-contained
example — copy the three files into a module to use it.

| Piece              | Role                                                                    |
| ------------------ | ----------------------------------------------------------------------- |
| `SetMetadata`      | `@RequirePermission(...perms)` attaches required permissions to a route |
| `Reflector`        | `getAllAndOverride` reads metadata from the handler, then the class     |
| `ExecutionContext` | Gives access to the handler, controller class and HTTP request          |
| `CanActivate`      | Returns `true` to allow, throws `401`/`403` to deny                     |

## Behavior

1. `Reflector.getAllAndOverride(PERMISSIONS_KEY, [handler, class])` reads
   `@RequirePermission` metadata — **handler metadata wins over class
   metadata**.
2. No metadata (or an empty list) → the route is not permission-protected and
   the guard returns `true`.
3. The guard reads `request.authUser` (`{ sub?, permissions? }`). This field is
   **not** populated by Nest — an earlier guard (e.g. `JwtAuthGuard`) must
   attach it, so order matters: `@UseGuards(JwtAuthGuard, PermissionGuard)`.
4. Missing `authUser` → `UnauthorizedException` (**401**).
5. The user must hold **ALL** listed permissions. Any missing permission →
   `ForbiddenException` (**403**) whose message lists the missing keys, e.g.
   `Missing required permission(s): property:delete, property:admin`.

## Usage

```ts
@Controller('properties')
@UseGuards(JwtAuthGuard, PermissionGuard)
@RequirePermission('property:read')          // class default
export class PropertiesController {
  @Patch(':id')
  @RequirePermission('property:update')      // overrides class default
  update() {}

  @Delete(':id')
  @RequirePermission('property:delete', 'property:admin') // ALL required
  remove() {}
}
```

Register globally with `{ provide: APP_GUARD, useClass: PermissionGuard }` in a
module's `providers` (remember to keep it ordered after your auth guard).

## Try it

```bash
# Run the unit tests (real Reflector + mocked ExecutionContext)
npx jest api-extensions/examples/guard --runInBand
```

The spec in `permission.guard.spec.ts` demonstrates every branch: class-level
fallback, handler override, multi-permission AND semantics, the 401/403 paths,
and unprotected routes.

## Files

- `require-permission.decorator.ts` - `@RequirePermission` decorator and `PERMISSIONS_KEY` metadata key
- `permission.guard.ts` - the guard
- `guard-example.controller.ts` - class-level, method-level and multi-permission usage
- `permission.guard.spec.ts` - tests with a real `Reflector`, a mocked `Reflector`, and a mocked `ExecutionContext`

## See also

- `api-extensions/guards/` - production guards: `verified-email.guard.ts`,
  `feature-flag.guard.ts`, `ip-allowlist.guard.ts`, `resource-ownership.guard.ts`
- `api-extensions/docs/guards-and-authorization.md` - full guard/Reflector guide
