import { ArgumentsHost, BadRequestException, Logger } from '@nestjs/common';
import { ValidationExceptionFilter } from './validation-exception.filter';
import { I18nService, SupportedLanguage } from '../../i18n/i18n.service';

interface MockRequest {
  url: string;
  headers: Record<string, unknown>;
  user?: { languagePreference?: string | null };
  authUser?: { languagePreference?: string | null };
  traceId?: string;
}

interface MockResponse {
  status: jest.Mock;
  json: jest.Mock;
}

const catalogues: Record<SupportedLanguage, Record<string, string>> = {
  en: {
    'common.validation_failed': 'Validation failed',
    'http.400': 'The request was malformed or invalid.',
    'auth.invalid_token': 'Invalid token provided',
  },
  es: {
    'common.validation_failed': 'Error de validación',
    'http.400': 'La solicitud está mal formada o es inválida.',
    'auth.invalid_token': 'Token inválido',
  },
};

describe('ValidationExceptionFilter', () => {
  let filter: ValidationExceptionFilter;
  let i18n: { resolveLanguage: jest.Mock; tFor: jest.Mock };
  let loggerSpy: jest.SpyInstance;
  let originalNodeEnv: string | undefined;

  beforeEach(() => {
    originalNodeEnv = process.env.NODE_ENV;
    process.env.NODE_ENV = 'test';
    i18n = {
      resolveLanguage: jest.fn(
        (input: {
          userPreference?: string | null;
          acceptLanguageHeader?: string | null;
        }): SupportedLanguage =>
          (input.userPreference ?? '').toLowerCase().startsWith('es') ||
          (input.acceptLanguageHeader ?? '').toLowerCase().includes('es')
            ? 'es'
            : 'en',
      ),
      tFor: jest.fn(
        (key: string, language: SupportedLanguage) => catalogues[language]?.[key] ?? key,
      ),
    };
    filter = new ValidationExceptionFilter(i18n as unknown as I18nService);
    loggerSpy = jest.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);
  });

  afterEach(() => {
    loggerSpy.mockRestore();
    if (originalNodeEnv === undefined) {
      delete process.env.NODE_ENV;
    } else {
      process.env.NODE_ENV = originalNodeEnv;
    }
    jest.clearAllMocks();
  });

  function createHost(requestOverrides: Partial<MockRequest> = {}) {
    const request: MockRequest = {
      url: '/api/v2/auth/register',
      headers: {},
      ...requestOverrides,
    };
    const response: MockResponse = {
      status: jest.fn().mockReturnThis(),
      json: jest.fn().mockReturnThis(),
    };
    const host = {
      switchToHttp: () => ({
        getRequest: () => request,
        getResponse: () => response,
      }),
    } as unknown as ArgumentsHost;
    return { host, response };
  }

  function lastBody(response: MockResponse): Record<string, any> {
    const calls = response.json.mock.calls as unknown[][];
    return calls[calls.length - 1]?.[0] as Record<string, any>;
  }

  it('formats array validation messages into canonical VALIDATION_ERROR envelope with legacy errors alias', () => {
    const { host, response } = createHost({ traceId: 'trace-val-1' });
    const exception = new BadRequestException([
      'email must be a valid email',
      'password must be longer than or equal to 8 characters',
    ]);

    filter.catch(exception, host);

    expect(response.status).toHaveBeenCalledWith(400);
    const body = lastBody(response);
    expect(body).toEqual({
      success: false,
      statusCode: 400,
      code: 'VALIDATION_ERROR',
      message: 'Validation failed',
      details: [
        {
          field: 'email',
          message: 'email must be a valid email',
          code: 'IS_EMAIL',
          constraints: { is_email: 'email must be a valid email' },
        },
        {
          field: 'password',
          message: 'password must be longer than or equal to 8 characters',
          code: 'MIN_LENGTH',
          constraints: { min_length: 'password must be longer than or equal to 8 characters' },
        },
      ],
      errors: expect.any(Array),
      traceId: 'trace-val-1',
      timestamp: expect.any(String),
      path: '/api/v2/auth/register',
      language: 'en',
    });
    expect(body.errors).toEqual(body.details);
  });

  it('preserves structured details/errors and localized message for non-array BadRequestException', () => {
    const { host, response } = createHost({ authUser: { languagePreference: 'es' } });
    const details = { reason: 'expired' };
    const exception = new BadRequestException({
      message: 'auth.invalid_token',
      details,
    });

    filter.catch(exception, host);

    expect(response.status).toHaveBeenCalledWith(400);
    expect(lastBody(response)).toEqual({
      success: false,
      statusCode: 400,
      code: 'BAD_REQUEST',
      message: 'Token inválido',
      details,
      errors: details,
      traceId: null,
      timestamp: expect.any(String),
      path: '/api/v2/auth/register',
      language: 'es',
    });
  });

  it('includes stack trace only in development mode', () => {
    process.env.NODE_ENV = 'development';
    const { host, response } = createHost();
    const exception = new BadRequestException('Invalid input');
    exception.stack = 'BAD-REQ-STACK';

    filter.catch(exception, host);

    expect(lastBody(response).stack).toBe('BAD-REQ-STACK');
  });
});
