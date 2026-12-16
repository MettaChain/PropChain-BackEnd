import { BadRequestException, NotFoundException } from '@nestjs/common';
import { PrismaService } from '../database/prisma.service';
import { SessionsService } from '../sessions/sessions.service';
import { AppLogger } from '../common/logger';
import { UsersService } from './users.service';

jest.mock('../auth/security.utils', () => ({
  ...jest.requireActual('../auth/security.utils'),
  // bcrypt at 12 rounds is slow and irrelevant to what is being tested.
  hashPassword: jest.fn(async (password: string) => `hashed:${password}`),
}));

type Mock = jest.Mock;

function makePrisma() {
  return {
    user: {
      findUnique: jest.fn(),
      findFirst: jest.fn(),
      findMany: jest.fn(),
      create: jest.fn(),
      update: jest.fn(),
      delete: jest.fn(),
      count: jest.fn(),
    },
    loginHistory: { findMany: jest.fn() },
    activityLog: { create: jest.fn() },
  } as unknown as {
    user: Record<string, Mock>;
    loginHistory: Record<string, Mock>;
    activityLog: Record<string, Mock>;
  };
}

describe('UsersService', () => {
  let prisma: ReturnType<typeof makePrisma>;
  let service: UsersService;

  beforeEach(() => {
    jest.spyOn(AppLogger.prototype, 'log').mockImplementation(() => undefined);
    jest.spyOn(AppLogger.prototype, 'warn').mockImplementation(() => undefined);
    prisma = makePrisma();
    service = new UsersService(
      prisma as unknown as PrismaService,
      { revokeAllSessions: jest.fn() } as unknown as SessionsService,
    );
  });

  afterEach(() => jest.restoreAllMocks());

  describe('create', () => {
    const dto = {
      email: 'new@example.com',
      password: 'Str0ng!Pass',
      firstName: 'Ada',
      lastName: 'Lovelace',
    };

    beforeEach(() => {
      prisma.user.findUnique.mockResolvedValue(null); // referral code is free, no referrer
      prisma.user.create.mockImplementation(
        async ({ data }: { data: Record<string, unknown> }) => ({
          id: 'u1',
          ...data,
          twoFactorSecret: 'secret',
        }),
      );
    });

    it('stores a hash, never the plain password, and strips secrets from the result', async () => {
      const result = await service.create(dto);

      const data = prisma.user.create.mock.calls[0][0].data;
      expect(data.password).toBe('hashed:Str0ng!Pass');
      expect(result).not.toHaveProperty('password');
      expect(result).not.toHaveProperty('twoFactorSecret');
      expect(result).toMatchObject({ id: 'u1', email: 'new@example.com' });
    });

    it('seeds password history and default notification preferences', async () => {
      await service.create(dto);

      const data = prisma.user.create.mock.calls[0][0].data;
      expect(data.passwordHistory).toEqual({ create: { passwordHash: 'hashed:Str0ng!Pass' } });
      expect(data.preferences.create).toMatchObject({
        emailNotifications: true,
        inAppNotifications: true,
        smsNotifications: false,
      });
    });

    it('generates a 6-character upper-case referral code', async () => {
      await service.create(dto);
      expect(prisma.user.create.mock.calls[0][0].data.referralCode).toMatch(/^[0-9A-Z]{1,6}$/);
    });

    it('retries until the generated referral code is unused', async () => {
      prisma.user.findUnique
        .mockResolvedValueOnce({ id: 'taken' }) // first code collides
        .mockResolvedValueOnce(null); // second is free

      await service.create(dto);

      expect(prisma.user.findUnique).toHaveBeenCalledTimes(2);
    });

    it('links the new user to the referrer when a valid referral code is given', async () => {
      prisma.user.findUnique
        .mockResolvedValueOnce(null) // generated code is free
        .mockResolvedValueOnce({ id: 'referrer-1' }); // supplied code resolves

      await service.create({ ...dto, referralCode: 'FRIEND' });

      expect(prisma.user.findUnique).toHaveBeenLastCalledWith({
        where: { referralCode: 'FRIEND' },
      });
      expect(prisma.user.create.mock.calls[0][0].data.referredById).toBe('referrer-1');
    });

    it('ignores an unknown referral code', async () => {
      await service.create({ ...dto, referralCode: 'NOPE' });
      expect(prisma.user.create.mock.calls[0][0].data.referredById).toBeNull();
    });

    it('does not assign a role on creation and preserves the schema-default role on the result', async () => {
      prisma.user.create.mockResolvedValueOnce({
        id: 'u2',
        email: dto.email,
        role: 'USER',
        twoFactorSecret: 'secret',
      });

      const result = await service.create(dto);

      const data = prisma.user.create.mock.calls[0][0].data;
      expect(data).not.toHaveProperty('role');
      expect(data).not.toHaveProperty('isVerified');
      expect(result).toMatchObject({ id: 'u2', role: 'USER' });
    });

    it('passes optional profile fields through to persistence', async () => {
      const contactHours = { start: '09:00', end: '17:00' };

      await service.create({
        ...dto,
        phone: '+15551234567',
        preferredChannel: 'sms',
        languagePreference: 'en',
        timezone: 'Europe/London',
        contactHours,
      });

      expect(prisma.user.create.mock.calls[0][0].data).toMatchObject({
        phone: '+15551234567',
        preferredChannel: 'sms',
        languagePreference: 'en',
        timezone: 'Europe/London',
        contactHours,
      });
    });

    it('seeds all four notification channel defaults, including push disabled', async () => {
      await service.create(dto);

      expect(prisma.user.create.mock.calls[0][0].data.preferences.create).toEqual({
        emailNotifications: true,
        smsNotifications: false,
        inAppNotifications: true,
        pushNotifications: false,
      });
    });
  });

  describe('getProfile', () => {
    const profileRow = {
      id: 'u1',
      email: 'ada@example.com',
      firstName: 'Ada',
      lastName: 'Lovelace',
      phone: '+15551234567',
      avatar: null,
      role: 'USER',
      isVerified: true,
      preferredChannel: 'email',
      languagePreference: 'en',
      timezone: 'UTC',
      contactHours: { start: '09:00', end: '17:00' },
      referralCode: 'ABC123',
      createdAt: new Date(),
      updatedAt: new Date(),
      lastActivityAt: new Date(),
      _count: { properties: 2, buyerTransactions: 1, sellerTransactions: 3 },
    };

    it('maps profile fields, full name and aggregated statistics', async () => {
      prisma.user.findUnique.mockResolvedValue(profileRow);

      const result = await service.getProfile('u1');

      expect(result).toMatchObject({
        id: 'u1',
        fullName: 'Ada Lovelace',
        role: 'USER',
        isVerified: true,
        statistics: { propertiesCount: 2, transactionsCount: 4, accountAgeDays: 0 },
      });
      expect(result.bio).toBeNull();
      expect(prisma.user.findUnique).toHaveBeenCalledWith(
        expect.objectContaining({
          where: { id: 'u1', isDeactivated: false },
          include: expect.objectContaining({ properties: { select: { id: true } } }),
        }),
      );
    });

    it('throws NotFoundException when the profile is missing or deactivated', async () => {
      prisma.user.findUnique.mockResolvedValue(null);

      await expect(service.getProfile('missing')).rejects.toThrow(NotFoundException);
    });
  });

  describe('updateProfile', () => {
    const profileRow = {
      id: 'u1',
      email: 'ada@example.com',
      firstName: 'Ada',
      lastName: 'Lovelace',
      phone: null,
      avatar: null,
      role: 'USER',
      isVerified: false,
      preferredChannel: 'email',
      languagePreference: 'en',
      timezone: 'UTC',
      contactHours: null,
      referralCode: 'ABC123',
      createdAt: new Date(),
      updatedAt: new Date(),
      lastActivityAt: new Date(),
      _count: { properties: 0, buyerTransactions: 0, sellerTransactions: 0 },
    };

    beforeEach(() => {
      prisma.user.update.mockImplementation(
        async ({ data }: { data: Record<string, unknown> }) => ({ id: 'u1', ...data }),
      );
      prisma.user.findUnique.mockResolvedValue(profileRow);
      prisma.activityLog.create.mockResolvedValue({});
    });

    it('updates only the supplied fields and logs their names in the activity log', async () => {
      const contactHours = { start: '09:00', end: '17:00' };

      const result = await service.updateProfile('u1', {
        firstName: 'Grace',
        contactHours,
      } as any);

      expect(prisma.user.update).toHaveBeenCalledWith({
        where: { id: 'u1' },
        data: { firstName: 'Grace', contactHours },
      });
      expect(prisma.activityLog.create).toHaveBeenCalledWith({
        data: expect.objectContaining({
          userId: 'u1',
          action: 'UPDATE_PROFILE',
          entityType: 'USER',
          entityId: 'u1',
          description: 'User updated their profile',
          metadata: { updatedFields: ['firstName', 'contactHours'] },
        }),
      });
      expect(result.id).toBe('u1');
    });

    it('rejects an email already used by another user without writing anything', async () => {
      prisma.user.findFirst.mockResolvedValue({ id: 'someone-else' });

      await expect(service.updateProfile('u1', { email: 'taken@example.com' })).rejects.toThrow(
        BadRequestException,
      );

      expect(prisma.user.findFirst).toHaveBeenCalledWith({
        where: { email: 'taken@example.com', NOT: { id: 'u1' } },
      });
      expect(prisma.user.update).not.toHaveBeenCalled();
      expect(prisma.activityLog.create).not.toHaveBeenCalled();
    });

    it('allows reusing the current email by excluding the user from the uniqueness check', async () => {
      prisma.user.findFirst.mockResolvedValue(null);

      await service.updateProfile('u1', { email: 'ada@example.com' });

      expect(prisma.user.findFirst).toHaveBeenCalledWith({
        where: { email: 'ada@example.com', NOT: { id: 'u1' } },
      });
      expect(prisma.user.update).toHaveBeenCalledWith(
        expect.objectContaining({ data: { email: 'ada@example.com' } }),
      );
    });

    it('does not run the uniqueness query when the email is not being changed', async () => {
      await service.updateProfile('u1', { lastName: 'Hopper' });

      expect(prisma.user.findFirst).not.toHaveBeenCalled();
    });

    it('ignores fields that are not writable through a profile update, including role', async () => {
      await service.updateProfile('u1', {
        firstName: 'Alan',
        role: 'ADMIN',
        bio: 'cannot be set here',
        address: { city: 'London' },
        occupation: 'mathematician',
      } as any);

      const data = prisma.user.update.mock.calls[0][0].data;
      expect(Object.keys(data).sort()).toEqual(['firstName']);
    });

    it('persists every supported profile field when supplied', async () => {
      const payload = {
        firstName: 'Ada',
        lastName: 'Lovelace',
        email: 'ada@new.example.com',
        phone: '+15550000000',
        avatar: 'https://example.com/avatar.png',
        preferredChannel: 'sms',
        languagePreference: 'en',
        timezone: 'Europe/London',
        contactHours: { start: '08:00', end: '16:00' },
      };

      await service.updateProfile('u1', payload as any);

      expect(prisma.user.update.mock.calls[0][0].data).toEqual(payload);
      expect(prisma.activityLog.create.mock.calls[0][0].data.metadata.updatedFields).toHaveLength(
        Object.keys(payload).length,
      );
    });
  });

  describe('lookups', () => {
    it('findOne only returns active users and selects public fields', async () => {
      prisma.user.findFirst.mockResolvedValue({ id: 'u1' });

      await expect(service.findOne('u1')).resolves.toEqual({ id: 'u1' });

      const args = prisma.user.findFirst.mock.calls[0][0];
      expect(args.where).toEqual({ id: 'u1', isDeactivated: false });
      expect(args.select).not.toHaveProperty('password');
      expect(args.select).toMatchObject({ email: true, role: true });
    });

    it('findOne returns null for an unknown or deactivated user', async () => {
      prisma.user.findFirst.mockResolvedValue(null);
      await expect(service.findOne('missing')).resolves.toBeNull();
    });

    it('findByEmail looks up by exact email', async () => {
      prisma.user.findUnique.mockResolvedValue({ id: 'u1' });
      await service.findByEmail('a@example.com');
      expect(prisma.user.findUnique).toHaveBeenCalledWith({ where: { email: 'a@example.com' } });
    });
  });

  describe('admin state changes', () => {
    beforeEach(() => {
      prisma.user.update.mockImplementation(
        async ({ data }: { data: Record<string, unknown> }) => data,
      );
    });

    it('block / unblock toggle isBlocked', async () => {
      await service.block('u1');
      await service.unblock('u1');

      expect(prisma.user.update.mock.calls[0][0]).toMatchObject({
        where: { id: 'u1' },
        data: { isBlocked: true },
      });
      expect(prisma.user.update.mock.calls[1][0]).toMatchObject({ data: { isBlocked: false } });
    });

    it('verify / unverify toggle isVerified and select only id and isVerified', async () => {
      await service.verify('u1');
      await service.unverify('u1');

      expect(prisma.user.update.mock.calls[0][0]).toMatchObject({
        data: { isVerified: true },
        select: { id: true, isVerified: true },
      });
      expect(prisma.user.update.mock.calls[1][0]).toMatchObject({ data: { isVerified: false } });
    });

    it('remove deletes the user', async () => {
      prisma.user.delete.mockResolvedValue({ id: 'u1' });
      await expect(service.remove('u1')).resolves.toEqual({ id: 'u1' });
      expect(prisma.user.delete).toHaveBeenCalledWith({ where: { id: 'u1' } });
    });
  });

  describe('referrals', () => {
    it('getReferralStats combines the referral code with the referral count', async () => {
      prisma.user.count.mockResolvedValue(3);
      prisma.user.findUnique.mockResolvedValue({ referralCode: 'ABC123' });

      await expect(service.getReferralStats('u1')).resolves.toEqual({
        referralCode: 'ABC123',
        referralCount: 3,
      });
      expect(prisma.user.count).toHaveBeenCalledWith({ where: { referredById: 'u1' } });
    });

    it('getReferralStats tolerates a missing user', async () => {
      prisma.user.count.mockResolvedValue(0);
      prisma.user.findUnique.mockResolvedValue(null);
      await expect(service.getReferralStats('ghost')).resolves.toEqual({
        referralCode: undefined,
        referralCount: 0,
      });
    });

    it('getMyReferrals selects only non-sensitive fields', async () => {
      prisma.user.findMany.mockResolvedValue([]);
      await service.getMyReferrals('u1');

      const args = prisma.user.findMany.mock.calls[0][0];
      expect(args.where).toEqual({ referredById: 'u1' });
      expect(Object.keys(args.select).sort()).toEqual([
        'createdAt',
        'email',
        'firstName',
        'id',
        'lastName',
      ]);
    });
  });

  describe('getLoginHistory', () => {
    it("returns the caller's logins newest first without extra fields", async () => {
      prisma.loginHistory.findMany.mockResolvedValue([
        { timestamp: new Date(), ipAddress: '1.1.1.1' },
      ]);

      await service.getLoginHistory('u1');

      const args = prisma.loginHistory.findMany.mock.calls[0][0];
      expect(args.where).toEqual({ userId: 'u1' });
      expect(args.orderBy).toEqual({ timestamp: 'desc' });
      expect(args.select).toEqual({ timestamp: true, ipAddress: true, userAgent: true });
    });
  });
});
