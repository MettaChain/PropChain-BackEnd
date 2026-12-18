import { DeprecationWarningInterceptor } from './deprecation-warning.interceptor';
import { ExecutionContext, CallHandler, GoneException } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { of } from 'rxjs';
import { DEPRECATED_KEY, DEPRECATION_MESSAGE_KEY, API_VERSION_KEY } from './api-version.decorator';
import { ApiVersionEnum, resolveEffectiveStatus } from './api-version.constants';
import { apiDeprecationWarningsTotal } from '../metrics/metrics.controller';

// The interceptor resolves effective status at call time, so a mocked
// resolver lets us exercise the sunset branch deterministically instead of
// depending on wall-clock proximity to the configured sunset date.
jest.mock('./api-version.constants', () => ({
  ...jest.requireActual('./api-version.constants'),
  resolveEffectiveStatus: jest.fn(
    jest.requireActual('./api-version.constants').resolveEffectiveStatus,
  ),
}));

describe('DeprecationWarningInterceptor', () => {
  let interceptor: DeprecationWarningInterceptor;
  let reflector: Reflector;
  let mockExecutionContext: Partial<ExecutionContext>;
  let mockCallHandler: Partial<CallHandler>;
  let mockRequest: any;
  let mockResponse: any;
  let mockSetHeader: jest.Mock;
  let metricIncSpy: jest.SpyInstance;

  beforeEach(() => {
    reflector = new Reflector();
    interceptor = new DeprecationWarningInterceptor(reflector);
    mockSetHeader = jest.fn();
    mockResponse = { setHeader: mockSetHeader };

    mockRequest = {};

    mockExecutionContext = {
      switchToHttp: jest.fn().mockReturnValue({
        getRequest: jest.fn().mockReturnValue(mockRequest),
        getResponse: jest.fn().mockReturnValue(mockResponse),
      }),
      getHandler: jest.fn(),
    };

    mockCallHandler = {
      handle: jest.fn().mockReturnValue(of({ data: 'test' })),
    };

    jest.spyOn(reflector, 'get').mockImplementation((metadataKey: unknown) => {
      if (metadataKey === API_VERSION_KEY) return ApiVersionEnum.V1;
      return undefined;
    });

    metricIncSpy = jest
      .spyOn(apiDeprecationWarningsTotal, 'inc')
      .mockImplementation(() => undefined);
    (resolveEffectiveStatus as jest.Mock).mockImplementation(
      jest.requireActual('./api-version.constants').resolveEffectiveStatus,
    );
  });

  afterEach(() => {
    metricIncSpy.mockRestore();
    jest.restoreAllMocks();
  });

  it('should be defined', () => {
    expect(interceptor).toBeDefined();
  });

  it('should apply deprecation headers for deprecated API versions', (done) => {
    interceptor
      .intercept(mockExecutionContext as ExecutionContext, mockCallHandler as CallHandler)
      .subscribe({
        next: () => {
          expect(mockSetHeader).toHaveBeenCalledWith('Deprecation', 'true');
          expect(mockSetHeader).toHaveBeenCalledWith('Sunset', expect.any(String));
          expect(mockSetHeader).toHaveBeenCalledWith('Warning', expect.stringContaining('299 - "'));
          expect(mockSetHeader).toHaveBeenCalledWith(
            'X-Deprecation-Notice',
            expect.stringContaining('Minimum 90-day deprecation window'),
          );
          expect(mockSetHeader).toHaveBeenCalledWith(
            'X-Migration-Guide',
            'https://docs.propchain.io/migration',
          );
          done();
        },
        error: done,
      });
  });

  it('should add full RFC 8594 deprecation metadata for deprecated versions', (done) => {
    interceptor
      .intercept(mockExecutionContext as ExecutionContext, mockCallHandler as CallHandler)
      .subscribe({
        next: () => {
          expect(mockSetHeader).toHaveBeenCalledWith(
            'Link',
            expect.stringContaining('rel="sunset"'),
          );
          expect(mockSetHeader).toHaveBeenCalledWith(
            'X-Sunset-Days-Remaining',
            expect.stringMatching(/^\d+$/),
          );
          expect(mockSetHeader).toHaveBeenCalledWith(
            'Warning',
            expect.stringContaining('Initial API version'),
          );
          done();
        },
        error: done,
      });
  });

  it('should count deprecation warnings once per deprecated request', (done) => {
    interceptor
      .intercept(mockExecutionContext as ExecutionContext, mockCallHandler as CallHandler)
      .subscribe({
        next: () => {
          expect(metricIncSpy).toHaveBeenCalledTimes(1);
          expect(metricIncSpy).toHaveBeenCalledWith({ version: ApiVersionEnum.V1 });
          done();
        },
        error: done,
      });
  });

  it('should surface a custom deprecation message in the Warning header', (done) => {
    jest.spyOn(reflector, 'get').mockImplementation((metadataKey: unknown) => {
      if (metadataKey === API_VERSION_KEY) return ApiVersionEnum.V1;
      if (metadataKey === DEPRECATION_MESSAGE_KEY) return 'Use /api/v2/properties instead';
      return undefined;
    });

    interceptor
      .intercept(mockExecutionContext as ExecutionContext, mockCallHandler as CallHandler)
      .subscribe({
        next: () => {
          expect(mockSetHeader).toHaveBeenCalledWith(
            'Warning',
            expect.stringContaining('Use /api/v2/properties instead'),
          );
          done();
        },
        error: done,
      });
  });

  it('should add _deprecationInfo to response data for deprecated endpoints', (done) => {
    mockCallHandler.handle = jest.fn().mockReturnValue(of({}));

    interceptor
      .intercept(mockExecutionContext as ExecutionContext, mockCallHandler as CallHandler)
      .subscribe({
        next: (result) => {
          expect(result._deprecationInfo).toBeDefined();
          expect(result._deprecationInfo.deprecated).toBe(true);
          expect(result._deprecationInfo.version).toBe(ApiVersionEnum.V1);
          expect(result._deprecationInfo.migrationGuide).toBe(
            'https://docs.propchain.io/migration',
          );
          done();
        },
        error: done,
      });
  });

  it('should not mutate array responses with _deprecationInfo', (done) => {
    mockCallHandler.handle = jest.fn().mockReturnValue(of([1, 2, 3]));

    interceptor
      .intercept(mockExecutionContext as ExecutionContext, mockCallHandler as CallHandler)
      .subscribe({
        next: (result) => {
          expect(Array.isArray(result)).toBe(true);
          expect((result as any)._deprecationInfo).toBeUndefined();
          done();
        },
        error: done,
      });
  });

  it('should reject sunset versions with a 410 Gone response body', () => {
    (resolveEffectiveStatus as jest.Mock).mockReturnValue('sunset');

    expect(() =>
      interceptor.intercept(
        mockExecutionContext as ExecutionContext,
        mockCallHandler as CallHandler,
      ),
    ).toThrow(GoneException);
    try {
      interceptor.intercept(
        mockExecutionContext as ExecutionContext,
        mockCallHandler as CallHandler,
      );
    } catch (err: any) {
      expect(err.response?.message).toContain(
        'API version v1 has been sunset and is no longer available.',
      );
      expect(err.response?.sunset).toEqual('Thu, 31 Dec 2026 00:00:00 GMT');
      expect(err.response?.docs).toBe('https://docs.propchain.io/v1');
    }
    expect(mockSetHeader).not.toHaveBeenCalledWith('Deprecation', 'true');
    expect(metricIncSpy).not.toHaveBeenCalled();
  });

  it('should apply deprecation headers when endpoint is marked with @Deprecated decorator', (done) => {
    jest.spyOn(reflector, 'get').mockImplementation((metadataKey: unknown) => {
      if (metadataKey === DEPRECATED_KEY) return true;
      return undefined;
    });

    interceptor
      .intercept(mockExecutionContext as ExecutionContext, mockCallHandler as CallHandler)
      .subscribe({
        next: () => {
          expect(mockSetHeader).toHaveBeenCalledWith('Deprecation', 'true');
          done();
        },
        error: done,
      });
  });

  it('should not add deprecation headers for active versions', (done) => {
    jest.spyOn(reflector, 'get').mockImplementation((metadataKey: unknown) => {
      if (metadataKey === API_VERSION_KEY) return ApiVersionEnum.V2;
      return undefined;
    });

    interceptor
      .intercept(mockExecutionContext as ExecutionContext, mockCallHandler as CallHandler)
      .subscribe({
        next: () => {
          // Should not set deprecation header for active version v2
          expect(mockSetHeader).not.toHaveBeenCalledWith('Deprecation', 'true');
          expect(metricIncSpy).not.toHaveBeenCalled();
          done();
        },
        error: done,
      });
  });
});
