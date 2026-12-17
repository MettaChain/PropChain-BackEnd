import { ArgumentsHost, HttpException, Logger } from '@nestjs/common';
import { HttpExceptionFilter } from './http-exception.filter';
import { I18nService, SupportedLanguage } from '../../i18n/i18n.service';

interface MockRequest {
  url: string;
  headers: Record<string, unknown>;
  user?: { languagePreference?: string | null };
  traceId?: string;
}

interface MockResponse {
  status: jest.Mock;
  json: jest.Mock;
}

const catalogues: Record<SupportedLanguage, Record<string, string>> = {
  en: {
    'http.400': 'The request was malformed or invalid.',
    'http.401': 'Authentication required.',
    'http.404': 'The requested resource was not found.',
    'http.409': 'The request conflicts with the current state of the resource.',
    'http.422': 'The submitted data failed validation.',
    'http.429': 'Too many requests. Please slow down.',
    'auth.invalid_credentials': 'Invalid email or password',
    'users.not_found': 'User not found',
  },
  es: {
    'http.400': 'La solicitud está mal formada o es inválida.',
    'http.404': 'No se encontró el recurso solicitado.',
    'auth.invalid_credentials': 'Correo o contraseña inválidos',
    'users.not_found': 'Usuario no encontrado',
  },
};

