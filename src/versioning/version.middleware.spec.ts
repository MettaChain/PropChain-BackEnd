/**
 * VersionMiddleware tests (issue #1671)
 * Covers version extraction precedence from URL path, API-Version header and
 * Accept header, plus default fallback and rejection paths.
 */

import { BadRequestException } from '@nestjs/common';
import { Request, Response, NextFunction } from 'express';
import { VersionMiddleware } from './version.middleware';
import {
  ApiVersionEnum,
  DEFAULT_API_VERSION,
  SUPPORTED_API_VERSIONS,
  isVersionSunset,
} from './api-version.constants';

// Module under test imports these bindings at runtime (property access), so a
// getter-backed mock lets each test control the sunset / default-version
// behaviour deterministically without depending on wall-clock dates.
let mockDefaultVersion: ApiVersionEnum;
let mockSunsetVersion: ApiVersionEnum | null = null;

jest.mock('./api-version.constants', () => ({
  ...jest.requireActual('./api-version.constants'),
  get DEFAULT_API_VERSION() {
    return mockDefaultVersion;
  },
  isVersionSunset(version: ApiVersionEnum): boolean {
    return mockSunsetVersion === version;
  },
}));

describe('VersionMiddleware', () => {
  let middleware: VersionMiddleware;
  let req: Request;
  let res: Response;
  let next: NextFunction;

  const makeRequest = (overrides: Partial<{ path: string; headers: Record<string, string> }>) =>
    ({ path: '/', headers: {}, ...overrides }) as unknown as Request;

  const run = () => middleware.use(req, res, next);

  beforeAll(() => {
    const actual = jest.requireActual('./api-version.constants');
    mockDefaultVersion = actual.DEFAULT_API_VERSION;
  });

  beforeEach(() => {
    middleware = new VersionMiddleware();
    res = {} as Response;
    next = jest.fn();
    req = makeRequest({});
  });

  afterEach(() => {
    mockSunsetVersion = null;
  });

  it('is defined', () => {
    expect(middleware).toBeDefined();
  });

  describe('version extraction precedence', () => {
    it('extracts the version from the URL path (/api/v1/...)', () => {
      req = makeRequest({ path: '/api/v1/users' });
      run();
      expect((req as { apiVersion?: ApiVersionEnum }).apiVersion).toBe(ApiVersionEnum.V1);
      expect(next).toHaveBeenCalledTimes(1);
    });

    it('extracts the version from the API-Version header when the path has none', () => {
      req = makeRequest({ path: '/users', headers: { 'api-version': 'v1' } });
      run();
      expect((req as { apiVersion?: ApiVersionEnum }).apiVersion).toBe(ApiVersionEnum.V1);
    });

    it('extracts the version from the Accept header version parameter last', () => {
      req = makeRequest({
        path: '/users',
        headers: { accept: 'application/vnd.propchain+json;version=v1' },
      });
      run();
      expect((req as { apiVersion?: ApiVersionEnum }).apiVersion).toBe(ApiVersionEnum.V1);
    });

    it('prefers the URL path version over the API-Version header', () => {
      req = makeRequest({ path: '/api/v2/users', headers: { 'api-version': 'v1' } });
      run();
      expect((req as { apiVersion?: ApiVersionEnum }).apiVersion).toBe(ApiVersionEnum.V2);
    });

    it('prefers the API-Version header over the Accept header parameter', () => {
      req = makeRequest({
        path: '/users',
        headers: { 'api-version': 'v2', accept: 'application/json;version=v1' },
      });
      run();
      expect((req as { apiVersion?: ApiVersionEnum }).apiVersion).toBe(ApiVersionEnum.V2);
    });

    it('defaults to the default API version when no version source is present', () => {
      req = makeRequest({ path: '/users', headers: {} });
      run();
      expect((req as { apiVersion?: ApiVersionEnum }).apiVersion).toBe(DEFAULT_API_VERSION);
      expect((req as { apiVersion?: ApiVersionEnum }).apiVersion).toBe(ApiVersionEnum.V2);
      expect(next).toHaveBeenCalledTimes(1);
    });

    it('ignores unsupported versions from every source and uses the default', () => {
      req = makeRequest({
        path: '/api/v9/users',
        headers: { 'api-version': 'v9', accept: 'application/json;version=v9' },
      });
      run();
      expect((req as { apiVersion?: ApiVersionEnum }).apiVersion).toBe(ApiVersionEnum.V2);
      expect(next).toHaveBeenCalledTimes(1);
    });

    it('documents the supported version set used for validation', () => {
      expect(SUPPORTED_API_VERSIONS).toContain(ApiVersionEnum.V1);
      expect(SUPPORTED_API_VERSIONS).toContain(ApiVersionEnum.V2);
    });
  });

  describe('rejection paths', () => {
    it('throws BadRequestException and stops the chain when the resolved version is unsupported', () => {
      // Simulate config drift: the default version is no longer in the supported set.
      mockDefaultVersion = 'v0' as ApiVersionEnum;
      try {
        req = makeRequest({ path: '/users', headers: {} });
        expect(() => run()).toThrow(BadRequestException);
        expect(() => run()).toThrow(/API version "v0" is not supported\. Supported versions:/);
        expect((req as { apiVersion?: ApiVersionEnum }).apiVersion).toBeUndefined();
        expect(next).not.toHaveBeenCalled();
      } finally {
        mockDefaultVersion = ApiVersionEnum.V2;
      }
    });

    it('throws BadRequestException for sunset versions without calling next()', () => {
      mockSunsetVersion = ApiVersionEnum.V2;
      req = makeRequest({ path: '/users', headers: { 'api-version': 'v2' } });
      expect(() => run()).toThrow(BadRequestException);
      expect(() => run()).toThrow(/no longer supported and has been sunset/);
      expect(next).not.toHaveBeenCalled();
    });
  });

  describe('sunset helper contract', () => {
    it('reports no currently supported version as sunset', () => {
      for (const version of SUPPORTED_API_VERSIONS) {
        expect(isVersionSunset(version)).toBe(false);
      }
    });
  });
});
