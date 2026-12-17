import { BadRequestException, UnauthorizedException } from '@nestjs/common';
import { Test, TestingModule } from '@nestjs/testing';
import { ConfigService } from '@nestjs/config';
import * as jwt from 'jsonwebtoken';
import { AuthService } from './auth.service';
import { PrismaService } from '../database/prisma.service';
import { UsersService } from '../users/users.service';
import { SessionsService } from '../sessions/sessions.service';
import { EmailService } from '../email/email.service';
import { LoginRateLimitService } from './login-rate-limit.service';
import { FraudService } from '../fraud/fraud.service';
import { createSha256, hashPassword } from './security.utils';
import { UserRole, UserTier } from '../types/prisma.types';

describe('AuthService', () => {
  const JWT_SECRET = 'test-access-secret-at-least-32-chars-long';
  const JWT_REFRESH_SECRET = 'test-refresh-secret-at-least-32-chars-long';
  const PASSWORD = 'CorrectPass1!';

  let service: AuthService;
  let passwordHash: string;

  const baseConfig: Record<string, string> = {
    JWT_SECRET,
    JWT_REFRESH_SECRET,
    JWT_ACCESS_EXPIRES_IN: '15m',
    JWT_REFRESH_EXPIRES_IN: '7d',
    BCRYPT_ROUNDS: '10',
    CAPTCHA_THRESHOLD: '3',
    PASSWORD_HISTORY_LIMIT: '5',
  };

  const prisma = {
    user: {
      create: jest.fn(),
      findUnique: jest.fn(),
      findFirst: jest.fn(),
      update: jest.fn(),
    },
    passwordResetToken: {
      create: jest.fn(),
      findUnique: jest.fn(),
      updateMany: jest.fn(),
      update: jest.fn(),
    },
    passwordHistory: { findMany: jest.fn(), create: jest.fn(), deleteMany: jest.fn() },
    blacklistedToken: {
      findUnique: jest.fn(),
      upsert: jest.fn(),
      update: jest.fn(),
      count: jest.fn(),
    },
    loginHistory: { create: jest.fn() },
    activityLog: { create: jest.fn() },
    $transaction: jest.fn(),
  };
  const tx = {
    user: { update: jest.fn() },
    passwordResetToken: { update: jest.fn() },
    passwordHistory: { create: jest.fn(), findMany: jest.fn(), deleteMany: jest.fn() },
  };
  const usersService = { findByEmail: jest.fn() };
  const sessionsService = { createSession: jest.fn(), revokeAllSessions: jest.fn() };
  const emailService = {
    sendEmail: jest.fn(),
    sendAccountLockedEmail: jest.fn(),
    sendPasswordResetEmail: jest.fn(),
  };
  const rateLimitService = {
    isAccountLocked: jest.fn(),
    getLockoutInfo: jest.fn(),
    getFailedAttemptsCount: jest.fn(),
    recordFailedAttempt: jest.fn(),
    recordSuccessfulAttempt: jest.fn(),
    unlockAccount: jest.fn(),
  };
  const fraudService = {
    evaluateFailedLogin: jest.fn(),
    evaluateSuccessfulLogin: jest.fn(),
    handleTokenReuse: jest.fn(),
    recordLoginContext: jest.fn(),
  };
  const configService = { get: jest.fn((key: string) => baseConfig[key]) };

  const makeUser = (overrides: Record<string, unknown> = {}) => ({
    id: 'user-1',
    email: 'user@example.com',
    password: passwordHash,
    firstName: 'Test',
    lastName: 'User',
    phone: null,
    role: UserRole.USER,
    tier: UserTier.FREE,
    isBlocked: false,
    isDeactivated: false,
    isVerified: true,
    twoFactorEnabled: false,
    twoFactorSecret: null,
    twoFactorBackupCodes: [] as string[],
    createdAt: new Date(),
    updatedAt: new Date(),
    ...overrides,
  });

  const providers = [
    AuthService,
    { provide: PrismaService, useValue: prisma },
    { provide: UsersService, useValue: usersService },
    { provide: SessionsService, useValue: sessionsService },
    { provide: ConfigService, useValue: configService },
    { provide: EmailService, useValue: emailService },
    { provide: LoginRateLimitService, useValue: rateLimitService },
    { provide: FraudService, useValue: fraudService },
  ];

  beforeAll(async () => {
    passwordHash = await hashPassword(PASSWORD, 10);
  });

  beforeEach(async () => {
    jest.clearAllMocks();
    configService.get.mockImplementation((key: string) => baseConfig[key]);

    rateLimitService.isAccountLocked.mockResolvedValue(false);
    rateLimitService.getFailedAttemptsCount.mockResolvedValue(0);
    rateLimitService.recordFailedAttempt.mockResolvedValue(false);
    rateLimitService.recordSuccessfulAttempt.mockResolvedValue(undefined);
    rateLimitService.unlockAccount.mockResolvedValue(undefined);
    fraudService.evaluateFailedLogin.mockResolvedValue(undefined);
    fraudService.evaluateSuccessfulLogin.mockResolvedValue(undefined);
    fraudService.recordLoginContext.mockResolvedValue(undefined);
    fraudService.handleTokenReuse.mockResolvedValue(undefined);
    emailService.sendEmail.mockResolvedValue(undefined);
    emailService.sendAccountLockedEmail.mockResolvedValue(undefined);
    emailService.sendPasswordResetEmail.mockResolvedValue(undefined);
    sessionsService.createSession.mockResolvedValue({});
    sessionsService.revokeAllSessions.mockResolvedValue(undefined);

    prisma.user.create.mockResolvedValue(makeUser());
    prisma.user.findUnique.mockResolvedValue(makeUser());
    prisma.loginHistory.create.mockResolvedValue({});
    prisma.activityLog.create.mockResolvedValue({});
    prisma.passwordResetToken.create.mockResolvedValue({});
    prisma.passwordResetToken.updateMany.mockResolvedValue({ count: 0 });
    prisma.passwordResetToken.findUnique.mockResolvedValue(null);
    prisma.passwordResetToken.update.mockResolvedValue({});
    prisma.passwordHistory.findMany.mockResolvedValue([]);
    prisma.passwordHistory.create.mockResolvedValue({});
    prisma.passwordHistory.deleteMany.mockResolvedValue({ count: 0 });
    prisma.blacklistedToken.findUnique.mockResolvedValue(null);
    prisma.blacklistedToken.upsert.mockResolvedValue({});
    prisma.blacklistedToken.update.mockResolvedValue({});
    prisma.blacklistedToken.count.mockResolvedValue(0);

    tx.user.update.mockResolvedValue({});
    tx.passwordResetToken.update.mockResolvedValue({});
    tx.passwordHistory.create.mockResolvedValue({});
    tx.passwordHistory.findMany.mockResolvedValue([]);
    tx.passwordHistory.deleteMany.mockResolvedValue({ count: 0 });
    prisma.$transaction.mockImplementation(
      async (callback: (transaction: unknown) => Promise<unknown>) => callback(tx),
    );

    const module: TestingModule = await Test.createTestingModule({ providers }).compile();
    service = module.get<AuthService>(AuthService);
  });

  describe('constructor secret validation', () => {
    it('refuses a short JWT access secret', () => {
      const badConfig = {
        get: (key: string) => (key === 'JWT_SECRET' ? 'short' : baseConfig[key]),
      };
      expect(
        () =>
          new AuthService(
            prisma as never,
            usersService as never,
            sessionsService as never,
            badConfig as never,
            emailService as never,
            rateLimitService as never,
            fraudService as never,
          ),
      ).toThrow(/JWT_SECRET/);
    });

    it('refuses a short JWT refresh secret', () => {
      const badConfig = {
        get: (key: string) => (key === 'JWT_REFRESH_SECRET' ? 'short' : baseConfig[key]),
      };
      expect(
        () =>
          new AuthService(
            prisma as never,
            usersService as never,
            sessionsService as never,
            badConfig as never,
            emailService as never,
            rateLimitService as never,
            fraudService as never,
          ),
      ).toThrow(/JWT_REFRESH_SECRET/);
    });
  });

  describe('register', () => {
    const dto = {
      email: 'new@example.com',
      password: PASSWORD,
      firstName: 'New',
      lastName: 'User',
    };

    beforeEach(() => {
      usersService.findByEmail.mockResolvedValue(null);
    });

    it('creates an unverified user with a hashed password and sends a verification email', async () => {
      const result = await service.register(dto, '1.2.3.4');

      const data = prisma.user.create.mock.calls[0][0].data;
      expect(data.email).toBe(dto.email);
      expect(data.password).not.toBe(PASSWORD);
      expect(data.emailVerificationToken).toBe(result.verificationToken);
      expect(data.passwordHistory.create.passwordHash).toBe(data.password);
      expect(emailService.sendEmail).toHaveBeenCalledWith(
        expect.objectContaining({
          to: dto.email,
          template: 'email-verification',
          context: { token: result.verificationToken },
        }),
      );
      expect(result.user).toMatchObject({ email: dto.email });
      expect(result.user).not.toHaveProperty('password');
      expect(result.message).toMatch(/check your email/i);
    });

    it('rejects an email that is already registered', async () => {
      usersService.findByEmail.mockResolvedValue(makeUser({ email: dto.email }));

      await expect(service.register(dto)).rejects.toThrow(BadRequestException);
      expect(prisma.user.create).not.toHaveBeenCalled();
    });

    it('rejects a weak password before touching the database', async () => {
      await expect(service.register({ ...dto, password: 'weak' })).rejects.toThrow(
        /complexity requirements/,
      );
      expect(prisma.user.create).not.toHaveBeenCalled();
    });

    it('blocks a second registration from the same IP before verification', async () => {
      await service.register(dto, '9.9.9.9');
      await expect(
        service.register({ ...dto, email: 'other@example.com' }, '9.9.9.9'),
      ).rejects.toThrow(/pending email verification/);
      expect(prisma.user.create).toHaveBeenCalledTimes(1);
    });

    it('still returns the new user when the verification email cannot be queued', async () => {
      emailService.sendEmail.mockRejectedValue(new Error('smtp down'));

      await expect(service.register(dto)).resolves.toMatchObject({
        user: { email: dto.email },
      });
    });
  });

  describe('login', () => {
    const credentials = { email: 'user@example.com', password: PASSWORD };

    it('records a failed attempt and rejects unknown users without enumerating them', async () => {
      usersService.findByEmail.mockResolvedValue(null);

      await expect(service.login(credentials, '1.2.3.4', 'agent')).rejects.toThrow(
        'Invalid credentials',
      );
      expect(rateLimitService.recordFailedAttempt).toHaveBeenCalledWith(
        credentials.email,
        '1.2.3.4',
        'agent',
      );
      expect(sessionsService.createSession).not.toHaveBeenCalled();
    });

    it('records a failed attempt and fraud signal on a wrong password', async () => {
      usersService.findByEmail.mockResolvedValue(makeUser());

      await expect(service.login({ ...credentials, password: 'WrongPass1!' })).rejects.toThrow(
        UnauthorizedException,
      );

      expect(rateLimitService.recordFailedAttempt).toHaveBeenCalledTimes(1);
      expect(fraudService.evaluateFailedLogin).toHaveBeenCalledTimes(1);
    });

    it('rejects a blocked user before comparing passwords', async () => {
      usersService.findByEmail.mockResolvedValue(makeUser({ isBlocked: true }));

      await expect(service.login(credentials)).rejects.toThrow(/blocked/i);
      expect(rateLimitService.recordFailedAttempt).not.toHaveBeenCalled();
    });

    it('rejects a deactivated user', async () => {
      usersService.findByEmail.mockResolvedValue(makeUser({ isDeactivated: true }));

      await expect(service.login(credentials)).rejects.toThrow(/deactivated/i);
    });

    it('rejects an unverified user', async () => {
      usersService.findByEmail.mockResolvedValue(makeUser({ isVerified: false }));

      await expect(service.login(credentials)).rejects.toThrow(/verify your email/i);
    });

    it('short-circuits on a locked account before looking up the user', async () => {
      rateLimitService.isAccountLocked.mockResolvedValue(true);
      rateLimitService.getLockoutInfo.mockResolvedValue({ remainingLockoutMinutes: 30 });

      await expect(service.login(credentials)).rejects.toThrow(/locked/i);
      expect(usersService.findByEmail).not.toHaveBeenCalled();
    });

    it('requires a second factor when 2FA is enabled', async () => {
      usersService.findByEmail.mockResolvedValue(makeUser({ twoFactorEnabled: true }));

      await expect(service.login(credentials)).rejects.toThrow(
        'Two-factor authentication code required',
      );
    });

    it('rejects a user blocked by a fraud review after credentials were accepted', async () => {
      usersService.findByEmail.mockResolvedValue(makeUser());
      prisma.user.findUnique.mockResolvedValue(makeUser({ isBlocked: true }));

      await expect(service.login(credentials)).rejects.toThrow(/blocked after a fraud review/i);
    });

    it('issues a token pair and records the successful login', async () => {
      usersService.findByEmail.mockResolvedValue(makeUser());

      const result = await service.login(credentials, '1.2.3.4', 'jest-agent');

      expect(rateLimitService.recordFailedAttempt).not.toHaveBeenCalled();
      expect(rateLimitService.recordSuccessfulAttempt).toHaveBeenCalledWith(
        credentials.email,
        '1.2.3.4',
        'jest-agent',
      );
      expect(prisma.loginHistory.create).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({ userId: 'user-1', ipAddress: '1.2.3.4' }),
        }),
      );
      expect(fraudService.evaluateSuccessfulLogin).toHaveBeenCalledWith(
        'user-1',
        '1.2.3.4',
        'jest-agent',
      );
      expect(sessionsService.createSession).toHaveBeenCalledTimes(1);
      expect(typeof result.accessToken).toBe('string');
      expect(typeof result.refreshToken).toBe('string');
      expect(result.user).not.toHaveProperty('password');
    });
  });

  describe('token issuance and refresh', () => {
    const actor = { id: 'u1', email: 'u@example.com', role: UserRole.USER, tier: UserTier.FREE };

    it('signs an access and refresh token with a shared family and opens a session', async () => {
      const tokens = await service.issueTokenPair(actor);
      const access = jwt.verify(tokens.accessToken, JWT_SECRET, { issuer: 'PropChain' });
      const refresh = jwt.verify(tokens.refreshToken, JWT_REFRESH_SECRET, {
        issuer: 'PropChain',
      });

      expect(access).toMatchObject({ sub: 'u1', type: 'access' });
      expect(refresh).toMatchObject({ sub: 'u1', type: 'refresh' });
      expect((refresh as jwt.JwtPayload).family).toBe((access as jwt.JwtPayload).family);
      expect(sessionsService.createSession).toHaveBeenCalledWith(
        'u1',
        (access as jwt.JwtPayload).jti,
        (refresh as jwt.JwtPayload).jti,
        undefined,
        undefined,
        expect.any(Number),
      );
    });

    it('reuses a supplied family identifier for rotation', async () => {
      const tokens = await service.issueTokenPair(actor, 'family-1');
      const access = jwt.verify(tokens.accessToken, JWT_SECRET, { issuer: 'PropChain' });
      expect((access as jwt.JwtPayload).family).toBe('family-1');
    });

    it('rotates a refresh token while keeping the family ID', async () => {
      const issued = await service.issueTokenPair(actor, 'family-1');
      prisma.user.findUnique.mockResolvedValue(makeUser({ id: 'u1' }));

      const result = await service.refreshToken(
        { refreshToken: issued.refreshToken } as never,
        '1.2.3.4',
        'agent',
      );

      expect(prisma.blacklistedToken.upsert).toHaveBeenCalledWith(
        expect.objectContaining({
          create: expect.objectContaining({ tokenType: 'REFRESH', userId: 'u1' }),
        }),
      );
      const next = jwt.verify(result.accessToken, JWT_SECRET, { issuer: 'PropChain' });
      expect((next as jwt.JwtPayload).family).toBe('family-1');
    });

    it('refuses an access token in place of a refresh token', async () => {
      const accessTypedToken = jwt.sign(
        { sub: 'u1', email: 'u@example.com', type: 'access', jti: 'j1', family: 'family-1' },
        JWT_REFRESH_SECRET,
        { expiresIn: 3600, issuer: 'PropChain' },
      );

      await expect(
        service.refreshToken({ refreshToken: accessTypedToken } as never),
      ).rejects.toThrow('Invalid refresh token');
    });

    it('detects refresh token reuse and invalidates the family', async () => {
      const issued = await service.issueTokenPair(actor, 'family-1');
      const payload = jwt.verify(issued.refreshToken, JWT_REFRESH_SECRET) as jwt.JwtPayload;
      prisma.blacklistedToken.findUnique.mockResolvedValue({
        jti: payload.jti,
        tokenFamily: 'family-1',
        ipAddress: 'old-ip',
        userAgent: 'old-agent',
      });

      await expect(
        service.refreshToken({ refreshToken: issued.refreshToken } as never),
      ).rejects.toThrow(/Token reuse detected/);
      expect(prisma.blacklistedToken.update).toHaveBeenCalled();
      expect(fraudService.handleTokenReuse).toHaveBeenCalledWith(
        'u1',
        payload.jti,
        undefined,
        undefined,
      );
    });

    it('refuses refresh for a blocked user', async () => {
      const issued = await service.issueTokenPair(actor);
      prisma.user.findUnique.mockResolvedValue(makeUser({ id: 'u1', isBlocked: true }));

      await expect(
        service.refreshToken({ refreshToken: issued.refreshToken } as never),
      ).rejects.toThrow(/blocked/);
      expect(prisma.blacklistedToken.upsert).not.toHaveBeenCalled();
    });
  });

  describe('requestPasswordReset', () => {
    it('does nothing for an unknown email so accounts cannot be enumerated', async () => {
      usersService.findByEmail.mockResolvedValue(null);

      await expect(
        service.requestPasswordReset({ email: 'nobody@example.com' }),
      ).resolves.toBeUndefined();
      expect(prisma.passwordResetToken.create).not.toHaveBeenCalled();
      expect(emailService.sendPasswordResetEmail).not.toHaveBeenCalled();
    });

    it('does not email a reset link to a blocked user', async () => {
      usersService.findByEmail.mockResolvedValue(makeUser({ isBlocked: true }));

      await expect(
        service.requestPasswordReset({ email: 'user@example.com' }),
      ).resolves.toBeUndefined();
      expect(prisma.passwordResetToken.updateMany).not.toHaveBeenCalled();
      expect(emailService.sendPasswordResetEmail).not.toHaveBeenCalled();
    });

    it('expires old tokens, stores a hash of the new token and emails the raw token', async () => {
      usersService.findByEmail.mockResolvedValue(makeUser());

      await service.requestPasswordReset({ email: 'user@example.com' });

      expect(prisma.passwordResetToken.updateMany).toHaveBeenCalledWith({
        where: { userId: 'user-1', usedAt: null, expiresAt: { gt: expect.any(Date) } },
        data: { expiresAt: expect.any(Date) },
      });
      const data = prisma.passwordResetToken.create.mock.calls[0][0].data;
      const [email, rawToken] = emailService.sendPasswordResetEmail.mock.calls[0];
      expect(email).toBe('user@example.com');
      expect(rawToken).toMatch(/^[0-9a-f]{64}$/);
      expect(data.token).toBe(createSha256(rawToken));
      expect(data.userId).toBe('user-1');
    });
  });

  describe('resetPassword', () => {
    const data = { token: 'reset-token', newPassword: PASSWORD };
    const validToken = () => ({
      id: 'rt1',
      userId: 'user-1',
      token: createSha256(data.token),
      usedAt: null,
      expiresAt: new Date(Date.now() + 60 * 60 * 1000),
      user: makeUser(),
    });

    it('rejects an unknown token', async () => {
      prisma.passwordResetToken.findUnique.mockResolvedValue(null);

      await expect(service.resetPassword(data)).rejects.toThrow('Invalid or expired reset token');
      expect(prisma.$transaction).not.toHaveBeenCalled();
    });

    it('rejects a token that was already used', async () => {
      prisma.passwordResetToken.findUnique.mockResolvedValue({
        ...validToken(),
        usedAt: new Date(),
      });

      await expect(service.resetPassword(data)).rejects.toThrow('already been used');
    });

    it('rejects an expired token', async () => {
      prisma.passwordResetToken.findUnique.mockResolvedValue({
        ...validToken(),
        expiresAt: new Date(Date.now() - 1000),
      });

      await expect(service.resetPassword(data)).rejects.toThrow('has expired');
    });

    it('rejects a blocked account', async () => {
      prisma.passwordResetToken.findUnique.mockResolvedValue({
        ...validToken(),
        user: makeUser({ isBlocked: true }),
      });

      await expect(service.resetPassword(data)).rejects.toThrow('Account is blocked');
    });

    it('rejects a weak new password before any writes', async () => {
      prisma.passwordResetToken.findUnique.mockResolvedValue(validToken());

      await expect(
        service.resetPassword({ token: data.token, newPassword: 'weak' }),
      ).rejects.toThrow(/complexity requirements/);
      expect(prisma.$transaction).not.toHaveBeenCalled();
    });

    it('rejects a recently used password', async () => {
      prisma.passwordResetToken.findUnique.mockResolvedValue(validToken());
      prisma.passwordHistory.findMany.mockResolvedValue([{ passwordHash: passwordHash }]);

      await expect(service.resetPassword(data)).rejects.toThrow(/Password reuse is not allowed/);
      expect(prisma.$transaction).not.toHaveBeenCalled();
    });

    it('updates the password, consumes the token and revokes all sessions', async () => {
      prisma.passwordResetToken.findUnique.mockResolvedValue(validToken());

      await expect(service.resetPassword(data)).resolves.toBeUndefined();

      expect(tx.user.update).toHaveBeenCalledWith({
        where: { id: 'user-1' },
        data: { password: expect.any(String) },
      });
      expect(tx.passwordResetToken.update).toHaveBeenCalledWith({
        where: { id: 'rt1' },
        data: { usedAt: expect.any(Date) },
      });
      expect(tx.passwordHistory.create).toHaveBeenCalled();
      expect(sessionsService.revokeAllSessions).toHaveBeenCalledWith('user-1');
    });
  });
});
