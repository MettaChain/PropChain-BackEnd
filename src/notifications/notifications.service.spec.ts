import { Test, TestingModule } from '@nestjs/testing';
import { Logger } from '@nestjs/common';

import { PrismaService } from '../database/prisma.service';
import { NotificationsGateway } from './notifications.gateway';
import { EmailService } from '../email/email.service';
import { SmsService } from './sms.service';
import { UserPreferencesService } from '../users/user-preferences.service';
import { NotificationsService } from './notifications.service';

describe('NotificationsService', () => {
  let service: NotificationsService;
  let logSpy: jest.SpyInstance;

  const mockPrisma = {
    notification: {
      create: jest.fn(),
      findMany: jest.fn(),
      findUnique: jest.fn(),
      update: jest.fn(),
      updateMany: jest.fn(),
      delete: jest.fn(),
      deleteMany: jest.fn(),
      count: jest.fn(),
    },
    transaction: { findUnique: jest.fn() },
    user: { findUnique: jest.fn() },
  };

  const mockGateway = {
    sendToUser: jest.fn(),
  };

  const mockEmail = {
    sendTransactionStatusEmail: jest.fn(),
  };

  const mockSms = {
    sendSms: jest.fn(),
  };

  const mockPreferences = {
    findByUserId: jest.fn(),
    shouldDeliverNotification: jest.fn(),
  };

  const prefs = (overrides: Record<string, unknown> = {}) => ({
    emailNotifications: true,
    smsNotifications: false,
    pushNotifications: false,
    inAppNotifications: true,
    notificationEventTypes: [] as string[],
    quietHoursEnabled: false,
    quietHoursStart: null as string | null,
    quietHoursEnd: null as string | null,
    timezone: 'UTC',
    perEventSettings: null as unknown,
    ...overrides,
  });

  const baseTransaction = () => ({
    id: 't1',
    status: 'COMPLETED',
    amount: 250000,
    blockchainHash: null,
    cancellationReason: null,
    property: {
      title: 'Cozy Home',
      address: '1 Main St',
      city: 'Austin',
      state: 'TX',
      zipCode: '78701',
    },
    buyer: {
      id: 'buyer-1',
      email: 'buyer@test.com',
      firstName: 'Bea',
      lastName: 'Buyer',
      phone: '+15550000001',
      preferences: prefs(),
    },
    seller: {
      id: 'seller-1',
      email: 'seller@test.com',
      firstName: 'Sam',
      lastName: 'Seller',
      phone: '+15550000002',
      preferences: prefs(),
    },
  });

  beforeEach(async () => {
    jest.resetAllMocks();
    logSpy = jest.spyOn(Logger.prototype, 'log').mockImplementation(() => undefined);
    jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);

    const module: TestingModule = await Test.createTestingModule({
      providers: [
        NotificationsService,
        { provide: PrismaService, useValue: mockPrisma },
        { provide: NotificationsGateway, useValue: mockGateway },
        { provide: EmailService, useValue: mockEmail },
        { provide: SmsService, useValue: mockSms },
        { provide: UserPreferencesService, useValue: mockPreferences },
      ],
    }).compile();

    service = module.get<NotificationsService>(NotificationsService);
  });

  afterEach(() => jest.restoreAllMocks());

  describe('sendNotification', () => {
    beforeEach(() => {
      mockPrisma.notification.create.mockImplementation(async ({ data }: any) => ({
        id: 'n1',
        status: 'PENDING',
        ...data,
      }));
      mockPrisma.user.findUnique.mockResolvedValue({ fcmToken: null });
      mockGateway.sendToUser.mockResolvedValue(true);
      mockPrisma.notification.update.mockResolvedValue({ id: 'n1', status: 'DELIVERED' });
    });

    it('persists the notification, emits it over the gateway and marks it DELIVERED', async () => {
      const result = await service.sendNotification(
        'u1',
        'Title',
        'Message',
        'TRANSACTION_UPDATE',
        {
          transactionId: 't1',
          status: 'COMPLETED',
        },
      );

      expect(mockPrisma.notification.create).toHaveBeenCalledWith({
        data: {
          userId: 'u1',
          title: 'Title',
          message: 'Message',
          type: 'TRANSACTION_UPDATE',
          metadata: { transactionId: 't1', status: 'COMPLETED' },
        },
      });
      expect(mockGateway.sendToUser).toHaveBeenCalledWith(
        'u1',
        'notification',
        expect.objectContaining({ id: 'n1' }),
      );
      expect(mockPrisma.notification.update).toHaveBeenCalledWith({
        where: { id: 'n1' },
        data: { status: 'DELIVERED' },
      });
      expect(result.id).toBe('n1');
    });

    it('stores an empty metadata object when none is supplied and leaves status unchanged when the user is offline', async () => {
      mockGateway.sendToUser.mockResolvedValue(false);

      await service.sendNotification('u1', 'Title', 'Message', 'SYSTEM');

      expect(mockPrisma.notification.create).toHaveBeenCalledWith({
        data: expect.objectContaining({ metadata: {} }),
      });
      expect(mockPrisma.notification.update).not.toHaveBeenCalled();
    });

    it('logs the FCM token when one is registered without changing the dispatch path', async () => {
      mockPrisma.user.findUnique.mockResolvedValue({ fcmToken: 'fcm-token-123' });
      mockGateway.sendToUser.mockResolvedValue(false);

      await service.sendNotification('u1', 'Title', 'Message', 'SYSTEM');

      expect(logSpy).toHaveBeenCalledWith(expect.stringContaining('fcm-token-123'));
      expect(mockPrisma.user.findUnique).toHaveBeenCalledWith({
        where: { id: 'u1' },
        select: { fcmToken: true },
      });
    });
  });

  describe('handleTransactionUpdate', () => {
    beforeEach(() => {
      mockPrisma.transaction.findUnique.mockResolvedValue(baseTransaction());
      mockPrisma.notification.create.mockImplementation(async ({ data }: any) => ({
        id: `n-${data.userId}`,
        status: 'PENDING',
        ...data,
      }));
      mockPrisma.user.findUnique.mockResolvedValue(null);
      mockGateway.sendToUser.mockResolvedValue(false);
      mockEmail.sendTransactionStatusEmail.mockResolvedValue(undefined);
      mockSms.sendSms.mockResolvedValue({ success: true });
    });

    it('dispatches in-app and email to both parties but no SMS under the default preferences', async () => {
      await service.handleTransactionUpdate('t1');

      expect(mockPrisma.transaction.findUnique).toHaveBeenCalledWith({
        where: { id: 't1' },
        include: expect.objectContaining({
          buyer: { include: { preferences: true } },
          seller: { include: { preferences: true } },
        }),
      });
      expect(mockPrisma.notification.create).toHaveBeenCalledTimes(2);
      expect(mockPrisma.notification.create).toHaveBeenCalledWith({
        data: {
          userId: 'buyer-1',
          title: 'Transaction COMPLETED',
          message: 'Your transaction for property "Cozy Home" has been updated to COMPLETED.',
          type: 'TRANSACTION_UPDATE',
          metadata: { transactionId: 't1', status: 'COMPLETED' },
        },
      });
      expect(mockGateway.sendToUser).toHaveBeenCalledTimes(2);
      expect(mockEmail.sendTransactionStatusEmail).toHaveBeenCalledTimes(2);
      expect(mockSms.sendSms).not.toHaveBeenCalled();
    });

    it('honours channel and per-event preference overrides independently per party', async () => {
      const tx = baseTransaction();
      tx.buyer.preferences = prefs({
        emailNotifications: false,
        smsNotifications: true,
        perEventSettings: { TRANSACTION_UPDATE: { inApp: false } },
      });
      tx.seller.preferences = prefs({ inAppNotifications: false, smsNotifications: true });
      tx.seller.phone = null as unknown as string;
      mockPrisma.transaction.findUnique.mockResolvedValue(tx);

      await service.handleTransactionUpdate('t1');

      expect(mockPrisma.notification.create).not.toHaveBeenCalled();
      expect(mockEmail.sendTransactionStatusEmail).toHaveBeenCalledTimes(1);
      expect(mockEmail.sendTransactionStatusEmail).toHaveBeenCalledWith(
        'seller@test.com',
        'COMPLETED',
        expect.objectContaining({
          transactionId: 't1',
          propertyTitle: 'Cozy Home',
          propertyAddress: '1 Main St, Austin, TX 78701',
          buyerName: 'Bea Buyer',
          sellerName: 'Sam Seller',
          amount: '$250,000',
        }),
      );
      expect(mockSms.sendSms).toHaveBeenCalledTimes(1);
      expect(mockSms.sendSms).toHaveBeenCalledWith(
        '+15550000001',
        expect.stringContaining('COMPLETED'),
      );
    });

    it('falls back to schema defaults when a party has no preferences row', async () => {
      const tx = baseTransaction();
      tx.buyer.preferences = null as unknown as ReturnType<typeof prefs>;
      tx.seller.preferences = null as unknown as ReturnType<typeof prefs>;
      mockPrisma.transaction.findUnique.mockResolvedValue(tx);

      await service.handleTransactionUpdate('t1');

      expect(mockPrisma.notification.create).toHaveBeenCalledTimes(2);
      expect(mockEmail.sendTransactionStatusEmail).toHaveBeenCalledTimes(2);
      expect(mockSms.sendSms).not.toHaveBeenCalled();
      expect(mockPreferences.findByUserId).not.toHaveBeenCalled();
    });

    it('dispatches an SMS when the party opts in and has a phone number', async () => {
      const tx = baseTransaction();
      tx.buyer.preferences = prefs({ smsNotifications: true });
      mockPrisma.transaction.findUnique.mockResolvedValue(tx);

      await service.handleTransactionUpdate('t1');

      expect(mockSms.sendSms).toHaveBeenCalledTimes(1);
      expect(mockSms.sendSms).toHaveBeenCalledWith(
        '+15550000001',
        'Your transaction for property "Cozy Home" has been updated to COMPLETED.',
      );
    });

    it('does nothing when the transaction does not exist', async () => {
      mockPrisma.transaction.findUnique.mockResolvedValue(null);

      await service.handleTransactionUpdate('missing');

      expect(mockPrisma.notification.create).not.toHaveBeenCalled();
      expect(mockEmail.sendTransactionStatusEmail).not.toHaveBeenCalled();
      expect(mockSms.sendSms).not.toHaveBeenCalled();
    });
  });

  describe('deliverPending', () => {
    it('batch-marks only the notifications the gateway reports as delivered', async () => {
      mockPrisma.notification.findMany.mockResolvedValue([
        { id: 'n1' },
        { id: 'n2' },
        { id: 'n3' },
      ]);
      mockGateway.sendToUser
        .mockResolvedValueOnce(true)
        .mockResolvedValueOnce(false)
        .mockResolvedValueOnce(true);
      mockPrisma.notification.updateMany.mockResolvedValue({ count: 2 });

      await service.deliverPending('u1');

      expect(mockPrisma.notification.findMany).toHaveBeenCalledWith({
        where: { userId: 'u1', status: 'PENDING' },
      });
      expect(mockGateway.sendToUser).toHaveBeenCalledTimes(3);
      expect(mockPrisma.notification.updateMany).toHaveBeenCalledWith({
        where: { id: { in: ['n1', 'n3'] } },
        data: { status: 'DELIVERED' },
      });
    });

    it('skips the batch update entirely when no notification was delivered', async () => {
      mockPrisma.notification.findMany.mockResolvedValue([{ id: 'n1' }, { id: 'n2' }]);
      mockGateway.sendToUser.mockResolvedValue(false);

      await service.deliverPending('u1');

      expect(mockPrisma.notification.updateMany).not.toHaveBeenCalled();
    });
  });

  describe('notification access control', () => {
    it("marks only the owner's notification as read", async () => {
      mockPrisma.notification.findUnique.mockResolvedValue({ id: 'n1', userId: 'u1' });
      mockPrisma.notification.update.mockResolvedValue({ id: 'n1', status: 'READ' });

      await service.markAsRead('n1', 'u1');

      expect(mockPrisma.notification.update).toHaveBeenCalledWith({
        where: { id: 'n1' },
        data: { status: 'READ', readAt: expect.any(Date) },
      });
    });

    it("rejects marking another user's notification as read", async () => {
      mockPrisma.notification.findUnique.mockResolvedValue({ id: 'n1', userId: 'someone-else' });

      await expect(service.markAsRead('n1', 'u1')).rejects.toThrow(
        'Notification not found or unauthorized',
      );
      expect(mockPrisma.notification.update).not.toHaveBeenCalled();
    });

    it('rejects marking a missing notification as read', async () => {
      mockPrisma.notification.findUnique.mockResolvedValue(null);

      await expect(service.markAsRead('n1', 'u1')).rejects.toThrow(
        'Notification not found or unauthorized',
      );
    });

    it("deletes only the owner's notification", async () => {
      mockPrisma.notification.findUnique.mockResolvedValue({ id: 'n1', userId: 'u1' });
      mockPrisma.notification.delete.mockResolvedValue({ id: 'n1' });

      await service.deleteNotification('n1', 'u1');

      expect(mockPrisma.notification.delete).toHaveBeenCalledWith({ where: { id: 'n1' } });
    });

    it("rejects deleting another user's notification", async () => {
      mockPrisma.notification.findUnique.mockResolvedValue({ id: 'n1', userId: 'someone-else' });

      await expect(service.deleteNotification('n1', 'u1')).rejects.toThrow(
        'Notification not found or unauthorized',
      );
      expect(mockPrisma.notification.delete).not.toHaveBeenCalled();
    });

    it("marks all of a user's unread notifications as read", async () => {
      mockPrisma.notification.updateMany.mockResolvedValue({ count: 4 });

      await expect(service.markAllAsRead('u1')).resolves.toEqual({ count: 4 });

      expect(mockPrisma.notification.updateMany).toHaveBeenCalledWith({
        where: { userId: 'u1', status: { not: 'READ' } },
        data: { status: 'READ', readAt: expect.any(Date) },
      });
    });

    it('counts only unread notifications for the requested user', async () => {
      mockPrisma.notification.count.mockResolvedValue(3);

      await expect(service.getUnreadCount('u1')).resolves.toBe(3);

      expect(mockPrisma.notification.count).toHaveBeenCalledWith({
        where: { userId: 'u1', status: { not: 'READ' } },
      });
    });

    it('returns the newest 50 notifications for a user', async () => {
      mockPrisma.notification.findMany.mockResolvedValue([]);

      await service.getUserNotifications('u1');

      expect(mockPrisma.notification.findMany).toHaveBeenCalledWith({
        where: { userId: 'u1' },
        orderBy: { createdAt: 'desc' },
        take: 50,
      });
    });
  });

  describe('scheduled notifications', () => {
    it('creates a scheduled notification with PENDING status and schedule metadata', async () => {
      const scheduledAt = new Date('2026-02-01T09:00:00.000Z');
      mockPrisma.notification.create.mockResolvedValue({ id: 'n5' });

      await service.scheduleNotification('u1', 'Reminder', 'Pay rent', 'REMINDER', {
        scheduledAt,
        isRecurring: true,
        cron: '0 9 * * *',
        timezone: 'UTC',
      });

      expect(mockPrisma.notification.create).toHaveBeenCalledWith({
        data: {
          userId: 'u1',
          title: 'Reminder',
          message: 'Pay rent',
          type: 'REMINDER',
          status: 'PENDING',
          scheduledAt,
          isRecurring: true,
          cron: '0 9 * * *',
          timezone: 'UTC',
        },
      });
    });

    it('cancels only a pending notification that has a schedule', async () => {
      mockPrisma.notification.deleteMany.mockResolvedValue({ count: 1 });

      await expect(service.cancelScheduledNotification('n5')).resolves.toEqual({ count: 1 });

      expect(mockPrisma.notification.deleteMany).toHaveBeenCalledWith({
        where: { id: 'n5', status: 'PENDING', scheduledAt: { not: null } },
      });
    });
  });
});
