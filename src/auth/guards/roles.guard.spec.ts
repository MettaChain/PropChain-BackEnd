/**
 * RolesGuard tests (issue #1668)
 * Covers allowed/denied role access and missing-metadata / missing-user cases.
 */

import { ExecutionContext, ForbiddenException } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { RolesGuard } from './roles.guard';
import { ROLES_KEY, Roles } from '../decorators/roles.decorator';
import { UserRole } from '../../types/prisma.types';
import { AuthUserPayload } from '../types/auth-user.type';

describe('RolesGuard', () => {
  let guard: RolesGuard;
  let reflector: Reflector;
  let request: { authUser?: AuthUserPayload };
  const handler = jest.fn();
  const clazz = function MockClass() {};

  const makeContext = (): ExecutionContext =>
    ({
      switchToHttp: () => ({
        getRequest: () => request,
      }),
      getHandler: () => handler,
      getClass: () => clazz,
    }) as unknown as ExecutionContext;

  const makeUser = (role: UserRole): AuthUserPayload =>
    ({
      sub: 'user-1',
      email: 'user@example.com',
      role,
      tier: 'FREE',
      type: 'access',
    }) as AuthUserPayload;

  beforeEach(() => {
    reflector = new Reflector();
    guard = new RolesGuard(reflector);
    request = {};
  });

  afterEach(() => {
    jest.restoreAllMocks();
  });

  it('is defined', () => {
    expect(guard).toBeDefined();
  });

  describe('metadata handling', () => {
    it('allows the request when no @Roles metadata is present', () => {
      jest.spyOn(reflector, 'getAllAndOverride').mockReturnValue(undefined);
      expect(guard.canActivate(makeContext())).toBe(true);
      expect(reflector.getAllAndOverride).toHaveBeenCalledWith(ROLES_KEY, [
        expect.anything(),
        expect.anything(),
      ]);
    });

    it('allows the request when @Roles metadata is an empty array', () => {
      jest.spyOn(reflector, 'getAllAndOverride').mockReturnValue([]);
      expect(guard.canActivate(makeContext())).toBe(true);
    });

    it('reads role metadata from both handler and class levels', () => {
      const spy = jest.spyOn(reflector, 'getAllAndOverride').mockReturnValue([UserRole.ADMIN]);
      request.authUser = makeUser(UserRole.ADMIN);
      const ctx = makeContext();
      guard.canActivate(ctx);
      expect(spy).toHaveBeenCalledWith(ROLES_KEY, [ctx.getHandler(), ctx.getClass()]);
    });
  });

  describe('missing authentication data', () => {
    it('throws ForbiddenException when request.authUser is absent', () => {
      jest.spyOn(reflector, 'getAllAndOverride').mockReturnValue([UserRole.ADMIN]);
      expect(() => guard.canActivate(makeContext())).toThrow(ForbiddenException);
      expect(() => guard.canActivate(makeContext())).toThrow('User role not found');
    });

    it('throws ForbiddenException when the user payload has no role', () => {
      jest.spyOn(reflector, 'getAllAndOverride').mockReturnValue([UserRole.ADMIN]);
      request.authUser = {
        sub: 'user-1',
        email: 'user@example.com',
        tier: 'FREE',
        type: 'access',
      } as AuthUserPayload;
      expect(() => guard.canActivate(makeContext())).toThrow('User role not found');
    });
  });

  describe('role matching', () => {
    it('allows access when the user role is listed', () => {
      jest.spyOn(reflector, 'getAllAndOverride').mockReturnValue([UserRole.USER, UserRole.ADMIN]);
      request.authUser = makeUser(UserRole.ADMIN);
      expect(guard.canActivate(makeContext())).toBe(true);
    });

    it('denies access with Insufficient permissions when the role is not listed', () => {
      jest.spyOn(reflector, 'getAllAndOverride').mockReturnValue([UserRole.ADMIN]);
      request.authUser = makeUser(UserRole.USER);
      expect(() => guard.canActivate(makeContext())).toThrow(ForbiddenException);
      expect(() => guard.canActivate(makeContext())).toThrow('Insufficient permissions');
    });

    it('denies access when only another role of a multi-role list matches', () => {
      jest.spyOn(reflector, 'getAllAndOverride').mockReturnValue([UserRole.USER, UserRole.AGENT]);
      request.authUser = makeUser(UserRole.ADMIN);
      expect(() => guard.canActivate(makeContext())).toThrow('Insufficient permissions');
    });

    it('allows access when the guard is unauthenticated but no roles are required', () => {
      // Public endpoints (no @Roles decorator) must not be blocked by the guard.
      jest.spyOn(reflector, 'getAllAndOverride').mockReturnValue(undefined);
      expect(guard.canActivate(makeContext())).toBe(true);
    });
  });

  describe('decorator integration', () => {
    it('stores role metadata under the ROLES_KEY the guard reads', () => {
      class Dummy {
        run() {
          return 'ok';
        }
      }
      const descriptor = Roles(UserRole.ADMIN, UserRole.AGENT)(
        Dummy.prototype,
        'run',
        Object.getOwnPropertyDescriptor(Dummy.prototype, 'run') as PropertyDescriptor,
      );
      // SetMetadata attaches role metadata to the handler function itself.
      const handlerFn =
        (descriptor as PropertyDescriptor | undefined)?.value ?? Dummy.prototype.run;
      const metadata = Reflect.getMetadata(ROLES_KEY, handlerFn);
      expect(metadata).toEqual([UserRole.ADMIN, UserRole.AGENT]);
    });
  });
});
