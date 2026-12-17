import { Request } from 'express';
import { I18nService, SupportedLanguage } from '../../i18n/i18n.service';

export interface AuthenticatedUserLanguageShape {
  languagePreference?: string | null;
}

export type FilterRequest = Request & {
  user?: AuthenticatedUserLanguageShape;
  authUser?: AuthenticatedUserLanguageShape;
  traceId?: string;
};

/**
 * Resolves the response language consistently across all exception filters.
 * Prefers authenticated user preference (`request.user` or `request.authUser`),
 * then `x-language` header override, then `accept-language`.
 */
export function resolveRequestLanguage(
  i18n: I18nService,
  request?: Partial<FilterRequest> | null,
): SupportedLanguage {
  const headers = request?.headers ?? {};
  const explicitOverride =
    typeof headers['x-language'] === 'string' ? (headers['x-language'] as string) : undefined;
  const fromHeader =
    typeof headers['accept-language'] === 'string'
      ? (headers['accept-language'] as string)
      : undefined;

  return i18n.resolveLanguage({
    userPreference:
      request?.user?.languagePreference ??
      request?.authUser?.languagePreference ??
      explicitOverride ??
      null,
    acceptLanguageHeader: fromHeader,
  });
}

/**
 * Translates dotted i18n message keys (e.g. `auth.invalid_credentials`) while
 * leaving plain human-readable messages untouched.
 */
export function translateLabelIfKey(
  i18n: I18nService,
  label: string,
  language: SupportedLanguage,
): string {
  if (/^[a-z]+(\.[a-z_]+)+$/i.test(label) && label !== language) {
    const resolved = i18n.tFor(label, language);
    if (resolved !== label) {
      return resolved;
    }
  }
  return label;
}

/**
 * Returns the error stack trace strictly in `development` mode so production
 * and test responses never leak internal stack frames.
 */
export function devOnlyStack(exception: unknown): string | undefined {
  if (process.env.NODE_ENV === 'development' && exception instanceof Error) {
    return exception.stack;
  }
  return undefined;
}

/**
 * Normalizes the request URL path for the canonical error envelope.
 */
export function resolveRequestPath(request?: Partial<FilterRequest> | null): string {
  return typeof request?.url === 'string' && request.url.length > 0 ? request.url : '/';
}
