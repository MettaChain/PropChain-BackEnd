import { ArgumentsHost, HttpException, Logger } from '@nestjs/common';
import { AllExceptionsFilter } from './all-exceptions.filter';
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
    'common.unexpected_error': 'An unexpected error occurred',
    'common.internal_server_error': 'Internal server error',
    'http.404': 'The requested resource was not found.',
    'users.not_found': 'User not found',
  },
  es: {
    'common.unexpected_error': 'Ocurrió un error inesperado',
    'common.internal_server_error': 'Error interno del servidor',
    'http.404': 'No se encontró el recurso solicitado.',
    'users.not_found': 'Usuario no encontrado',
  },
};

describe('AllExceptionsFilter', () => {
  let filter: AllExceptionsFilter;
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
    filter = new AllExceptionsFilter(i18n as unknown as I18nService);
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
      url: '/api/v2/test',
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

  it('wraps uncaught Error instances in the canonical 500 error envelope', () => {
    const { host, response } = createHost({ traceId: 'trace-500' });

    filter.catch(new Error('Database socket closed'), host);

    expect(response.status).toHaveBeenCalledWith(500);
    expect(lastBody(response)).toEqual({
      success: false,
      statusCode: 500,
      code: 'INTERNAL_ERROR',
      message: 'Database socket closed',
      traceId: 'trace-500',
      timestamp: expect.any(String),
      path: '/api/v2/test',
      language: 'en',
    });
  });

  it('redacts raw Error messages in production to prevent internal leakage', () => {
    process.env.NODE_ENV = 'production';
    const { host, response } = createHost();

    filter.catch(new Error('SELECT * FROM users failed'), host);

    expect(response.status).toHaveBeenCalledWith(500);
    expect(lastBody(response).message).toBe('Internal server error');
    expect(lastBody(response)).not.toHaveProperty('stack');
  });

  it('includes stack trace only in development mode', () => {
    process.env.NODE_ENV = 'development';
    const { host, response } = createHost();
    const err = new Error('boom');
    err.stack = 'DEV-STACK';

    filter.catch(err, host);

    expect(lastBody(response).stack).toBe('DEV-STACK');
  });

  it('preserves status, code, and details when an HttpException reaches AllExceptionsFilter', () => {
    const { host, response } = createHost({ authUser: { languagePreference: 'es' } });
    const details = [{ field: 'id', message: 'invalid' }];

    filter.catch(new HttpException({ message: 'users.not_found', details }, 404), host);

    expect(response.status).toHaveBeenCalledWith(404);
    expect(lastBody(response)).toEqual({
      success: false,
      statusCode: 404,
      code: 'NOT_FOUND',
      message: 'Usuario no encontrado',
      details,
      errors: details,
      traceId: null,
      timestamp: expect.any(String),
      path: '/api/v2/test',
      language: 'es',
    });
  });

  it('preserves pre-formatted interceptor error envelopes without turning them into 500', () => {
    const { host, response } = createHost({ traceId: 'trace-pre' });

    filter.catch(
      {
        success: false,
        statusCode: 403,
        code: 'FORBIDDEN',
        message: 'Insufficient permissions',
        details: { role: 'USER' },
      },
      host,
    );

    expect(response.status).toHaveBeenCalledWith(403);
    expect(lastBody(response)).toEqual({
      success: false,
      statusCode: 403,
      code: 'FORBIDDEN',
      message: 'Insufficient permissions',
      details: { role: 'USER' },
      errors: { role: 'USER' },
      traceId: 'trace-pre',
      timestamp: expect.any(String),
      path: '/api/v2/test',
      language: 'en',
    });
  });
});
