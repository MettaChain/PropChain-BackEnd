import { SessionsService } from './sessions.service';
import { PrismaService } from '../database/prisma.service';
import { ConfigService } from '@nestjs/config';
import { ConflictException } from '@nestjs/common';

describe('SessionsService', () => {
  let service: SessionsService;
  let prisma: jest.Mocked<Partial<PrismaService>>;

  beforeEach(() => {
    prisma = {
      session: {
        count: jest.fn().mockResolvedValue(10),
        create: jest.fn(),
        findUnique: jest.fn().mockResolvedValue(null),
        findMany: jest.fn().mockResolvedValue([]),
        update: jest.fn(),
        updateMany: jest.fn(),
      } as any,
    };
    service = new SessionsService(
      prisma as unknown as PrismaService,
      { get: jest.fn().mockReturnValue(5) } as unknown as ConfigService,
    );
  });

  it('should be defined', () => {
    expect(service).toBeDefined();
  });

  it('createSession throws ConflictException when max sessions reached', async () => {
    await expect(service.createSession('user-1', 'jti-1', 'rjti-1')).rejects.toThrow(
      ConflictException,
    );
  });

  describe('session revocation broadcast (#1294)', () => {
    it('publishes the revoked session id', async () => {
      const scopedPrisma: any = {
        session: {
          findUnique: jest.fn().mockResolvedValue({ id: 'sess-1', userId: 'user-1' }),
          update: jest.fn().mockResolvedValue({ id: 'sess-1' }),
        },
      };
      const revocation = { publishRevoked: jest.fn().mockResolvedValue(undefined) };
      const scoped = new SessionsService(
        scopedPrisma as unknown as PrismaService,
        { get: jest.fn().mockReturnValue(5) } as unknown as ConfigService,
        revocation as any,
      );

      await scoped.revokeSession('user-1', 'sess-1');

      expect(revocation.publishRevoked).toHaveBeenCalledWith(['sess-1']);
    });

    it('publishes every revoked session id on revokeAllSessions', async () => {
      const scopedPrisma: any = {
        session: {
          findMany: jest.fn().mockResolvedValue([
            {
              id: 's1',
              userId: 'user-1',
              accessTokenJti: 'a1',
              refreshTokenJti: 'r1',
              expiresAt: new Date(),
            },
            {
              id: 's2',
              userId: 'user-1',
              accessTokenJti: 'a2',
              refreshTokenJti: 'r2',
              expiresAt: new Date(),
            },
          ]),
          updateMany: jest.fn().mockResolvedValue({ count: 2 }),
        },
        blacklistedToken: { createMany: jest.fn().mockResolvedValue({ count: 4 }) },
      };
      const revocation = { publishRevoked: jest.fn().mockResolvedValue(undefined) };
      const scoped = new SessionsService(
        scopedPrisma as unknown as PrismaService,
        { get: jest.fn().mockReturnValue(5) } as unknown as ConfigService,
        revocation as any,
      );

      await scoped.revokeAllSessions('user-1');

      expect(revocation.publishRevoked).toHaveBeenCalledWith(['s1', 's2']);
    });
  });

  describe('input sanitization', () => {
    const buildScoped = (session: any) => {
      const scopedPrisma: any = {
        session: {
          findUnique: jest.fn().mockResolvedValue(session),
          update: jest.fn().mockImplementation(({ data }) => ({ ...session, ...data })),
        },
      };
      return {
        prisma: scopedPrisma,
        service: new SessionsService(
          scopedPrisma as unknown as PrismaService,
          { get: jest.fn().mockReturnValue(5) } as unknown as ConfigService,
        ),
      };
    };

    const session = {
      id: 'sess-1',
      userId: 'user-1',
      accessTokenJti: 'a1',
      refreshTokenJti: 'r1',
      isRevoked: false,
      expiresAt: new Date(),
      createdAt: new Date(),
      lastActivityAt: new Date(),
    };

    it('strips HTML tags and trims the display name before persisting', async () => {
      const scoped = buildScoped(session);

      await scoped.service.updateSession('user-1', 'sess-1', {
        displayName: '  <b>My</b>   Laptop  ',
      });

      expect(scoped.prisma.session.update).toHaveBeenCalledWith(
        expect.objectContaining({ data: { displayName: 'My Laptop' } }),
      );
    });

    it('removes control characters from the display name', async () => {
      const scoped = buildScoped(session);

      await scoped.service.updateSession('user-1', 'sess-1', {
        displayName: 'Lap\u0000top',
      });

      expect(scoped.prisma.session.update).toHaveBeenCalledWith(
        expect.objectContaining({ data: { displayName: 'Laptop' } }),
      );
    });

    it('leaves the display name undefined when not provided', async () => {
      const scoped = buildScoped(session);

      await scoped.service.updateSession('user-1', 'sess-1', {});

      expect(scoped.prisma.session.update).toHaveBeenCalledWith(
        expect.objectContaining({ data: { displayName: undefined } }),
      );
    });

    it('normalises the session id route input before querying', async () => {
      const scoped = buildScoped(session);

      await scoped.service.getSession('  sess-1  ');

      expect(scoped.prisma.session.findUnique).toHaveBeenCalledWith({ where: { id: 'sess-1' } });
    });
  });
});

// Issue #1680 – session revocation/expiry and concurrent session handling

