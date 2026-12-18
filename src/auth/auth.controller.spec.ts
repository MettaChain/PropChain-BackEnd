import 'reflect-metadata';
import { BadRequestException } from '@nestjs/common';
import { GUARDS_METADATA } from '@nestjs/common/constants';
import { Test, TestingModule } from '@nestjs/testing';
import { validate } from 'class-validator';
import { plainToInstance } from 'class-transformer';
import { Request } from 'express';
import { AuthController } from './auth.controller';
import { AuthService } from './auth.service';
import { ApiKeyAnalyticsService } from './api-key-analytics.service';
import { JwtAuthGuard } from './guards/jwt-auth.guard';
import { RolesGuard } from './guards/roles.guard';
import { FreshTwoFactorGuard } from './guards/fresh-two-factor.guard';
import { ApiKeyAuthGuard } from './guards/api-key-auth.guard';
import { GoogleAuthGuard } from './guards/google-auth.guard';
import { AuthRouteRateLimitGuard } from './guards/auth-route-rate-limit.guard';
import { AuthTraceInterceptor } from './interceptors/auth-trace.interceptor';
import { ROLES_KEY } from './decorators/roles.decorator';
import { AuthUserPayload } from './types/auth-user.type';
import { UserRole, UserTier } from '../types/prisma.types';
import { RequestPasswordResetDto, ResetPasswordDto } from './dto/auth.dto';

