jest.mock('uuid', () => ({ v4: jest.fn(() => 'generated-uuid') }));

import { NextFunction, Request, Response } from 'express';
import { v4 as uuidv4 } from 'uuid';
import {
  getCurrentRequestId,
  REQUEST_ID_HEADER,
  requestIdStorage,
  RequestIdMiddleware,
} from './request-id.middleware';

interface MockResponse {
  setHeader: jest.Mock;
}

function createResponse(): MockResponse {
  return { setHeader: jest.fn().mockReturnThis() };
}

function createRequest(headers: Record<string, unknown> = {}): Request {
  return { headers } as unknown as Request;
}

function toNext(callback: () => void): NextFunction {
  return callback as unknown as NextFunction;
}

describe('RequestIdMiddleware', () => {
  let middleware: RequestIdMiddleware;

  beforeEach(() => {
    middleware = new RequestIdMiddleware();
    (uuidv4 as jest.Mock).mockClear();
  });

  it('exposes the canonical response header name', () => {
    expect(REQUEST_ID_HEADER).toBe('X-Request-Id');
  });

  it('propagates an incoming request id and sets it on the response', () => {
    const response = createResponse();
    let idDuringNext: string | undefined;
    const next = toNext(() => {
      idDuringNext = getCurrentRequestId();
    });

    middleware.use(
      createRequest({ 'x-request-id': 'incoming-123' }),
      response as unknown as Response,
      next,
    );

    expect(next).toHaveBeenCalledTimes(1);
    expect(idDuringNext).toBe('incoming-123');
    expect(response.setHeader).toHaveBeenCalledWith('X-Request-Id', 'incoming-123');
    expect(uuidv4).not.toHaveBeenCalled();
  });

  it('generates a request id when the header is absent', () => {
    const response = createResponse();
    let idDuringNext: string | undefined;
    const next = toNext(() => {
      idDuringNext = getCurrentRequestId();
    });

    middleware.use(createRequest(), response as unknown as Response, next);

    expect(uuidv4).toHaveBeenCalledTimes(1);
    expect(idDuringNext).toBe('generated-uuid');
    expect(response.setHeader).toHaveBeenCalledWith('X-Request-Id', 'generated-uuid');
  });

  it('generates a request id when the header is an empty string', () => {
    const response = createResponse();
    let idDuringNext: string | undefined;
    const next = toNext(() => {
      idDuringNext = getCurrentRequestId();
    });

    middleware.use(createRequest({ 'x-request-id': '' }), response as unknown as Response, next);

    expect(uuidv4).toHaveBeenCalledTimes(1);
    expect(idDuringNext).toBe('generated-uuid');
    expect(response.setHeader).toHaveBeenCalledWith('X-Request-Id', 'generated-uuid');
  });

  it('sets the response header before calling next', () => {
    const response = createResponse();
    const order: string[] = [];
    response.setHeader.mockImplementation(() => {
      order.push('header');
      return response;
    });
    const next = toNext(() => {
      order.push('next');
    });

    middleware.use(
      createRequest({ 'x-request-id': 'incoming-123' }),
      response as unknown as Response,
      next,
    );

    expect(order).toEqual(['header', 'next']);
  });

  it('stores the request id in a Map for the duration of next', () => {
    const response = createResponse();
    let store: Map<string, string> | undefined;
    const next = toNext(() => {
      store = requestIdStorage.getStore();
    });

    middleware.use(
      createRequest({ 'x-request-id': 'incoming-123' }),
      response as unknown as Response,
      next,
    );

    expect(store).toBeInstanceOf(Map);
    expect(store?.get('requestId')).toBe('incoming-123');
  });

  it('keeps request id contexts isolated between nested calls', () => {
    const outerResponse = createResponse();
    const innerResponse = createResponse();
    let outerDuringNext: string | undefined;
    let innerDuringNext: string | undefined;
    let outerAfterInner: string | undefined;
    let innerNextCalled = false;

    const innerNext = toNext(() => {
      innerDuringNext = getCurrentRequestId();
      innerNextCalled = true;
    });
    const outerNext = toNext(() => {
      outerDuringNext = getCurrentRequestId();
      middleware.use(
        createRequest({ 'x-request-id': 'inner-456' }),
        innerResponse as unknown as Response,
        innerNext,
      );
      outerAfterInner = getCurrentRequestId();
    });

    middleware.use(
      createRequest({ 'x-request-id': 'outer-123' }),
      outerResponse as unknown as Response,
      outerNext,
    );

    expect(innerNextCalled).toBe(true);
    expect(outerDuringNext).toBe('outer-123');
    expect(innerDuringNext).toBe('inner-456');
    expect(outerAfterInner).toBe('outer-123');
    expect(outerResponse.setHeader).toHaveBeenCalledWith('X-Request-Id', 'outer-123');
    expect(innerResponse.setHeader).toHaveBeenCalledWith('X-Request-Id', 'inner-456');
  });

  it('returns undefined outside a middleware-executed callback', () => {
    expect(getCurrentRequestId()).toBeUndefined();

    const response = createResponse();
    middleware.use(
      createRequest({ 'x-request-id': 'incoming-123' }),
      response as unknown as Response,
      toNext(() => undefined),
    );

    expect(getCurrentRequestId()).toBeUndefined();
  });
});