describe('HttpExceptionFilter', () => {
  let filter: HttpExceptionFilter;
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
        }): SupportedLanguage => {
          const preference = (input.userPreference ?? '').toLowerCase();
          if (preference.startsWith('es')) {
            return 'es';
          }
          if (preference.startsWith('en')) {
            return 'en';
          }
          return (input.acceptLanguageHeader ?? '').toLowerCase().includes('es') ? 'es' : 'en';
        },
      ),
      tFor: jest.fn(
        (key: string, language: SupportedLanguage) => catalogues[language]?.[key] ?? key,
      ),
    };
    filter = new HttpExceptionFilter(i18n as unknown as I18nService);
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

  function createHost(requestOverrides: Partial<MockRequest> = {}): {
    host: ArgumentsHost;
    request: MockRequest;
    response: MockResponse;
  } {
    const request: MockRequest = {
      url: '/api/test',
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
    return { host, request, response };
  }

  function lastBody(response: MockResponse): Record<string, any> {
    const calls = response.json.mock.calls as unknown[][];
    return calls[calls.length - 1]?.[0] as Record<string, any>;
  }

  it('wraps a string exception response in the canonical error envelope', () => {
    const { host, response } = createHost();
    const exception = new HttpException('Something went wrong', 400);

    filter.catch(exception, host);

    expect(response.status).toHaveBeenCalledTimes(1);
    expect(response.status).toHaveBeenCalledWith(400);
    expect(response.json).toHaveBeenCalledTimes(1);
    expect(lastBody(response)).toEqual({
      success: false,
      statusCode: 400,
      code: 'BAD_REQUEST',
      message: 'Something went wrong',
      traceId: null,
      timestamp: expect.any(String),
      path: '/api/test',
      language: 'en',
    });
    expect(i18n.resolveLanguage).toHaveBeenCalledWith({
      userPreference: null,
      acceptLanguageHeader: undefined,
    });
    expect(i18n.tFor).toHaveBeenCalledWith('http.400', 'en');
  });

  it('preserves structured errors as details and as the legacy errors alias', () => {
    const { host, response } = createHost();
    const errors = [{ field: 'email', message: 'must be an email' }];

    filter.catch(new HttpException({ message: 'Validation failed', errors }, 422), host);

    const body = lastBody(response);
    expect(body.statusCode).toBe(422);
    expect(body.code).toBe('UNPROCESSABLE_ENTITY');
    expect(body.message).toBe('Validation failed');
    expect(body.details).toEqual(errors);
    expect(body.errors).toEqual(errors);
    expect(body).not.toHaveProperty('stack');
    expect(i18n.tFor).toHaveBeenCalledWith('http.422', 'en');
  });

  it('uses the translated status fallback when the exception response has no message', () => {
    const { host, response } = createHost();

    filter.catch(new HttpException({ error: 'Not Found', statusCode: 404 }, 404), host);

    const body = lastBody(response);
    expect(body.message).toBe('The requested resource was not found.');
    expect(body.code).toBe('NOT_FOUND');
    expect(body).not.toHaveProperty('details');
    expect(body).not.toHaveProperty('errors');
    expect(i18n.tFor).toHaveBeenCalledWith('http.404', 'en');
  });

  it('translates dotted message labels and joins array messages', () => {
    const { host, response } = createHost();

    filter.catch(
      new HttpException({ message: ['auth.invalid_credentials', 'users.not_found'] }, 401),
      host,
    );

    expect(lastBody(response).message).toBe('Invalid email or password; User not found');
    expect(i18n.tFor).toHaveBeenCalledWith('auth.invalid_credentials', 'en');
    expect(i18n.tFor).toHaveBeenCalledWith('users.not_found', 'en');
  });

  it('translates a dotted string exception response', () => {
    const { host, response } = createHost();

    filter.catch(new HttpException('auth.invalid_credentials', 401), host);

    expect(lastBody(response).message).toBe('Invalid email or password');
  });

  it('keeps an unknown dotted label unchanged', () => {
    const { host, response } = createHost();

    filter.catch(new HttpException('mystery.untranslated', 400), host);

    expect(lastBody(response).message).toBe('mystery.untranslated');
    expect(i18n.tFor).toHaveBeenCalledWith('mystery.untranslated', 'en');
  });

  it('stringifies a non-string message value', () => {
    const { host, response } = createHost();

    filter.catch(new HttpException({ message: 123 }, 400), host);

    expect(lastBody(response).message).toBe('123');
  });

  it('prefers the authenticated user language preference over language headers', () => {
    const { host, response } = createHost({
      user: { languagePreference: 'es' },
      headers: { 'x-language': 'en', 'accept-language': 'en-US' },
    });

    filter.catch(new HttpException('auth.invalid_credentials', 400), host);

    expect(i18n.resolveLanguage).toHaveBeenCalledWith({
      userPreference: 'es',
      acceptLanguageHeader: 'en-US',
    });
    expect(lastBody(response).language).toBe('es');
    expect(lastBody(response).message).toBe('Correo o contraseña inválidos');
  });

  it('uses x-language as the user preference when no user preference is set', () => {
    const { host } = createHost({
      user: { languagePreference: null },
      headers: { 'x-language': 'es', 'accept-language': 'en-US' },
    });

    filter.catch(new HttpException('boom', 400), host);

    expect(i18n.resolveLanguage).toHaveBeenCalledWith({
      userPreference: 'es',
      acceptLanguageHeader: 'en-US',
    });
  });

  it('passes accept-language through when there is no user or x-language', () => {
    const { host } = createHost({ headers: { 'accept-language': 'es-ES,es;q=0.9' } });

    filter.catch(new HttpException('boom', 400), host);

    expect(i18n.resolveLanguage).toHaveBeenCalledWith({
      userPreference: null,
      acceptLanguageHeader: 'es-ES,es;q=0.9',
    });
  });

  it('ignores non-string language headers', () => {
    const { host } = createHost({
      headers: { 'x-language': ['es'], 'accept-language': ['en'] },
    });

    filter.catch(new HttpException('boom', 400), host);

    expect(i18n.resolveLanguage).toHaveBeenCalledWith({
      userPreference: null,
      acceptLanguageHeader: undefined,
    });
  });

  it('prefers request.traceId over the x-trace-id header', () => {
    const { host, response } = createHost({
      traceId: 'trace-123',
      headers: { 'x-trace-id': 'header-trace' },
    });

    filter.catch(new HttpException('boom', 500), host);

    expect(lastBody(response).traceId).toBe('trace-123');
  });

  it('extracts the trace id from the x-trace-id header when no traceId is attached', () => {
    const { host, response } = createHost({ headers: { 'x-trace-id': 'header-trace' } });

    filter.catch(new HttpException('boom', 500), host);

    expect(lastBody(response).traceId).toBe('header-trace');
  });

  it('takes the first value of an array x-trace-id header', () => {
    const { host, response } = createHost({ headers: { 'x-trace-id': ['first', 'second'] } });

    filter.catch(new HttpException('boom', 500), host);

    expect(lastBody(response).traceId).toBe('first');
  });

  it('reports a null traceId when no trace information is available', () => {
    const { host, response } = createHost();

    filter.catch(new HttpException('boom', 500), host);

    expect(lastBody(response).traceId).toBeNull();
  });

  it('uses an HTTP_<status> code for statuses without a stable code', () => {
    const { host, response } = createHost();

    filter.catch(new HttpException('teapot', 418), host);

    expect(lastBody(response).code).toBe('HTTP_418');
    expect(lastBody(response).statusCode).toBe(418);
  });

  it('includes the stack trace only in development', () => {
    const { host, response } = createHost();
    const exception = new HttpException('boom', 500);
    exception.stack = 'STACK-TRACE';
    process.env.NODE_ENV = 'development';

    filter.catch(exception, host);

    expect(lastBody(response).stack).toBe('STACK-TRACE');
  });

  it('omits the stack trace outside development', () => {
    const { host, response } = createHost();
    const exception = new HttpException('boom', 500);
    exception.stack = 'STACK-TRACE';

    filter.catch(exception, host);

    expect(lastBody(response)).not.toHaveProperty('stack');
  });

  it('logs the status, message, path and stack', () => {
    const { host } = createHost();
    const exception = new HttpException('boom', 500);
    exception.stack = 'STACK-TRACE';

    filter.catch(exception, host);

    expect(loggerSpy).toHaveBeenCalledWith(
      'HTTP Exception: 500 - boom - /api/test - Stack: STACK-TRACE',
    );
  });
});