describe('AuthController', () => {
  let controller: AuthController;

  const authService = {
    register: jest.fn(),
    login: jest.fn(),
    refreshToken: jest.fn(),
    logout: jest.fn(),
    logoutAllDevices: jest.fn(),
    me: jest.fn(),
    changePassword: jest.fn(),
    setupTwoFactor: jest.fn(),
    verifyTwoFactor: jest.fn(),
    disableTwoFactor: jest.fn(),
    regenerateRecoveryCodes: jest.fn(),
    listTrustedDevices: jest.fn(),
    revokeTrustedDevice: jest.fn(),
    adminForceDisableTwoFactor: jest.fn(),
    createApiKey: jest.fn(),
    listApiKeys: jest.fn(),
    rotateApiKey: jest.fn(),
    revokeApiKey: jest.fn(),
    updateApiKeyPermissions: jest.fn(),
    getApiKeyUsage: jest.fn(),
    googleOAuthLogin: jest.fn(),
    requestPasswordReset: jest.fn(),
    resetPassword: jest.fn(),
    unlockAccount: jest.fn(),
    getLoginStatus: jest.fn(),
    verifyInitialEmail: jest.fn(),
    resendEmailVerification: jest.fn(),
  };
  const apiKeyAnalytics = { getUsageAnalytics: jest.fn() };

  const user = {
    sub: 'user-1',
    email: 'user@example.com',
    role: UserRole.USER,
    tier: UserTier.FREE,
    type: 'access',
    apiKeyId: 'key-1',
  } as AuthUserPayload;

  const request = (overrides: Record<string, unknown> = {}) =>
    ({
      ip: '1.2.3.4',
      headers: { 'user-agent': 'jest-agent' },
      socket: { remoteAddress: '5.6.7.8' },
      ...overrides,
    }) as unknown as Request;

  beforeEach(async () => {
    jest.resetAllMocks();

    const module: TestingModule = await Test.createTestingModule({
      controllers: [AuthController],
      providers: [
        { provide: AuthService, useValue: authService },
        { provide: ApiKeyAnalyticsService, useValue: apiKeyAnalytics },
        {
          provide: AuthTraceInterceptor,
          useValue: {
            intercept: (_context: unknown, next: { handle: () => unknown }) => next.handle(),
          },
        },
      ],
    })
      .overrideGuard(JwtAuthGuard)
      .useValue({ canActivate: () => true })
      .overrideGuard(RolesGuard)
      .useValue({ canActivate: () => true })
      .overrideGuard(FreshTwoFactorGuard)
      .useValue({ canActivate: () => true })
      .overrideGuard(ApiKeyAuthGuard)
      .useValue({ canActivate: () => true })
      .overrideGuard(GoogleAuthGuard)
      .useValue({ canActivate: () => true })
      .overrideGuard(AuthRouteRateLimitGuard)
      .useValue({ canActivate: () => true })
      .compile();

    controller = module.get<AuthController>(AuthController);
  });

  it('should be defined', () => {
    expect(controller).toBeDefined();
  });

  describe('password reset endpoints', () => {
    it('forwards the request body for a reset request', async () => {
      const dto = { email: 'user@example.com' } as RequestPasswordResetDto;
      authService.requestPasswordReset.mockResolvedValue(undefined);

      await expect(controller.requestPasswordReset(dto)).resolves.toBeUndefined();
      expect(authService.requestPasswordReset).toHaveBeenCalledWith(dto);
    });

    it('forwards the reset token and new password', async () => {
      const dto = { token: 'token', newPassword: 'CorrectPass1!' } as ResetPasswordDto;
      authService.resetPassword.mockResolvedValue(undefined);

      await expect(controller.resetPassword(dto)).resolves.toBeUndefined();
      expect(authService.resetPassword).toHaveBeenCalledWith(dto);
    });

    it('propagates the service error response for an invalid reset token', async () => {
      authService.resetPassword.mockRejectedValue(
        new BadRequestException('Invalid or expired reset token'),
      );

      await expect(
        controller.resetPassword({
          token: 'bad',
          newPassword: 'CorrectPass1!',
        } as ResetPasswordDto),
      ).rejects.toThrow('Invalid or expired reset token');
    });

    it('propagates the service error response for a weak reset password', async () => {
      authService.resetPassword.mockRejectedValue(
        new BadRequestException('Password does not meet complexity requirements'),
      );

      await expect(
        controller.resetPassword({ token: 'token', newPassword: 'weak' } as ResetPasswordDto),
      ).rejects.toThrow(/complexity requirements/);
    });
  });

  describe('credential endpoints', () => {
    it('passes the client IP and user-agent from the request on login', async () => {
      const dto = { email: 'user@example.com', password: 'pw' } as never;
      authService.login.mockResolvedValue({ accessToken: 'a' });

      await expect(controller.login(dto, request())).resolves.toEqual({ accessToken: 'a' });
      expect(authService.login).toHaveBeenCalledWith(dto, '1.2.3.4', 'jest-agent');
    });

    it('falls back to the socket address when request.ip is absent', async () => {
      authService.login.mockResolvedValue({});

      await controller.login({} as never, request({ ip: undefined, headers: {} }));

      expect(authService.login).toHaveBeenCalledWith({}, '5.6.7.8', undefined);
    });

    it('passes the client IP from the request on registration', async () => {
      authService.register.mockResolvedValue({ verificationToken: 't' });

      await controller.register({} as never, request());

      expect(authService.register).toHaveBeenCalledWith({}, '1.2.3.4');
    });

    it('forwards a refresh token along with request metadata', async () => {
      const dto = { refreshToken: 'rt' } as never;
      authService.refreshToken.mockResolvedValue({ accessToken: 'a' });

      await controller.refresh(dto, request());

      expect(authService.refreshToken).toHaveBeenCalledWith(dto, '1.2.3.4', 'jest-agent');
    });

    it('forwards the verification email token and request metadata', async () => {
      authService.verifyInitialEmail.mockResolvedValue({});

      await controller.verifyEmail({ token: 'verify-token' } as never, request());

      expect(authService.verifyInitialEmail).toHaveBeenCalledWith(
        'verify-token',
        '1.2.3.4',
        'jest-agent',
      );
    });

    it('forwards the email for resending verification', async () => {
      authService.resendEmailVerification.mockResolvedValue(undefined);

      await controller.resendVerification({ email: 'user@example.com' }, request());

      expect(authService.resendEmailVerification).toHaveBeenCalledWith(
        'user@example.com',
        '1.2.3.4',
        'jest-agent',
      );
    });
  });

  describe('authenticated endpoints', () => {
    it('passes the user and tokens to logout', async () => {
      authService.logout.mockResolvedValue({ message: 'Logged out successfully' });

      await controller.logout(
        user,
        { refreshToken: 'rt' } as never,
        {
          accessToken: 'at',
        } as never,
      );

      expect(authService.logout).toHaveBeenCalledWith(user, 'rt', 'at');
    });

    it('passes the current access token to logout-all', async () => {
      authService.logoutAllDevices.mockResolvedValue({});

      await controller.logoutAllDevices(user, { accessToken: 'at' } as never);
      expect(authService.logoutAllDevices).toHaveBeenCalledWith(user, 'at');
    });

    it('forwards the actor to me and password management', async () => {
      authService.me.mockResolvedValue({ id: 'user-1' });
      authService.changePassword.mockResolvedValue({ message: 'Password updated successfully' });

      await controller.me(user);
      await controller.changePassword(user, { currentPassword: 'a', newPassword: 'b' } as never);

      expect(authService.me).toHaveBeenCalledWith(user);
      expect(authService.changePassword).toHaveBeenCalledWith(user, {
        currentPassword: 'a',
        newPassword: 'b',
      });
    });

    it('forwards the password to two-factor disable', async () => {
      authService.disableTwoFactor.mockResolvedValue({ message: 'disabled' });

      await controller.disableTwoFactor(user, { password: 'pw' } as never);
      expect(authService.disableTwoFactor).toHaveBeenCalledWith(user, 'pw');
    });

    it('applies admin-only role enforcement for the 2FA force-disable route', () => {
      const proto = AuthController.prototype as unknown as Record<string, object>;
      expect(Reflect.getMetadata(ROLES_KEY, proto.adminForceDisableTwoFactor)).toEqual([
        UserRole.ADMIN,
      ]);
      expect(Reflect.getMetadata(GUARDS_METADATA, proto.adminForceDisableTwoFactor)).toEqual(
        expect.arrayContaining([JwtAuthGuard, RolesGuard]),
      );
    });

    it('forwards admin unlock and login status requests', async () => {
      authService.unlockAccount.mockResolvedValue({ message: 'unlocked' });
      authService.getLoginStatus.mockResolvedValue({ isLocked: false });

      await controller.unlockAccount({ email: 'user@example.com' });
      await controller.getLoginStatus({ email: 'user@example.com' });

      expect(authService.unlockAccount).toHaveBeenCalledWith('user@example.com');
      expect(authService.getLoginStatus).toHaveBeenCalledWith('user@example.com');
    });
  });

  describe('API key endpoints', () => {
    it('shapes the API key validation response with safe defaults', () => {
      expect(controller.validateApiKey(user)).toEqual({
        valid: true,
        userId: 'user-1',
        email: 'user@example.com',
        apiKeyId: 'key-1',
        permissions: [],
      });
    });

    it('keeps supplied API key permissions in the validation response', () => {
      expect(
        controller.validateApiKey({
          ...user,
          apiKeyPermissions: ['properties:read'],
        } as AuthUserPayload),
      ).toMatchObject({ permissions: ['properties:read'] });
    });

    it('delegates usage analytics to the analytics service', async () => {
      apiKeyAnalytics.getUsageAnalytics.mockResolvedValue({ total: 3 });

      await expect(controller.getApiKeyUsage(user, 'key-1')).resolves.toEqual({ total: 3 });
      expect(apiKeyAnalytics.getUsageAnalytics).toHaveBeenCalledWith('key-1', 'user-1');
      expect(authService.getApiKeyUsage).not.toHaveBeenCalled();
    });

    it('forwards API key creation, rotation, revocation and permission updates', async () => {
      authService.createApiKey.mockResolvedValue({ apiKey: 'pc_abc' });
      authService.rotateApiKey.mockResolvedValue({ apiKey: 'pc_new' });
      authService.revokeApiKey.mockResolvedValue({ message: 'revoked' });
      authService.updateApiKeyPermissions.mockResolvedValue({ id: 'key-1' });

      await controller.createApiKey(user, { name: 'test' } as never);
      await controller.rotateApiKey(user, 'key-1');
      await controller.revokeApiKey(user, 'key-1');
      await controller.updateApiKeyPermissions(user, 'key-1', { permissions: ['read'] } as never);

      expect(authService.createApiKey).toHaveBeenCalledWith(user, { name: 'test' });
      expect(authService.rotateApiKey).toHaveBeenCalledWith(user, 'key-1');
      expect(authService.revokeApiKey).toHaveBeenCalledWith(user, 'key-1');
      expect(authService.updateApiKeyPermissions).toHaveBeenCalledWith(user, 'key-1', {
        permissions: ['read'],
      });
    });
  });

  describe('Google and 2FA pass-through', () => {
    it('passes the Google profile to the service on callback', async () => {
      const profile = { googleId: 'g-1', email: 'user@example.com' } as never;
      authService.googleOAuthLogin.mockResolvedValue({ accessToken: 'a' });

      await expect(controller.googleCallback({ user: profile } as never)).resolves.toEqual({
        accessToken: 'a',
      });
      expect(authService.googleOAuthLogin).toHaveBeenCalledWith(profile);
      expect(controller.googleLogin()).toBeUndefined();
    });

    it('forwards 2FA setup, verification, device listing and revocation', async () => {
      authService.setupTwoFactor.mockResolvedValue({ secret: 'ABC' });
      authService.verifyTwoFactor.mockResolvedValue({ message: 'enabled' });
      authService.regenerateRecoveryCodes.mockResolvedValue({ recoveryCodes: ['x'] });
      authService.listTrustedDevices.mockResolvedValue({ devices: [] });
      authService.revokeTrustedDevice.mockResolvedValue({ message: 'revoked' });

      await controller.setupTwoFactor(user);
      await controller.verifyTwoFactor(user, { code: '123456' } as never);
      await controller.regenerateRecoveryCodes(user);
      await controller.listTrustedDevices(user);
      await controller.revokeTrustedDevice(user, 'device-1');

      expect(authService.setupTwoFactor).toHaveBeenCalledWith(user);
      expect(authService.verifyTwoFactor).toHaveBeenCalledWith(user, { code: '123456' });
      expect(authService.regenerateRecoveryCodes).toHaveBeenCalledWith(user);
      expect(authService.listTrustedDevices).toHaveBeenCalledWith(user);
      expect(authService.revokeTrustedDevice).toHaveBeenCalledWith(user, 'device-1');
    });
  });

  describe('route guards', () => {
    const proto = AuthController.prototype as unknown as Record<string, object>;

    it('rate-limits both password reset endpoints', () => {
      expect(Reflect.getMetadata(GUARDS_METADATA, proto.requestPasswordReset)).toEqual([
        AuthRouteRateLimitGuard,
      ]);
      expect(Reflect.getMetadata(GUARDS_METADATA, proto.resetPassword)).toEqual([
        AuthRouteRateLimitGuard,
      ]);
    });

    it('protects me with the JWT guard and leaves login unguarded by JWT', () => {
      expect(Reflect.getMetadata(GUARDS_METADATA, proto.me)).toEqual([JwtAuthGuard]);
      expect(Reflect.getMetadata(GUARDS_METADATA, proto.login)).toBeUndefined();
    });
  });

  describe('password reset DTO validation', () => {
    it('accepts a valid reset request email', async () => {
      expect(
        await validate(plainToInstance(RequestPasswordResetDto, { email: 'a@b.com' })),
      ).toEqual([]);
    });

    it('rejects a malformed reset request email', async () => {
      const errors = await validate(plainToInstance(RequestPasswordResetDto, { email: 'nope' }));
      expect(errors.map((error) => error.property)).toContain('email');
    });

    it('accepts a strong reset password', async () => {
      expect(
        await validate(
          plainToInstance(ResetPasswordDto, {
            token: 'token',
            newPassword: 'CorrectPass1!',
          }),
        ),
      ).toEqual([]);
    });

    it.each([
      [{ token: 'token', newPassword: 'weak' }, 'newPassword'],
      [{ token: '', newPassword: 'CorrectPass1!' }, 'token'],
      [{ newPassword: 'CorrectPass1!' }, 'token'],
    ])('rejects an invalid reset payload %p', async (payload, field) => {
      const errors = await validate(plainToInstance(ResetPasswordDto, payload));
      expect(errors.map((error) => error.property)).toContain(field);
    });
  });
});
