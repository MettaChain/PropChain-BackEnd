import { ValidationError, ValidationPipe, ValidationPipeOptions } from '@nestjs/common';

/**
 * Issue #1718 – Hardened global request validation options.
 *
 * Security & operational impact:
 * - `whitelist: true` strips any property that lacks a `class-validator` decorator.
 * - `forbidNonWhitelisted: true` rejects requests containing unexpected/unknown
 *   fields with HTTP 400, preventing mass-assignment and parameter-pollution attacks.
 * - `forbidUnknownValues: true` prevents validation bypasses when non-DTO or
 *   malformed values (including prototype-polluted payloads) are supplied.
 * - `validationError: { target: false, value: false }` prevents submitted request
 *   values (such as passwords, tokens, or PII) from being attached to `ValidationError`
 *   instances that could be logged or serialized.
 *
 * Backward compatibility:
 * - Preserves `whitelist`, `transform`, and `forbidNonWhitelisted` behavior already
 *   configured in `src/main.ts`.
 * - Intentionally omits `transformOptions.enableImplicitConversion` so explicit
 *   `@Transform` / `@Type` decorators remain authoritative and strict type checks
 *   do not silently coerce invalid JSON types (e.g. `"false"` -> `true`).
 */
export const STRICT_VALIDATION_PIPE_OPTIONS: Readonly<ValidationPipeOptions> = Object.freeze({
  whitelist: true,
  forbidNonWhitelisted: true,
  forbidUnknownValues: true,
  transform: true,
  validationError: {
    target: false,
    value: false,
  },
});

/**
 * Recursively flattens `class-validator` `ValidationError` trees into human-readable
 * constraint messages.
 *
 * Top-level messages are returned verbatim to remain backward compatible with
 * `ValidationExceptionFilter` and i18n message lookups. Nested DTO violations
 * (from `@ValidateNested()`) are prefixed with their parent property path so they
 * are never dropped silently.
 */
export function flattenValidationErrors(
  errors: readonly ValidationError[] | undefined,
  parentPath = '',
): string[] {
  if (!errors || errors.length === 0) {
    return [];
  }

  const messages: string[] = [];

  for (const error of errors) {
    const currentPath = parentPath ? `${parentPath}.${error.property}` : error.property;

    if (error.constraints) {
      for (const constraintMessage of Object.values(error.constraints)) {
        if (parentPath) {
          const alreadyPrefixed =
            constraintMessage.startsWith(`${currentPath} `) ||
            constraintMessage.startsWith(`${parentPath}.`);
          messages.push(
            alreadyPrefixed ? constraintMessage : `${parentPath}.${constraintMessage}`,
          );
        } else {
          messages.push(constraintMessage);
        }
      }
    }

    if (error.children && error.children.length > 0) {
      messages.push(...flattenValidationErrors(error.children, currentPath));
    }
  }

  return messages;
}

/**
 * Builds a `ValidationPipe` pre-configured with `STRICT_VALIDATION_PIPE_OPTIONS`.
 * Callers may pass safe overrides such as a custom `exceptionFactory`.
 */
export function createStrictValidationPipe(
  overrides: Partial<ValidationPipeOptions> = {},
): ValidationPipe {
  return new ValidationPipe({
    ...STRICT_VALIDATION_PIPE_OPTIONS,
    ...overrides,
    validationError: {
      ...STRICT_VALIDATION_PIPE_OPTIONS.validationError,
      ...overrides.validationError,
    },
  });
}