describe('SessionsService – revocation, expiry and concurrency (#1680)', () => {
  const makeSessionRow = (overrides: Partial<Record<string, unknown>> = {}) => ({
    id: 'sess-1',
    userId: 'user-1',
    accessTokenJti: 'ati-1',
    refreshTokenJti: 'rti-1',
    isRevoked: false,
    expiresAt: new Date(Date.now() + 86400_000),
    createdAt: new Date(),
    lastActivityAt: new Date(),
    ipAddress: null,
    userAgent: null,
    deviceInfo: null,
    geoLocation: null,
    displayName: null,
    ...overrides,
  });

  describe('createSession concurrent limit', () => {
    it('allows a session when count equals max minus one', async () => {
      const prisma: any = {
        session: {
          count: jest.fn().mockResolvedValue(4), // max is 5, so 4 is below limit
          create: jest.fn().mockResolvedValue(makeSessionRow()),
        },
      };
      const svc = new SessionsService(
        prisma as unknown as PrismaService,
        { get: jest.fn().mockReturnValue(5) } as unknown as ConfigService,
      );

      await expect(svc.createSession('user-1', 'jti-new', 'rjti-new')).resolves.toBeDefined();
      expect(prisma.session.create).toHaveBeenCalledTimes(1);
    });

    it('throws ConflictException at exactly the max concurrent sessions limit', async () => {
      const prisma: any = {
        session: {
          count: jest.fn().mockResolvedValue(5),
        },
      };
      const svc = new SessionsService(
        prisma as unknown as PrismaService,
        { get: jest.fn().mockReturnValue(5) } as unknown as ConfigService,
      );

      await expect(svc.createSession('user-1', 'jti-x', 'rjti-x')).rejects.toThrow(
        ConflictException,
      );
    });

    it('respects a custom max from config', async () => {
      const prisma: any = {
        session: { count: jest.fn().mockResolvedValue(1) },
      };
      const svc = new SessionsService(
        prisma as unknown as PrismaService,
        { get: jest.fn().mockReturnValue(1) } as unknown as ConfigService,
      );

      await expect(svc.createSession('user-1', 'jti-x', 'rjti-x')).rejects.toThrow(
        ConflictException,
      );
    });
  });

  describe('revokeSession', () => {
    it('marks a session as revoked', async () => {
      const prisma: any = {
        session: {
          findUnique: jest.fn().mockResolvedValue(makeSessionRow()),
          update: jest.fn().mockResolvedValue(makeSessionRow({ isRevoked: true })),
        },
      };
      const svc = new SessionsService(
        prisma as unknown as PrismaService,
        { get: jest.fn().mockReturnValue(5) } as unknown as ConfigService,
      );

      const result = await svc.revokeSession('user-1', 'sess-1');

      expect(prisma.session.update).toHaveBeenCalledWith(
        expect.objectContaining({
          where: { id: 'sess-1' },
          data: expect.objectContaining({ isRevoked: true }),
        }),
      );
      expect(result).toEqual(expect.objectContaining({ sessionId: 'sess-1' }));
    });

    it('throws NotFoundException when session does not exist', async () => {
      const { NotFoundException } = await import('@nestjs/common');
      const prisma: any = {
        session: { findUnique: jest.fn().mockResolvedValue(null) },
      };
      const svc = new SessionsService(
        prisma as unknown as PrismaService,
        { get: jest.fn().mockReturnValue(5) } as unknown as ConfigService,
      );

      await expect(svc.revokeSession('user-1', 'missing')).rejects.toThrow(NotFoundException);
    });
  });

  describe('isSessionValid', () => {
    it('returns false for a revoked session', async () => {
      const prisma: any = {
        session: {
          findUnique: jest.fn().mockResolvedValue(makeSessionRow({ isRevoked: true })),
        },
      };
      const svc = new SessionsService(
        prisma as unknown as PrismaService,
        { get: jest.fn().mockReturnValue(5) } as unknown as ConfigService,
      );

      expect(await svc.isSessionValid('sess-1')).toBe(false);
    });

    it('returns false for an expired session', async () => {
      const prisma: any = {
        session: {
          findUnique: jest
            .fn()
            .mockResolvedValue(makeSessionRow({ expiresAt: new Date(Date.now() - 1000) })),
        },
      };
      const svc = new SessionsService(
        prisma as unknown as PrismaService,
        { get: jest.fn().mockReturnValue(5) } as unknown as ConfigService,
      );

      expect(await svc.isSessionValid('sess-1')).toBe(false);
    });

    it('returns true for a valid, non-expired, non-revoked session', async () => {
      const prisma: any = {
        session: {
          findUnique: jest.fn().mockResolvedValue(makeSessionRow()),
        },
      };
      const svc = new SessionsService(
        prisma as unknown as PrismaService,
        { get: jest.fn().mockReturnValue(5) } as unknown as ConfigService,
      );

      expect(await svc.isSessionValid('sess-1')).toBe(true);
    });

    it('returns false when no session is found', async () => {
      const prisma: any = {
        session: { findUnique: jest.fn().mockResolvedValue(null) },
      };
      const svc = new SessionsService(
        prisma as unknown as PrismaService,
        { get: jest.fn().mockReturnValue(5) } as unknown as ConfigService,
      );

      expect(await svc.isSessionValid('no-such-id')).toBe(false);
    });
  });

  describe('cleanupExpiredSessions', () => {
    it('deletes only expired sessions and returns the count', async () => {
      const { deleteMany } = { deleteMany: jest.fn().mockResolvedValue({ count: 7 }) };
      const prisma: any = { session: { deleteMany } };
      const svc = new SessionsService(
        prisma as unknown as PrismaService,
        { get: jest.fn().mockReturnValue(5) } as unknown as ConfigService,
      );

      const removed = await svc.cleanupExpiredSessions();

      expect(removed).toBe(7);
      expect(deleteMany).toHaveBeenCalledWith(
        expect.objectContaining({
          where: expect.objectContaining({ expiresAt: expect.any(Object) }),
        }),
      );
    });
  });
});
