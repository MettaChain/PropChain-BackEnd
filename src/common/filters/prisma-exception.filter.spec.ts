jest.mock('@prisma/client', () => {
  class PrismaClientKnownRequestError extends Error {
    code: string;
    meta?: Record<string, unknown>;
    clientVersion: string;

    constructor(
      message: string,
      options: { code: string; clientVersion: string; meta?: Record<string, unknown> },
    ) {
      super(message);
      this.name = 'PrismaClientKnownRequestError';
      this.code = options.code;
      this.meta = options.meta;
      this.clientVersion = options.clientVersion;
    }
  }

  return { Prisma: { PrismaClientKnownRequestError } };
});

import { ArgumentsHost, HttpStatus, Logger } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { PrismaExceptionFilter } from './prisma-exception.filter';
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
    'prisma.P2000': 'One of the supplied values is too long.',
    'prisma.P2002': 'A record with that value already exists.',
    'prisma.P2003': 'This action references a record that does not exist.',
    'prisma.P2011': 'A required field was missing.',
    'prisma.P2014': 'This action violates an existing relation.',
    'prisma.P2025': 'The record could not be found.',
    'users.email_taken': 'Email is already in use',
    'common.internal_server_error': 'Internal server error',
  },
  es: {
    'prisma.P2000': 'Uno de los valores proporcionados es demasiado largo.',
    'prisma.P2002': 'Ya existe un registro con ese valor.',
    'prisma.P2003': 'Esta acción referencia un registro que no existe.',
    'prisma.P2011': 'Falta un campo obligatorio.',
    'prisma.P2014': 'Esta acción viola una relación existente.',
    'prisma.P2025': 'No se pudo encontrar el registro.',
    'users.email_taken': 'Este correo ya está en uso',
    'common.internal_server_error': 'Error interno del servidor',
  },
};

function prismaError(
  code: string,
  meta?: Record<string, unknown>,
): Prisma.PrismaClientKnownRequestError {
  return new Prisma.PrismaClientKnownRequestError(`Prisma error ${code}`, {
    code,
    clientVersion: '6.19.2',
    meta,
  });
}

