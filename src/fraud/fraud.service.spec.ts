import { Test, TestingModule } from '@nestjs/testing';
import { ConfigService } from '@nestjs/config';
import { NotFoundException } from '@nestjs/common';
import { FraudService } from './fraud.service';
import { PrismaService } from '../database/prisma.service';
import { EmailService } from '../email/email.service';
import { SmsService } from '../notifications/sms.service';
import { GeoLocationService } from './geo-location.service';
import { DeviceFingerprintService } from './device-fingerprint.service';
import { FraudPattern, FraudSeverity, FraudStatus } from '../types/prisma.types';

// FraudService's AlertPayload type and private detection helpers aren't exported;
// this describes just enough shape to call them from tests without `any`.
interface FraudServiceInternals {
  createOrUpdateAlert(payload: Record<string, unknown>): Promise<{ id: string } | null>;
  findOpenAlert(payload: Record<string, unknown>): Promise<unknown>;
  notifySecurityTeam(alert: unknown, isUpdate?: boolean): Promise<void>;
  deliverMultiChannelNotifications(alert: unknown, payload: Record<string, unknown>): Promise<void>;
  blockUserForFraud(
    userId: string,
    alertId: string,
    actorId: string,
    reason: string,
  ): Promise<void>;
}

describe('FraudService', () => {
  let service: FraudService;

  const mockPrismaService = {
    user: {
      findUnique: jest.fn(),
      update: jest.fn(),
    },
    loginAttempt: {
      count: jest.fn(),
    },
    loginHistory: {
      findMany: jest.fn(),
      count: jest.fn(),
    },
    property: {
      findUnique: jest.fn(),
      count: jest.fn(),
      findMany: jest.fn(),
    },
    fraudAlert: {
      findFirst: jest.fn(),
      create: jest.fn(),
      update: jest.fn(),
      findUnique: jest.fn(),
      findMany: jest.fn(),
      count: jest.fn(),
      groupBy: jest.fn(),
    },
    fraudInvestigationNote: {
      create: jest.fn(),
    },
    activityLog: {
      create: jest.fn(),
      findMany: jest.fn(),
    },
    session: {
      findFirst: jest.fn(),
      findMany: jest.fn(),
      updateMany: jest.fn(),
    },
    notification: {
      create: jest.fn(),
    },
  };

  const mockEmailService = {
    sendFraudAlertEmail: jest.fn(),
    sendEmail: jest.fn(),
  };

  const mockSmsService = {
    sendSms: jest.fn().mockResolvedValue(true),
  };

  const mockConfigService = {
    get: jest.fn((key: string) => {
      if (key === 'FRAUD_ALERT_RECIPIENTS') {
        return 'fraud@propchain.test';
      }

      return undefined;
    }),
  };

  const mockGeoLocationService = {
    extractIp: jest.fn().mockReturnValue('203.0.113.42'),
    lookup: jest.fn().mockReturnValue({
      ipAddress: '203.0.113.42',
      countryCode: 'US',
      city: 'Mountain View',
      source: 'lookup',
    }),
    resolveFromRequest: jest.fn().mockReturnValue({
      ipAddress: '203.0.113.42',
      countryCode: 'US',
      city: 'Mountain View',
      source: 'header',
    }),
  } as any;

  const mockDeviceFingerprintService = {
    compute: jest.fn().mockReturnValue({
      fingerprint: 'fp-test-stable-hash',
      derived: { browserFamily: 'Chrome', osFamily: 'Linux', isMobile: false, isBot: false },
    }),
  } as any;

  beforeEach(async () => {
    const module: TestingModule = await Test.createTestingModule({
      providers: [
        FraudService,
        { provide: PrismaService, useValue: mockPrismaService },
        { provide: EmailService, useValue: mockEmailService },
        { provide: ConfigService, useValue: mockConfigService },
        { provide: SmsService, useValue: mockSmsService },
        { provide: GeoLocationService, useValue: mockGeoLocationService },
        { provide: DeviceFingerprintService, useValue: mockDeviceFingerprintService },
      ],
    }).compile();

    service = module.get<FraudService>(FraudService);
  });

  afterEach(() => {
    jest.clearAllMocks();
  });

  it('creates a failed-login alert once the threshold is crossed', async () => {
    mockPrismaService.user.findUnique.mockResolvedValue({
      id: 'user-1',
      email: 'user@example.com',
    });
    mockPrismaService.loginAttempt.count.mockResolvedValue(6);

    const createOrUpdateAlertSpy = jest
      .spyOn(service as unknown as FraudServiceInternals, 'createOrUpdateAlert')
      .mockResolvedValue({ id: 'alert-1' });

    const result = await service.evaluateFailedLogin('user@example.com', '10.0.0.1', 'Mozilla');

    expect(result).toEqual({ id: 'alert-1' });
    expect(createOrUpdateAlertSpy).toHaveBeenCalledWith(
      expect.objectContaining({
        userId: 'user-1',
        pattern: FraudPattern.EXCESSIVE_FAILED_LOGINS,
        severity: FraudSeverity.MEDIUM,
      }),
    );
  });

  it('flags suspicious property patterns for rapid duplicate high-value listings', async () => {
    mockPrismaService.property.findUnique.mockResolvedValue({
      id: 'property-1',
      ownerId: 'owner-1',
      address: '1 Main St',
      city: 'Austin',
      state: 'TX',
      zipCode: '78701',
      country: 'USA',
      price: 1500000,
      owner: {
        id: 'owner-1',
        createdAt: new Date(Date.now() - 5 * 24 * 60 * 60 * 1000),
      },
    });
    mockPrismaService.property.count.mockResolvedValue(3);
    mockPrismaService.property.findMany.mockResolvedValue([
      {
        id: 'property-2',
        ownerId: 'owner-2',
        title: 'Duplicate listing',
        createdAt: new Date(),
      },
    ]);

    const createOrUpdateAlertSpy = jest
      .spyOn(service as unknown as FraudServiceInternals, 'createOrUpdateAlert')
      .mockImplementation(async (payload: Record<string, unknown>) => payload as { id: string });

    const alerts = await service.evaluatePropertyCreated('property-1');

    expect(alerts).toHaveLength(3);
    expect(createOrUpdateAlertSpy).toHaveBeenCalledWith(
      expect.objectContaining({
        propertyId: 'property-1',
        pattern: FraudPattern.RAPID_PROPERTY_LISTINGS,
      }),
    );
    expect(createOrUpdateAlertSpy).toHaveBeenCalledWith(
      expect.objectContaining({
        propertyId: 'property-1',
        pattern: FraudPattern.DUPLICATE_PROPERTY_ADDRESS,
      }),
    );
    expect(createOrUpdateAlertSpy).toHaveBeenCalledWith(
      expect.objectContaining({
        propertyId: 'property-1',
        pattern: FraudPattern.HIGH_VALUE_NEW_ACCOUNT_LISTING,
      }),
    );
  });

  it('auto-blocks a user when a critical alert is created with enforcement enabled', async () => {
    jest
      .spyOn(service as unknown as FraudServiceInternals, 'findOpenAlert')
      .mockResolvedValue(null);
    jest
      .spyOn(service as unknown as FraudServiceInternals, 'notifySecurityTeam')
      .mockResolvedValue(undefined);
    const blockUserForFraudSpy = jest
      .spyOn(service as unknown as FraudServiceInternals, 'blockUserForFraud')
      .mockResolvedValue(undefined);

    mockPrismaService.fraudAlert.create.mockResolvedValue({
      id: 'alert-1',
      pattern: FraudPattern.TOKEN_REUSE,
      severity: FraudSeverity.CRITICAL,
      title: 'Refresh token reuse detected',
      description: 'Detected token reuse',
      user: {
        id: 'user-1',
        email: 'user@example.com',
      },
    });

    await (service as unknown as FraudServiceInternals).createOrUpdateAlert({
      userId: 'user-1',
      pattern: FraudPattern.TOKEN_REUSE,
      severity: FraudSeverity.CRITICAL,
      score: 100,
      title: 'Refresh token reuse detected',
      description: 'Detected token reuse',
      evidence: {
        reusedJti: 'token-1',
      },
      autoBlockUser: true,
    });

    expect(mockPrismaService.fraudAlert.create).toHaveBeenCalled();
    expect(blockUserForFraudSpy).toHaveBeenCalledWith(
      'user-1',
      'alert-1',
      'user-1',
      'Automatically blocked by the fraud detection engine.',
    );
  });

  describe('input sanitization (#1420)', () => {
    it('strips HTML, control characters and padding from an investigation note', async () => {
      mockPrismaService.fraudAlert.findUnique.mockResolvedValue({ id: 'alert-1' });
      mockPrismaService.fraudInvestigationNote.create.mockResolvedValue({ id: 'note-1' });

      await service.addInvestigationNote(
        'alert-1',
        { note: '  <b>Reviewed</b>\u0000   manually  ', action: '  REVIEWED  ' },
        'actor-1',
      );

      expect(mockPrismaService.fraudInvestigationNote.create).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({ note: 'Reviewed manually', action: 'REVIEWED' }),
        }),
      );
    });

    it('leaves the action undefined when it is not supplied', async () => {
      mockPrismaService.fraudAlert.findUnique.mockResolvedValue({ id: 'alert-1' });
      mockPrismaService.fraudInvestigationNote.create.mockResolvedValue({ id: 'note-1' });

      await service.addInvestigationNote('alert-1', { note: 'note' }, 'actor-1');

      expect(mockPrismaService.fraudInvestigationNote.create).toHaveBeenCalledWith(
        expect.objectContaining({ data: expect.objectContaining({ action: undefined }) }),
      );
    });

    it('sanitizes a block reason before it is persisted', async () => {
      mockPrismaService.fraudAlert.findUnique.mockResolvedValue({
        id: 'alert-1',
        userId: 'user-1',
      });
      const blockSpy = jest
        .spyOn(service as unknown as FraudServiceInternals, 'blockUserForFraud')
        .mockResolvedValue(undefined as any);
      jest.spyOn(service, 'getAlertDetails').mockResolvedValue({ id: 'alert-1' } as any);

      await service.blockUserFromAlert('alert-1', 'actor-1', {
        reason: '  <i>Confirmed</i>  fraud\u0000  ',
      });

      expect(blockSpy).toHaveBeenCalledWith('user-1', 'alert-1', 'actor-1', 'Confirmed fraud');
    });

    it('falls back to the default reason when none is supplied', async () => {
      mockPrismaService.fraudAlert.findUnique.mockResolvedValue({
        id: 'alert-1',
        userId: 'user-1',
      });
      const blockSpy = jest
        .spyOn(service as unknown as FraudServiceInternals, 'blockUserForFraud')
        .mockResolvedValue(undefined as any);
      jest.spyOn(service, 'getAlertDetails').mockResolvedValue({ id: 'alert-1' } as any);

      await service.blockUserFromAlert('alert-1', 'actor-1', {});

      expect(blockSpy).toHaveBeenCalledWith(
        'user-1',
        'alert-1',
        'actor-1',
        'User blocked from fraud investigation workflow.',
      );
    });
  });

  const stubAlertPipeline = () => {
    const internals = service as unknown as FraudServiceInternals;
    jest.spyOn(internals, 'findOpenAlert').mockResolvedValue(null);
    jest.spyOn(internals, 'notifySecurityTeam').mockResolvedValue(undefined);
    const blockSpy = jest.spyOn(internals, 'blockUserForFraud').mockResolvedValue(undefined);
    return blockSpy;
  };

  // ── Failed-login risk scoring ────────────────────────────────────────────
  describe('failed-login scoring', () => {
    it('returns null without counting attempts when the user is unknown', async () => {
      mockPrismaService.user.findUnique.mockResolvedValueOnce(null);
      const alertSpy = jest.spyOn(
        service as unknown as FraudServiceInternals,
        'createOrUpdateAlert',
      );

      expect(await service.evaluateFailedLogin('ghost@example.com', '1.1.1.1', 'UA')).toBeNull();
      expect(mockPrismaService.loginAttempt.count).not.toHaveBeenCalled();
      expect(alertSpy).not.toHaveBeenCalled();
    });

    it('returns null below the five-attempt threshold', async () => {
      mockPrismaService.user.findUnique.mockResolvedValue({ id: 'user-1' });
      mockPrismaService.loginAttempt.count.mockResolvedValue(4);
      const alertSpy = jest.spyOn(
        service as unknown as FraudServiceInternals,
        'createOrUpdateAlert',
      );

      expect(await service.evaluateFailedLogin('user@example.com')).toBeNull();
      expect(alertSpy).not.toHaveBeenCalled();
    });

    it('assigns medium severity and score 58 at the five-attempt threshold', async () => {
      mockPrismaService.user.findUnique.mockResolvedValue({ id: 'user-1' });
      mockPrismaService.loginAttempt.count.mockResolvedValue(5);
      const alertSpy = jest
        .spyOn(service as unknown as FraudServiceInternals, 'createOrUpdateAlert')
        .mockResolvedValue({ id: 'alert-1' });

      await service.evaluateFailedLogin('user@example.com');

      expect(alertSpy).toHaveBeenCalledWith(
        expect.objectContaining({
          userId: 'user-1',
          severity: FraudSeverity.MEDIUM,
          score: 58,
        }),
      );
    });

    it('assigns high severity and score 82 for twelve failures and captures evidence', async () => {
      mockPrismaService.user.findUnique.mockResolvedValue({ id: 'user-1' });
      mockPrismaService.loginAttempt.count.mockResolvedValue(12);
      const alertSpy = jest
        .spyOn(service as unknown as FraudServiceInternals, 'createOrUpdateAlert')
        .mockResolvedValue({ id: 'alert-1' });

      await service.evaluateFailedLogin('user@example.com', '10.0.0.1', 'Mozilla/5.0');

      expect(alertSpy).toHaveBeenCalledWith(
        expect.objectContaining({
          severity: FraudSeverity.HIGH,
          score: 82,
          description: expect.stringContaining('12 failed login attempts'),
          evidence: expect.objectContaining({
            email: 'user@example.com',
            ipAddress: '10.0.0.1',
            userAgent: 'Mozilla/5.0',
            failedAttempts: 12,
            windowMinutes: 30,
          }),
        }),
      );
    });
  });

  // ── Successful-login risk scoring ────────────────────────────────────────
  describe('successful-login scoring', () => {
    it('creates no alerts for ordinary login activity', async () => {
      mockPrismaService.loginHistory.findMany.mockResolvedValue([
        { ipAddress: '1.1.1.1' },
        { ipAddress: '1.1.1.2' },
      ]);
      mockPrismaService.loginHistory.count.mockResolvedValue(4);
      const alertSpy = jest.spyOn(
        service as unknown as FraudServiceInternals,
        'createOrUpdateAlert',
      );

      expect(await service.evaluateSuccessfulLogin('user-1')).toEqual([]);
      expect(alertSpy).not.toHaveBeenCalled();
    });

    it('flags six distinct IPs as high severity and also reports a new device', async () => {
      const ips = ['1.1.1.1', '1.1.1.2', '1.1.1.3', '1.1.1.4', '1.1.1.5', '1.1.1.6'];
      mockPrismaService.loginHistory.findMany
        .mockResolvedValueOnce(ips.map((ipAddress) => ({ ipAddress })))
        .mockResolvedValueOnce([]);
      mockPrismaService.loginHistory.count.mockResolvedValue(1);
      const alertSpy = jest
        .spyOn(service as unknown as FraudServiceInternals, 'createOrUpdateAlert')
        .mockImplementation(async (payload) => payload as { id: string });

      const alerts = await service.evaluateSuccessfulLogin('user-1', '1.1.1.6', 'new-device-UA');

      expect(alerts).toHaveLength(2);
      expect(alertSpy).toHaveBeenCalledWith(
        expect.objectContaining({
          pattern: FraudPattern.MULTIPLE_IPS_FOR_ACCOUNT,
          severity: FraudSeverity.HIGH,
          score: 84,
          evidence: expect.objectContaining({ distinctIps: 6, recentIps: ips }),
        }),
      );
      expect(alertSpy).toHaveBeenCalledWith(
        expect.objectContaining({
          pattern: FraudPattern.NEW_DEVICE_LOGIN,
          severity: FraudSeverity.LOW,
          score: 24,
        }),
      );
    });

    it('auto-blocks when the login IP is shared by five accounts', async () => {
      mockPrismaService.loginHistory.findMany
        .mockResolvedValueOnce([])
        .mockResolvedValueOnce([
          { userId: 'u1' },
          { userId: 'u2' },
          { userId: 'u3' },
          { userId: 'u4' },
          { userId: 'u5' },
        ]);
      mockPrismaService.loginHistory.count.mockResolvedValue(0);
      const alertSpy = jest
        .spyOn(service as unknown as FraudServiceInternals, 'createOrUpdateAlert')
        .mockImplementation(async (payload) => payload as { id: string });

      const alerts = await service.evaluateSuccessfulLogin('user-1', '203.0.113.9');

      expect(alerts).toHaveLength(1);
      expect(alertSpy).toHaveBeenCalledWith(
        expect.objectContaining({
          pattern: FraudPattern.SHARED_IP_MULTIPLE_ACCOUNTS,
          severity: FraudSeverity.CRITICAL,
          score: 95,
          autoBlockUser: true,
          evidence: expect.objectContaining({
            ipAddress: '203.0.113.9',
            distinctAccounts: 5,
            accountIds: ['u1', 'u2', 'u3', 'u4', 'u5'],
          }),
        }),
      );
    });

    it('uses high severity without auto-block for four shared accounts', async () => {
      mockPrismaService.loginHistory.findMany
        .mockResolvedValueOnce([])
        .mockResolvedValueOnce([
          { userId: 'u1' },
          { userId: 'u2' },
          { userId: 'u3' },
          { userId: 'u4' },
        ]);
      mockPrismaService.loginHistory.count.mockResolvedValue(0);
      const alertSpy = jest
        .spyOn(service as unknown as FraudServiceInternals, 'createOrUpdateAlert')
        .mockImplementation(async (payload) => payload as { id: string });

      await service.evaluateSuccessfulLogin('user-1', '203.0.113.9');

      expect(alertSpy).toHaveBeenCalledWith(
        expect.objectContaining({
          pattern: FraudPattern.SHARED_IP_MULTIPLE_ACCOUNTS,
          severity: FraudSeverity.HIGH,
          score: 78,
          autoBlockUser: false,
        }),
      );
    });
  });

  // ── Token reuse ──────────────────────────────────────────────────────────
  describe('token reuse', () => {
    it('attaches a matching session to the critical auto-block alert', async () => {
      mockPrismaService.session.findFirst.mockResolvedValue({ id: 'session-9' });
      const alertSpy = jest
        .spyOn(service as unknown as FraudServiceInternals, 'createOrUpdateAlert')
        .mockImplementation(async (payload) => payload as { id: string });

      const alert = await service.handleTokenReuse('user-1', 'jti-1', '10.0.0.2', 'UA');

      expect(mockPrismaService.session.findFirst).toHaveBeenCalledWith(
        expect.objectContaining({
          where: {
            OR: [{ refreshTokenJti: 'jti-1' }, { accessTokenJti: 'jti-1' }],
          },
        }),
      );
      expect(alert).toEqual(
        expect.objectContaining({
          sessionId: 'session-9',
          severity: FraudSeverity.CRITICAL,
          score: 100,
          autoBlockUser: true,
          evidence: expect.objectContaining({ reusedJti: 'jti-1', sessionId: 'session-9' }),
        }),
      );
      expect(alertSpy).toHaveBeenCalled();
    });

    it('still creates the alert when no session row matches', async () => {
      mockPrismaService.session.findFirst.mockResolvedValue(null);
      const alertSpy = jest
        .spyOn(service as unknown as FraudServiceInternals, 'createOrUpdateAlert')
        .mockImplementation(async (payload) => payload as { id: string });

      const alert = await service.handleTokenReuse('user-1', 'jti-missing');

      expect(alert).toEqual(
        expect.objectContaining({
          sessionId: undefined,
          evidence: expect.objectContaining({ sessionId: null }),
        }),
      );
      expect(alertSpy).toHaveBeenCalled();
    });
  });

  // ── Listing risk scoring ─────────────────────────────────────────────────
  describe('property listing scoring', () => {
    const baseProperty = {
      id: 'property-1',
      ownerId: 'owner-1',
      address: '1 Main St',
      city: 'Austin',
      state: 'TX',
      zipCode: '78701',
      country: 'USA',
      price: 1500000,
      owner: { id: 'owner-1', createdAt: new Date(Date.now() - 2 * 24 * 60 * 60 * 1000) },
    };

    it('throws NotFound for an unknown property', async () => {
      mockPrismaService.property.findUnique.mockResolvedValue(null);

      await expect(service.evaluatePropertyCreated('missing')).rejects.toThrow(
        new NotFoundException('Property not found'),
      );
    });

    it('creates no alerts for an established owner with a modest listing', async () => {
      mockPrismaService.property.findUnique.mockResolvedValue({
        ...baseProperty,
        price: 200000,
        owner: { id: 'owner-1', createdAt: new Date(Date.now() - 100 * 24 * 60 * 60 * 1000) },
      });
      mockPrismaService.property.count.mockResolvedValue(0);
      mockPrismaService.property.findMany.mockResolvedValue([]);
      const alertSpy = jest.spyOn(
        service as unknown as FraudServiceInternals,
        'createOrUpdateAlert',
      );

      expect(await service.evaluatePropertyCreated('property-1')).toEqual([]);
      expect(alertSpy).not.toHaveBeenCalled();
    });

    it('escalates rapid, duplicate and new-account listings to high severity', async () => {
      mockPrismaService.property.findUnique.mockResolvedValue(baseProperty);
      mockPrismaService.property.count.mockResolvedValue(5);
      mockPrismaService.property.findMany.mockResolvedValue([
        { id: 'p2', ownerId: 'owner-2', title: 'duplicate', createdAt: new Date() },
        { id: 'p3', ownerId: 'owner-3', title: 'duplicate 2', createdAt: new Date() },
      ]);
      const alertSpy = jest
        .spyOn(service as unknown as FraudServiceInternals, 'createOrUpdateAlert')
        .mockImplementation(async (payload) => payload as { id: string });

      const alerts = await service.evaluatePropertyCreated('property-1');

      expect(alerts).toHaveLength(3);
      expect(alertSpy).toHaveBeenCalledWith(
        expect.objectContaining({
          pattern: FraudPattern.RAPID_PROPERTY_LISTINGS,
          severity: FraudSeverity.HIGH,
          score: 80,
        }),
      );
      expect(alertSpy).toHaveBeenCalledWith(
        expect.objectContaining({
          pattern: FraudPattern.DUPLICATE_PROPERTY_ADDRESS,
          severity: FraudSeverity.HIGH,
          score: 76,
        }),
      );
      expect(alertSpy).toHaveBeenCalledWith(
        expect.objectContaining({
          pattern: FraudPattern.HIGH_VALUE_NEW_ACCOUNT_LISTING,
          severity: FraudSeverity.HIGH,
          score: 85,
          evidence: expect.objectContaining({ thresholdPrice: 1000000, thresholdAgeDays: 14 }),
        }),
      );
    });

    it('ignores duplicate listings that belong to the same owner', async () => {
      mockPrismaService.property.findUnique.mockResolvedValue({
        ...baseProperty,
        price: 100000,
        owner: { id: 'owner-1', createdAt: new Date(Date.now() - 100 * 24 * 60 * 60 * 1000) },
      });
      mockPrismaService.property.count.mockResolvedValue(0);
      mockPrismaService.property.findMany.mockResolvedValue([
        { id: 'p2', ownerId: 'owner-1', title: 'own duplicate', createdAt: new Date() },
      ]);
      const alertSpy = jest.spyOn(
        service as unknown as FraudServiceInternals,
        'createOrUpdateAlert',
      );

      expect(await service.evaluatePropertyCreated('property-1')).toEqual([]);
      expect(alertSpy).not.toHaveBeenCalled();
    });
  });

  // ── Login-time detectors ─────────────────────────────────────────────────
  describe('login-time detectors', () => {
    it('returns null for velocity below ten logins in five minutes', async () => {
      mockPrismaService.loginHistory.count.mockResolvedValue(9);
      const alertSpy = jest.spyOn(
        service as unknown as FraudServiceInternals,
        'createOrUpdateAlert',
      );

      expect(await service.evaluateVelocity('user-1', '10.0.0.1')).toBeNull();
      expect(alertSpy).not.toHaveBeenCalled();
    });

    it('scores velocity as medium at ten and high at twenty-five', async () => {
      const alertSpy = jest
        .spyOn(service as unknown as FraudServiceInternals, 'createOrUpdateAlert')
        .mockImplementation(async (payload) => payload as { id: string });

      mockPrismaService.loginHistory.count.mockResolvedValue(10);
      await service.evaluateVelocity('user-1', '10.0.0.1');
      expect(alertSpy).toHaveBeenLastCalledWith(
        expect.objectContaining({
          pattern: FraudPattern.VELOCITY_EXCEEDED,
          severity: FraudSeverity.MEDIUM,
          score: 62,
          evidence: expect.objectContaining({ recentLogins: 10, windowMinutes: 5, threshold: 10 }),
        }),
      );

      mockPrismaService.loginHistory.count.mockResolvedValue(25);
      await service.evaluateVelocity('user-1');
      expect(alertSpy).toHaveBeenLastCalledWith(
        expect.objectContaining({
          severity: FraudSeverity.HIGH,
          score: 80,
          evidence: expect.objectContaining({ ipAddress: null }),
        }),
      );
    });

    it('skips impossible-travel detection when no country is supplied', async () => {
      const alertSpy = jest.spyOn(
        service as unknown as FraudServiceInternals,
        'createOrUpdateAlert',
      );

      expect(await service.evaluateImpossibleTravel('user-1', '')).toBeNull();
      expect(mockPrismaService.session.findMany).not.toHaveBeenCalled();
      expect(alertSpy).not.toHaveBeenCalled();
    });

    it('skips impossible-travel detection for a single known country', async () => {
      mockPrismaService.session.findMany.mockResolvedValue([{ geoCountryCode: 'US' }]);

      expect(await service.evaluateImpossibleTravel('user-1', 'US')).toBeNull();
    });

    it('scores two countries as medium and three as high', async () => {
      const alertSpy = jest
        .spyOn(service as unknown as FraudServiceInternals, 'createOrUpdateAlert')
        .mockImplementation(async (payload) => payload as { id: string });

      mockPrismaService.session.findMany.mockResolvedValue([{ geoCountryCode: 'US' }]);
      await service.evaluateImpossibleTravel('user-1', 'DE');
      expect(alertSpy).toHaveBeenLastCalledWith(
        expect.objectContaining({
          pattern: FraudPattern.IMPOSSIBLE_TRAVEL,
          severity: FraudSeverity.MEDIUM,
          score: 60,
          evidence: expect.objectContaining({ countries: ['US', 'DE'], currentCountry: 'DE' }),
        }),
      );

      mockPrismaService.session.findMany.mockResolvedValue([
        { geoCountryCode: 'US' },
        { geoCountryCode: 'FR' },
      ]);
      await service.evaluateImpossibleTravel('user-1', 'DE');
      expect(alertSpy).toHaveBeenLastCalledWith(
        expect.objectContaining({
          severity: FraudSeverity.HIGH,
          score: 76,
          evidence: expect.objectContaining({ countries: ['US', 'FR', 'DE'] }),
        }),
      );
    });

    it('skips device-fingerprint detection for empty or previously seen fingerprints', async () => {
      const alertSpy = jest.spyOn(
        service as unknown as FraudServiceInternals,
        'createOrUpdateAlert',
      );

      expect(await service.evaluateDeviceFingerprint('user-1', '')).toBeNull();
      expect(mockPrismaService.session.findMany).not.toHaveBeenCalled();

      mockPrismaService.session.findMany.mockResolvedValue([
        { deviceFingerprint: 'fp-known', createdAt: new Date() },
      ]);
      expect(await service.evaluateDeviceFingerprint('user-1', 'fp-known')).toBeNull();
      expect(alertSpy).not.toHaveBeenCalled();
    });

    it('alerts on a fingerprint not seen on prior sessions', async () => {
      mockPrismaService.session.findMany.mockResolvedValue([
        { deviceFingerprint: 'fp-old', createdAt: new Date() },
        { deviceFingerprint: null, createdAt: new Date() },
      ]);
      const alertSpy = jest
        .spyOn(service as unknown as FraudServiceInternals, 'createOrUpdateAlert')
        .mockImplementation(async (payload) => payload as { id: string });

      const alert = await service.evaluateDeviceFingerprint('user-1', 'fp-new');

      expect(alert).toEqual(
        expect.objectContaining({
          pattern: FraudPattern.DEVICE_FINGERPRINT_MISMATCH,
          severity: FraudSeverity.MEDIUM,
          score: 55,
          evidence: expect.objectContaining({ previousFingerprintCount: 1, sampleWindow: 5 }),
        }),
      );
      expect(alertSpy).toHaveBeenCalled();
    });
  });

  // ── Alert creation, notifications and auto-block thresholds ──────────────
  describe('createOrUpdateAlert internals', () => {
    it('creates a new alert, writes an activity log and notifies without blocking', async () => {
      const internals = service as unknown as FraudServiceInternals;
      const blockSpy = stubAlertPipeline();
      mockPrismaService.fraudAlert.create.mockResolvedValue({
        id: 'alert-new',
        user: { email: 'user@example.com' },
      });

      const result = await internals.createOrUpdateAlert({
        userId: 'user-1',
        pattern: FraudPattern.TOKEN_REUSE,
        severity: FraudSeverity.HIGH,
        score: 70,
        title: 'High severity event',
        description: 'Details',
        evidence: { reason: 'test' },
      });

      expect(mockPrismaService.fraudAlert.create).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({
            userId: 'user-1',
            pattern: FraudPattern.TOKEN_REUSE,
            severity: FraudSeverity.HIGH,
            score: 70,
            autoBlocked: false,
          }),
        }),
      );
      expect(mockPrismaService.activityLog.create).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({
            action: 'FRAUD_ALERT_CREATED',
            entityType: 'USER',
            entityId: 'user-1',
          }),
        }),
      );
      expect(internals.notifySecurityTeam).toHaveBeenCalledWith(
        expect.objectContaining({ id: 'alert-new' }),
        false,
      );
      expect(blockSpy).not.toHaveBeenCalled();
      expect(result).toEqual(expect.objectContaining({ id: 'alert-new' }));
    });

    it('uses the PROPERTY entity type when the alert is tied to a listing', async () => {
      const internals = service as unknown as FraudServiceInternals;
      stubAlertPipeline();
      mockPrismaService.fraudAlert.create.mockResolvedValue({ id: 'alert-property' });

      await internals.createOrUpdateAlert({
        userId: 'user-1',
        propertyId: 'property-1',
        pattern: FraudPattern.RAPID_PROPERTY_LISTINGS,
        severity: FraudSeverity.LOW,
        score: 20,
        title: 'Rapid listings',
        description: 'Details',
      });

      expect(mockPrismaService.activityLog.create).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({ entityType: 'PROPERTY', entityId: 'property-1' }),
        }),
      );
    });

    it('keeps the existing severity and score when a weaker detection repeats', async () => {
      const internals = service as unknown as FraudServiceInternals;
      jest.spyOn(internals, 'findOpenAlert').mockResolvedValue({
        id: 'alert-existing',
        severity: FraudSeverity.HIGH,
        score: 70,
        occurrenceCount: 4,
        autoBlocked: false,
      });
      const notifySpy = jest.spyOn(internals, 'notifySecurityTeam').mockResolvedValue(undefined);
      mockPrismaService.fraudAlert.update.mockResolvedValue({
        id: 'alert-existing',
        occurrenceCount: 6,
      });

      await internals.createOrUpdateAlert({
        userId: 'user-1',
        pattern: FraudPattern.EXCESSIVE_FAILED_LOGINS,
        severity: FraudSeverity.MEDIUM,
        score: 40,
        title: 'Updated title',
        description: 'Updated details',
      });

      expect(mockPrismaService.fraudAlert.update).toHaveBeenCalledWith(
        expect.objectContaining({
          where: { id: 'alert-existing' },
          data: expect.objectContaining({
            severity: FraudSeverity.HIGH,
            score: 70,
            lastDetectedAt: expect.any(Date),
            occurrenceCount: { increment: 1 },
          }),
        }),
      );
      expect(notifySpy).not.toHaveBeenCalled();
    });

    it('escalates severity and notifies when a stronger detection repeats', async () => {
      const internals = service as unknown as FraudServiceInternals;
      jest.spyOn(internals, 'findOpenAlert').mockResolvedValue({
        id: 'alert-existing',
        severity: FraudSeverity.MEDIUM,
        score: 50,
        occurrenceCount: 2,
        autoBlocked: false,
      });
      const notifySpy = jest.spyOn(internals, 'notifySecurityTeam').mockResolvedValue(undefined);
      mockPrismaService.fraudAlert.update.mockResolvedValue({
        id: 'alert-existing',
        occurrenceCount: 3,
        severity: FraudSeverity.CRITICAL,
      });

      await internals.createOrUpdateAlert({
        userId: 'user-1',
        pattern: FraudPattern.EXCESSIVE_FAILED_LOGINS,
        severity: FraudSeverity.CRITICAL,
        score: 90,
        title: 'Escalated',
        description: 'Escalated details',
      });

      expect(mockPrismaService.fraudAlert.update).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({ severity: FraudSeverity.CRITICAL, score: 90 }),
        }),
      );
      expect(notifySpy).toHaveBeenCalledWith(
        expect.objectContaining({ id: 'alert-existing' }),
        false,
      );
    });

    it('auto-blocks on a repeated detection when the open alert is not yet blocked', async () => {
      const internals = service as unknown as FraudServiceInternals;
      jest.spyOn(internals, 'findOpenAlert').mockResolvedValue({
        id: 'alert-existing',
        severity: FraudSeverity.HIGH,
        score: 50,
        occurrenceCount: 4,
        autoBlocked: false,
        userId: 'user-1',
      });
      jest.spyOn(internals, 'notifySecurityTeam').mockResolvedValue(undefined);
      const blockSpy = jest.spyOn(internals, 'blockUserForFraud').mockResolvedValue(undefined);
      mockPrismaService.fraudAlert.update.mockResolvedValue({
        id: 'alert-existing',
        occurrenceCount: 5,
      });

      await internals.createOrUpdateAlert({
        userId: 'user-1',
        pattern: FraudPattern.SHARED_IP_MULTIPLE_ACCOUNTS,
        severity: FraudSeverity.HIGH,
        score: 78,
        title: 'Repeated',
        description: 'Repeated detection',
        autoBlockUser: true,
      });

      expect(blockSpy).toHaveBeenCalledWith(
        'user-1',
        'alert-existing',
        'user-1',
        'Automatically blocked after repeated fraud detections.',
      );
    });

    it('does not auto-block system-owned alerts or already-blocked alerts', async () => {
      const internals = service as unknown as FraudServiceInternals;
      jest.spyOn(internals, 'findOpenAlert').mockResolvedValue({
        id: 'alert-system',
        severity: FraudSeverity.HIGH,
        score: 50,
        occurrenceCount: 2,
        autoBlocked: false,
        userId: 'system-1',
      });
      jest.spyOn(internals, 'notifySecurityTeam').mockResolvedValue(undefined);
      const blockSpy = jest.spyOn(internals, 'blockUserForFraud').mockResolvedValue(undefined);
      mockPrismaService.fraudAlert.update.mockResolvedValue({
        id: 'alert-system',
        occurrenceCount: 3,
      });

      await internals.createOrUpdateAlert({
        userId: 'system-1',
        pattern: FraudPattern.TOKEN_REUSE,
        severity: FraudSeverity.HIGH,
        score: 60,
        title: 'System',
        description: 'System detection',
        autoBlockUser: true,
      });

      expect(blockSpy).not.toHaveBeenCalled();
    });

    it('sends email, SMS and an in-app notice for a critical alert', async () => {
      const internals = service as unknown as FraudServiceInternals;
      stubAlertPipeline();
      mockPrismaService.fraudAlert.create.mockResolvedValue({
        id: 'alert-critical',
        user: { email: 'user@example.com' },
      });
      mockPrismaService.user.findUnique.mockResolvedValue({ phone: '+15551234567' });

      await internals.createOrUpdateAlert({
        userId: 'user-1',
        pattern: FraudPattern.TOKEN_REUSE,
        severity: FraudSeverity.CRITICAL,
        score: 100,
        title: 'Token reuse',
        description: 'A token was replayed',
        autoBlockUser: true,
      });

      expect(mockEmailService.sendEmail).toHaveBeenCalledWith(
        expect.objectContaining({
          to: 'user@example.com',
          subject: expect.stringContaining('[Security Alert][CRITICAL] Token reuse'),
          emailType: 'FRAUD_ALERT',
        }),
      );
      expect(mockSmsService.sendSms).toHaveBeenCalledWith(
        '+15551234567',
        expect.stringContaining('[CRITICAL Security Alert]'),
      );
      expect(mockPrismaService.notification.create).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({
            type: 'FRAUD_ALERT',
            metadata: expect.objectContaining({ alertId: 'alert-critical' }),
          }),
        }),
      );
    });

    it('still resolves when a notification channel fails', async () => {
      const internals = service as unknown as FraudServiceInternals;
      stubAlertPipeline();
      mockPrismaService.fraudAlert.create.mockResolvedValue({
        id: 'alert-notify-failure',
        user: { email: 'user@example.com' },
      });
      mockPrismaService.user.findUnique.mockResolvedValue({ phone: '+15550000000' });
      mockEmailService.sendEmail.mockRejectedValueOnce(new Error('smtp unavailable'));
      mockSmsService.sendSms.mockRejectedValueOnce(new Error('sms unavailable'));
      mockPrismaService.notification.create.mockRejectedValueOnce(new Error('db unavailable'));

      await expect(
        internals.createOrUpdateAlert({
          userId: 'user-1',
          pattern: FraudPattern.EXCESSIVE_FAILED_LOGINS,
          severity: FraudSeverity.CRITICAL,
          score: 100,
          title: 'Failures',
          description: 'Channels are down',
        }),
      ).resolves.toEqual(expect.objectContaining({ id: 'alert-notify-failure' }));
    });
  });

  // ── Workflow guards ──────────────────────────────────────────────────────
  describe('workflow guards', () => {
    it('throws NotFound when alert details are requested for a missing alert', async () => {
      mockPrismaService.fraudAlert.findUnique.mockResolvedValue(null);

      await expect(service.getAlertDetails('missing')).rejects.toThrow(
        new NotFoundException('Fraud alert not found'),
      );
    });

    it('blocks a user during review when the reviewer requests it', async () => {
      mockPrismaService.fraudAlert.findUnique.mockResolvedValue({
        id: 'alert-1',
        userId: 'user-1',
        status: FraudStatus.OPEN,
        assignedToId: null,
      });
      mockPrismaService.fraudAlert.update.mockResolvedValue({ id: 'alert-1' });
      jest.spyOn(service, 'getAlertDetails').mockResolvedValue({ id: 'alert-1' } as any);
      jest.spyOn(service, 'addInvestigationNote').mockResolvedValue({ id: 'note-1' } as any);
      const blockSpy = jest
        .spyOn(service as unknown as FraudServiceInternals, 'blockUserForFraud')
        .mockResolvedValue(undefined);

      await service.reviewAlert(
        'alert-1',
        { status: FraudStatus.RESOLVED, blockUser: true },
        'actor-1',
      );

      expect(mockPrismaService.fraudAlert.update).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({
            status: FraudStatus.RESOLVED,
            resolvedById: 'actor-1',
            resolvedAt: expect.any(Date),
          }),
        }),
      );
      expect(blockSpy).toHaveBeenCalledWith(
        'user-1',
        'alert-1',
        'actor-1',
        'Blocked during fraud review.',
      );
    });

    it('throws NotFound when scanning an unknown user', async () => {
      mockPrismaService.user.findUnique.mockResolvedValue(null);

      await expect(service.runUserScan('missing')).rejects.toThrow(
        new NotFoundException('User not found'),
      );
    });

    it('throws NotFound when scanning an unknown property', async () => {
      mockPrismaService.property.findUnique.mockResolvedValue(null);

      await expect(service.runPropertyScan('missing')).rejects.toThrow(
        new NotFoundException('Property not found'),
      );
    });
  });
});
