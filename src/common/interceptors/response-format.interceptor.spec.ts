import { CallHandler, ExecutionContext, HttpException } from '@nestjs/common';
import { firstValueFrom, of, throwError } from 'rxjs';
import { ResponseFormatInterceptor } from './response-format.interceptor';

interface MockRequest {
  headers: Record<string, unknown>;
  traceId?: string;
}

interface MockResponse {
  status: jest.Mock;
}

describe('ResponseFormatInterceptor', () => {
  let interceptor: ResponseFormatInterceptor;

  beforeEach(() => {
    interceptor = new ResponseFormatInterceptor();
  });

  function createContext(requestOverrides: Partial<MockRequest> = {}): {
    context: ExecutionContext;
    request: MockRequest;
    response: MockResponse;
  } {
    const request: MockRequest = {
      headers: {},
      ...requestOverrides,
    };
    const response: MockResponse = {
      status: jest.fn().mockReturnThis(),
    };
    const context = {
      switchToHttp: () => ({
        getRequest: () => request,
        getResponse: () => response,
      }),
    } as unknown as ExecutionContext;
    return { context, request, response };
  }

  function handlerWith(value: unknown): CallHandler {
    return { handle: () => of(value) };
  }

  function errorHandler(error: unknown): CallHandler {
    return { handle: () => throwError(() => error) };
  }

  function run(value: unknown, requestOverrides: Partial<MockRequest> = {}) {
    const { context, response } = createContext(requestOverrides);
    return {
      response,
      result: firstValueFrom(interceptor.intercept(context, handlerWith(value))),
    };
  }

  function runError(error: unknown, requestOverrides: Partial<MockRequest> = {}) {
    const { context, response } = createContext(requestOverrides);
    return {
      response,
      result: firstValueFrom(interceptor.intercept(context, errorHandler(error))),
    };
  }

  it('wraps a raw object in a success envelope', async () => {
    const { result } = run({ id: 1, name: 'test' });

    await expect(result).resolves.toEqual({
      success: true,
      data: { id: 1, name: 'test' },
      timestamp: expect.any(String),
    });
  });

  it('does not add a meta field for raw responses', async () => {
    const body = await run({ id: 1 }).result;

    expect(body).not.toHaveProperty('meta');
  });

  it.each([
    ['null', null],
    ['zero', 0],
    ['false', false],
    ['a string', 'text'],
    ['an array', [1, 2]],
  ])('wraps %s as the data payload', async (_label, value) => {
    const body = await run(value).result;

    expect(body).toEqual({
      success: true,
      data: value,
      timestamp: expect.any(String),
    });
  });

  it('uses an ISO timestamp', async () => {
    const body = await run({ id: 1 }).result;

    expect(new Date(body.timestamp).toISOString()).toBe(body.timestamp);
  });

  it('returns an existing success envelope unchanged', async () => {
    const payload = { success: true, data: { id: 1 }, custom: 'kept' };
    const { result } = run(payload);

    await expect(result).resolves.toBe(payload);
  });

  it('returns an existing failure envelope unchanged without double-wrapping', async () => {
    const payload = { success: false, statusCode: 400, message: 'nope' };
    const { result } = run(payload);

    await expect(result).resolves.toBe(payload);
  });

  it('unwraps a paginated payload and keeps complete pagination meta', async () => {
    const body = await run({
      data: [{ id: 1 }],
      meta: { page: 2, limit: 5, total: 23, totalPages: 5 },
    }).result;

    expect(body).toEqual({
      success: true,
      data: [{ id: 1 }],
      meta: { page: 2, limit: 5, total: 23, totalPages: 5 },
      timestamp: expect.any(String),
    });
  });

  it('applies pagination defaults to partial meta', async () => {
    const body = await run({ data: [], meta: { total: 23 } }).result;

    expect(body.meta).toEqual({ page: 1, limit: 10, total: 23, totalPages: 3 });
  });

  it('computes totalPages from total and limit when it is missing', async () => {
    const body = await run({ data: [], meta: { page: 3, limit: 20, total: 41 } }).result;

    expect(body.meta).toEqual({ page: 3, limit: 20, total: 41, totalPages: 3 });
  });

  it('replaces falsy pagination values with defaults', async () => {
    const body = await run({
      data: [],
      meta: { page: 0, limit: 0, total: 0, totalPages: 0 },
    }).result;

    expect(body.meta).toEqual({ page: 1, limit: 10, total: 0, totalPages: 0 });
  });

  it('keeps non-pagination meta as-is', async () => {
    const meta = { version: 2, note: 'custom' };
    const body = await run({ data: { id: 1 }, meta }).result;

    expect(body.meta).toBe(meta);
  });

  it('maps an HttpException string response to the error envelope', async () => {
    const { response, result } = runError(new HttpException('Bad request', 400));

    await expect(result).rejects.toEqual({
      success: false,
      statusCode: 400,
      code: 'BAD_REQUEST',
      message: 'Bad request',
      traceId: null,
      timestamp: expect.any(String),
    });
    expect(response.status).toHaveBeenCalledTimes(1);
    expect(response.status).toHaveBeenCalledWith(400);
  });

  it('exposes HttpException errors as details and the legacy errors alias', async () => {
    const errors = [{ field: 'email', message: 'invalid' }];
    const { result } = runError(new HttpException({ message: 'Validation failed', errors }, 422));

    await expect(result).rejects.toEqual({
      success: false,
      statusCode: 422,
      code: 'UNPROCESSABLE_ENTITY',
      message: 'Validation failed',
      details: errors,
      errors,
      traceId: null,
      timestamp: expect.any(String),
    });
  });

  it('falls back to details when an HttpException has no errors field', async () => {
    const details = { field: 'email' };
    const { result } = runError(new HttpException({ message: 'Invalid', details }, 400));

    await expect(result).rejects.toEqual(
      expect.objectContaining({ details, errors: details, message: 'Invalid' }),
    );
  });

  it('uses the default message when an HttpException response has no message', async () => {
    const { result } = runError(new HttpException({ error: 'Conflict' }, 409));

    await expect(result).rejects.toEqual(
      expect.objectContaining({
        statusCode: 409,
        code: 'CONFLICT',
        message: 'Internal Server Error',
      }),
    );
  });

  it('maps a plain Error to a 500 envelope using its message', async () => {
    const { response, result } = runError(new Error('boom'));

    await expect(result).rejects.toEqual({
      success: false,
      statusCode: 500,
      code: 'INTERNAL_ERROR',
      message: 'boom',
      traceId: null,
      timestamp: expect.any(String),
    });
    expect(response.status).toHaveBeenCalledWith(500);
  });

  it('uses the default message for a non-Error rejection', async () => {
    const { result } = runError('plain failure');

    await expect(result).rejects.toEqual(
      expect.objectContaining({
        statusCode: 500,
        code: 'INTERNAL_ERROR',
        message: 'Internal Server Error',
      }),
    );
  });

  it('uses an HTTP_<status> code for unmapped statuses', async () => {
    const { response, result } = runError(new HttpException('teapot', 418));

    await expect(result).rejects.toEqual(
      expect.objectContaining({ statusCode: 418, code: 'HTTP_418', message: 'teapot' }),
    );
    expect(response.status).toHaveBeenCalledWith(418);
  });

  it('prefers request.traceId over the x-trace-id header on errors', async () => {
    const { result } = runError(new Error('boom'), {
      traceId: 'trace-123',
      headers: { 'x-trace-id': 'header-trace' },
    });

    await expect(result).rejects.toEqual(expect.objectContaining({ traceId: 'trace-123' }));
  });

  it('extracts the trace id from the x-trace-id header on errors', async () => {
    const { result } = runError(new Error('boom'), {
      headers: { 'x-trace-id': 'header-trace' },
    });

    await expect(result).rejects.toEqual(expect.objectContaining({ traceId: 'header-trace' }));
  });

  it('emits a 500 envelope when success mapping throws', async () => {
    const { response, result } = run({ data: [], meta: null });

    await expect(result).rejects.toEqual(
      expect.objectContaining({
        success: false,
        statusCode: 500,
        code: 'INTERNAL_ERROR',
        message: expect.any(String),
        traceId: null,
        timestamp: expect.any(String),
      }),
    );
    expect(response.status).toHaveBeenCalledWith(500);
  });
});