describe('PrismaExceptionFilter', () => {
  let filter: PrismaExceptionFilter;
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
        (key: string, language: SupportedLanguage, params?: Record<string, unknown>): string => {
          const template = catalogues[language]?.[key] ?? catalogues.en[key] ?? key;
          if (!params) {
            return template;
          }
          return template.replace(/\{(\w+)\}/g, (match, name: string) =>
            params[name] === undefined ? match : String(params[name]),
          );
        },
      ),
    };
    filter = new PrismaExceptionFilter(i18n as unknown as I18nService);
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
      url: '/api/users',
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

  it('maps P2002 to 409 with field-specific errors', () => {
    const { host, response } = createHost();

    filter.catch(prismaError('P2002', { target: ['email'] }), host);

    expect(response.status).toHaveBeenCalledWith(HttpStatus.CONFLICT);
    const body = lastBody(response);
    expect(body).toEqual({
      success: false,
      statusCode: 409,
      code: 'CONFLICT',
      message: 'A record with that value already exists.',
      details: { email: 'Email is already in use' },
      traceId: null,
      timestamp: expect.any(String),
      path: '/api/users',
      language: 'en',
      errors: { email: 'Email is already in use' },
    });
    expect(i18n.tFor).toHaveBeenCalledWith('prisma.P2002', 'en', { field: 'email' });
    expect(i18n.tFor).toHaveBeenCalledWith('users.email_taken', 'en');
  });

  it('joins multiple P2002 target fields into a single label and error key', () => {
    const { host, response } = createHost();

    filter.catch(prismaError('P2002', { target: ['tenantId', 'email'] }), host);

    expect(i18n.tFor).toHaveBeenCalledWith('prisma.P2002', 'en', { field: 'tenantId, email' });
    expect(lastBody(response).details).toEqual({ 'tenantId, email': 'Email is already in use' });
  });

  it('falls back to the field label when P2002 has no target metadata', () => {
    const { host, response } = createHost();

    filter.catch(prismaError('P2002'), host);

    expect(i18n.tFor).toHaveBeenCalledWith('prisma.P2002', 'en', { field: 'field' });
    expect(lastBody(response).details).toEqual({ field: 'Email is already in use' });
  });

  it('falls back to the field label when P2002 target is empty', () => {
    const { host, response } = createHost();

    filter.catch(prismaError('P2002', { target: [] }), host);

    expect(i18n.tFor).toHaveBeenCalledWith('prisma.P2002', 'en', { field: 'field' });
    expect(lastBody(response).details).toEqual({ field: 'Email is already in use' });
  });

  it('maps P2025 to 404 without leaking details', () => {
    const { host, response } = createHost();

    filter.catch(prismaError('P2025'), host);

    expect(response.status).toHaveBeenCalledWith(HttpStatus.NOT_FOUND);
    const body = lastBody(response);
    expect(body.statusCode).toBe(404);
    expect(body.code).toBe('NOT_FOUND');
    expect(body.message).toBe('The record could not be found.');
    expect(body).not.toHaveProperty('details');
    expect(body).not.toHaveProperty('errors');
    expect(i18n.tFor).toHaveBeenCalledWith('prisma.P2025', 'en');
  });

  it('maps P2003 to a safe 400 response', () => {
    const { host, response } = createHost();

    filter.catch(prismaError('P2003'), host);

    expect(response.status).toHaveBeenCalledWith(HttpStatus.BAD_REQUEST);
    expect(lastBody(response)).toEqual(
      expect.objectContaining({
        statusCode: 400,
        code: 'BAD_REQUEST',
        message: 'This action references a record that does not exist.',
      }),
    );
  });

  it('maps P2014 to a safe 400 response', () => {
    const { host, response } = createHost();

    filter.catch(prismaError('P2014'), host);

    expect(response.status).toHaveBeenCalledWith(HttpStatus.BAD_REQUEST);
    expect(lastBody(response).message).toBe('This action violates an existing relation.');
  });

  it('maps P2000 to a safe 400 response', () => {
    const { host, response } = createHost();

    filter.catch(prismaError('P2000'), host);

    expect(response.status).toHaveBeenCalledWith(HttpStatus.BAD_REQUEST);
    expect(lastBody(response).message).toBe('One of the supplied values is too long.');
  });

  it('maps P2011 to a safe 400 response', () => {
    const { host, response } = createHost();

    filter.catch(prismaError('P2011'), host);

    expect(response.status).toHaveBeenCalledWith(HttpStatus.BAD_REQUEST);
    expect(lastBody(response).message).toBe('A required field was missing.');
  });

  it('maps an unhandled Prisma code to a generic 500 response', () => {
    const { host, response } = createHost();
    const exception = prismaError('P9999');

    filter.catch(exception, host);

    expect(response.status).toHaveBeenCalledWith(HttpStatus.INTERNAL_SERVER_ERROR);
    const body = lastBody(response);
    expect(body.statusCode).toBe(500);
    expect(body.code).toBe('INTERNAL_ERROR');
    expect(body.message).toBe('Internal server error');
    expect(body).not.toHaveProperty('details');
    expect(i18n.tFor).toHaveBeenCalledWith('common.internal_server_error', 'en');
    expect(loggerSpy).toHaveBeenCalledWith(
      expect.stringContaining('"prismaCode":"P9999"'),
    );
  });

  it('localises mapped messages using the authenticated user preference', () => {
    const { host, response } = createHost({ user: { languagePreference: 'es' } });

    filter.catch(prismaError('P2025'), host);

    expect(i18n.resolveLanguage).toHaveBeenCalledWith({
      userPreference: 'es',
      acceptLanguageHeader: undefined,
    });
    expect(lastBody(response).language).toBe('es');
    expect(lastBody(response).message).toBe('No se pudo encontrar el registro.');
  });

  it('uses x-language when the user has no preference', () => {
    const { host } = createHost({
      user: { languagePreference: null },
      headers: { 'x-language': 'es', 'accept-language': 'en-US' },
    });

    filter.catch(prismaError('P2025'), host);

    expect(i18n.resolveLanguage).toHaveBeenCalledWith({
      userPreference: 'es',
      acceptLanguageHeader: 'en-US',
    });
  });

  it('passes accept-language through when no user or x-language is present', () => {
    const { host } = createHost({ headers: { 'accept-language': 'es-ES,es;q=0.9' } });

    filter.catch(prismaError('P2025'), host);

    expect(i18n.resolveLanguage).toHaveBeenCalledWith({
      userPreference: null,
      acceptLanguageHeader: 'es-ES,es;q=0.9',
    });
  });

  it('ignores non-string language headers', () => {
    const { host } = createHost({
      headers: { 'x-language': ['es'], 'accept-language': ['en'] },
    });

    filter.catch(prismaError('P2025'), host);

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

    filter.catch(prismaError('P2025'), host);

    expect(lastBody(response).traceId).toBe('trace-123');
  });

  it('extracts the trace id from the x-trace-id header', () => {
    const { host, response } = createHost({ headers: { 'x-trace-id': 'header-trace' } });

    filter.catch(prismaError('P2025'), host);

    expect(lastBody(response).traceId).toBe('header-trace');
  });

  it('takes the first value of an array x-trace-id header', () => {
    const { host, response } = createHost({ headers: { 'x-trace-id': ['first', 'second'] } });

    filter.catch(prismaError('P2025'), host);

    expect(lastBody(response).traceId).toBe('first');
  });

  it('includes the prisma code and stack only in development', () => {
    const { host, response } = createHost();
    const exception = prismaError('P2002', { target: ['email'] });
    exception.stack = 'STACK-TRACE';
    process.env.NODE_ENV = 'development';

    filter.catch(exception, host);

    const body = lastBody(response);
    expect(body.prismaCode).toBe('P2002');
    expect(body.stack).toBe('STACK-TRACE');
  });

  it('omits the prisma code and stack outside development', () => {
    const { host, response } = createHost();
    const exception = prismaError('P2002', { target: ['email'] });
    exception.stack = 'STACK-TRACE';

    filter.catch(exception, host);

    const body = lastBody(response);
    expect(body).not.toHaveProperty('prismaCode');
    expect(body).not.toHaveProperty('stack');
  });

  it('logs the prisma code, mapped message, path and stack', () => {
    const { host } = createHost();
    const exception = prismaError('P2002', { target: ['email'] });
    exception.stack = 'STACK-TRACE';

    filter.catch(exception, host);

    const logged = loggerSpy.mock.calls[0]?.[0] as string;
    expect(logged).toContain('Prisma Exception:');
    expect(logged).toContain('"prismaCode":"P2002"');
    expect(logged).toContain('"target":"email"');
    expect(logged).toContain('"requestId":"unknown"');
    expect(logged).not.toContain('STACK-TRACE');
    expect(logged).not.toContain('A record with that value already exists.');
  });
});
