/**
 * VersionGuard tests (issue #1671)
 * Covers version metadata enforcement and sunset rejection paths.
 */

import { BadRequestException, ExecutionContext } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { VersionGuard } from './version.guard';
import { ApiVersionEnum, isVersionSunset, SUPPORTED_API_VERSIONS } from './api-version.constants';
import { API_VERSION_KEY } from './api-version.decorator';
import { Request } from 'express';

jest.mock('./api-version.constants', () => {
  const actual = jest.requireActual('./api-version.constants');
  return { ...actual, isVersionSunset: jest.fn(actual.isVersionSunset) };
});

describe('VersionGuard', () => {
  let guard: VersionGuard;
  let reflector: Reflector;
  let request: { apiVersion?: ApiVersionEnum } & Partial<Request>;

  const handler = jest.fn();

  const makeContext = (): ExecutionContext =>
    ({
      switchToHttp: () => ({
        getRequest: () => request,
      }),
      getHandler: () => handler,
    }) as unknown as ExecutionContext;

  beforeEach(() => {
    reflector = new Reflector();
    guard = new VersionGuard(reflector);
    request = { apiVersion: ApiVersionEnum.V2 };
  });

  afterEach(() => {
    jest.restoreAllMocks();
    // restoreAllMocks() clears module-factory mock implementations, so re-bind
    // the real sunset check before the next test reads it.
    (isVersionSunset as jest.Mock).mockImplementation(
      jest.requireActual('./api-version.constants').isVersionSunset,
    );
  });

  it('is defined', () => {
    expect(guard).toBeDefined();
  });

  it('allows the request when the endpoint declares no version metadata', () => {
    jest.spyOn(reflector, 'get').mockReturnValue(undefined);
    expect(guard.canActivate(makeContext())).toBe(true);
  });

  it('allows the request when the endpoint supports the requested version', () => {
    jest.spyOn(reflector, 'get').mockReturnValue([ApiVersionEnum.V2]);
    expect(guard.canActivate(makeContext())).toBe(true);
  });

  it('allows the request when one of several declared versions matches', () => {
    jest.spyOn(reflector, 'get').mockReturnValue([ApiVersionEnum.V1, ApiVersionEnum.V2]);
    request.apiVersion = ApiVersionEnum.V1;
    expect(guard.canActivate(makeContext())).toBe(true);
  });

  it('rejects versions the endpoint does not support with a helpful message', () => {
    jest.spyOn(reflector, 'get').mockReturnValue([ApiVersionEnum.V2]);
    request.apiVersion = ApiVersionEnum.V1;
    expect(() => guard.canActivate(makeContext())).toThrow(BadRequestException);
    expect(() => guard.canActivate(makeContext())).toThrow(
      /not available in API version v1\. Supported versions: v2/,
    );
  });

  it('reads metadata via the API_VERSION_KEY with the current handler', () => {
    const spy = jest.spyOn(reflector, 'get').mockReturnValue([ApiVersionEnum.V2]);
    const ctx = makeContext();
    guard.canActivate(ctx);
    expect(spy).toHaveBeenCalledWith(API_VERSION_KEY, ctx.getHandler());
  });

  it('rejects sunset versions even when endpoint metadata would allow them', () => {
    jest.spyOn(reflector, 'get').mockReturnValue([ApiVersionEnum.V1, ApiVersionEnum.V2]);
    request.apiVersion = ApiVersionEnum.V2;
    (isVersionSunset as jest.Mock).mockReturnValue(true);
    expect(() => guard.canActivate(makeContext())).toThrow(BadRequestException);
    expect(() => guard.canActivate(makeContext())).toThrow(
      /no longer supported and has been sunset/,
    );
  });

  it('does not consider any currently supported version sunset', () => {
    for (const version of SUPPORTED_API_VERSIONS) {
      expect(isVersionSunset(version)).toBe(false);
    }
  });
});
