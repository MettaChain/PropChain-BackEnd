import { ExecutionContext, ForbiddenException } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { RolesGuard } from './roles.guard';
import { ROLES_KEY } from '../decorators/roles.decorator';

describe('RolesGuard', () => {
  let guard: RolesGuard;
  let reflector: jest.Mocked<Pick<Reflector, 'getAllAndOverride'>>;

  const createContext = (request: Record<string, unknown> = {}): ExecutionContext =>
    ({
      getHandler: jest.fn(),
      getClass: jest.fn(),
      switchToHttp: () => ({
        getRequest: () => request,
      }),
    }) as unknown as ExecutionContext;

  beforeEach(() => {
    reflector = {
      getAllAndOverride: jest.fn(),
    };
    guard = new RolesGuard(reflector as unknown as Reflector);
  });

  it('allows access when no roles metadata is defined', () => {
    reflector.getAllAndOverride.mockReturnValue(undefined);

    expect(guard.canActivate(createContext())).toBe(true);
    expect(reflector.getAllAndOverride).toHaveBeenCalledWith(ROLES_KEY, [
      expect.any(Function),
      expect.any(Function),
    ]);
  });

  it('allows access when request.authUser matches a required role', () => {
    reflector.getAllAndOverride.mockReturnValue(['ADMIN']);
    const ctx = createContext({ authUser: { sub: 'u1', role: 'ADMIN' } });

    expect(guard.canActivate(ctx)).toBe(true);
  });

  it('falls back to request.user when request.authUser is absent', () => {
    reflector.getAllAndOverride.mockReturnValue(['AGENT', 'ADMIN']);
    const ctx = createContext({ user: { sub: 'u2', role: 'AGENT' } });

    expect(guard.canActivate(ctx)).toBe(true);
  });

  it('throws ForbiddenException when authenticated user or role is missing', () => {
    reflector.getAllAndOverride.mockReturnValue(['ADMIN']);

    expect(() => guard.canActivate(createContext({}))).toThrow(
      new ForbiddenException('User role not found'),
    );
    expect(() => guard.canActivate(createContext({ authUser: { sub: 'u1' } }))).toThrow(
      new ForbiddenException('User role not found'),
    );
  });

  it('throws ForbiddenException when user role is not in required roles', () => {
    reflector.getAllAndOverride.mockReturnValue(['ADMIN']);
    const ctx = createContext({ authUser: { sub: 'u1', role: 'USER' } });

    expect(() => guard.canActivate(ctx)).toThrow(new ForbiddenException('Insufficient permissions'));
  });
});
