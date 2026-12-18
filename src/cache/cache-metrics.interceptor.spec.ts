/**
 * CacheMetricsInterceptor tests (issue #1669)
 * Verifies response-time recording around the handler for both success and
 * error paths of the underlying request handler.
 */

import { ExecutionContext, CallHandler } from '@nestjs/common';
import { Observable, of, throwError } from 'rxjs';
import { CacheMetricsInterceptor } from './cache-metrics.interceptor';
import { CacheMonitoringService } from './cache-monitoring.service';

describe('CacheMetricsInterceptor', () => {
  let interceptor: CacheMetricsInterceptor;
  let monitoring: { recordResponseTime: jest.Mock };

  const makeContext = (): ExecutionContext =>
    ({
      switchToHttp: () => ({
        getRequest: () => ({}),
        getResponse: () => ({}),
      }),
      getHandler: () => jest.fn(),
      getClass: () => function MockClass() {},
    }) as unknown as ExecutionContext;

  const makeHandler = (observable: Observable<unknown>) =>
    ({ handle: () => observable }) as unknown as CallHandler;

  beforeEach(() => {
    monitoring = { recordResponseTime: jest.fn() };
    interceptor = new CacheMetricsInterceptor(monitoring as unknown as CacheMonitoringService);
  });

  afterEach(() => {
    jest.clearAllMocks();
  });

  it('is defined', () => {
    expect(interceptor).toBeDefined();
  });

  it('records the response time once when the handler emits a value', (done) => {
    interceptor.intercept(makeContext(), makeHandler(of({ ok: true }))).subscribe({
      next: (value) => {
        expect(value).toEqual({ ok: true });
        expect(monitoring.recordResponseTime).toHaveBeenCalledTimes(1);
        expect(monitoring.recordResponseTime).toHaveBeenCalledWith(expect.any(Number));
        done();
      },
      error: done,
    });
  });

  it('does not record a response time when the handler errors', (done) => {
    interceptor
      .intercept(makeContext(), makeHandler(throwError(() => new Error('boom'))))
      .subscribe({
        next: () => done(new Error('expected an error emission')),
        error: () => {
          expect(monitoring.recordResponseTime).not.toHaveBeenCalled();
          done();
        },
      });
  });

  it('measures a non-negative elapsed time', (done) => {
    const before = Date.now();
    interceptor.intercept(makeContext(), makeHandler(of(null))).subscribe({
      next: () => {
        const recorded = monitoring.recordResponseTime.mock.calls[0]?.[0] as number;
        expect(recorded).toBeGreaterThanOrEqual(0);
        expect(recorded).toBeLessThanOrEqual(Date.now() - before + 5_000);
        done();
      },
      error: done,
    });
  });
});
