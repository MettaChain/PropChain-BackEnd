import { TrackingService } from './tracking.service';
import { PrismaService } from '../database/prisma.service';

function makeService(prismaOverrides: Partial<Record<string, any>> = {}) {
  const prisma: any = {
    linkClick: {
      create: jest.fn().mockResolvedValue({ id: 'click-1' }),
      groupBy: jest.fn().mockResolvedValue([]),
    },
    emailEngagement: {
      update: jest.fn().mockResolvedValue({ id: 'eng-1', openedAt: new Date() }),
      create: jest.fn().mockResolvedValue({ id: 'eng-1' }),
      count: jest.fn().mockResolvedValue(0),
    },
    ...prismaOverrides,
  };
  return {
    service: new TrackingService(prisma as unknown as PrismaService),
    prisma,
  };
}

describe('TrackingService', () => {
  it('should be defined', () => {
    const { service } = makeService();
    expect(service).toBeDefined();
  });

  // ─── trackClick ────────────────────────────────────────────────────────────

  describe('trackClick', () => {
    it('creates a link click record with the given URL', async () => {
      const { service, prisma } = makeService();
      prisma.linkClick.create.mockResolvedValue({ id: 'click-1', url: 'https://example.com' });

      const result = await service.trackClick(
        'https://example.com',
        'u-1',
        '127.0.0.1',
        'Mozilla/5.0',
      );

      expect(result.url).toBe('https://example.com');
      expect(prisma.linkClick.create).toHaveBeenCalledWith({
        data: {
          url: 'https://example.com',
          userId: 'u-1',
          ipAddress: '127.0.0.1',
          userAgent: 'Mozilla/5.0',
        },
      });
    });

    it('tracks a click without optional fields (anonymous user)', async () => {
      const { service, prisma } = makeService();
      prisma.linkClick.create.mockResolvedValue({ id: 'click-2', url: 'https://anon.com' });

      await service.trackClick('https://anon.com');

      expect(prisma.linkClick.create).toHaveBeenCalledWith({
        data: {
          url: 'https://anon.com',
          userId: undefined,
          ipAddress: undefined,
          userAgent: undefined,
        },
      });
    });
  });

  // ─── trackEmailOpen ────────────────────────────────────────────────────────

  describe('trackEmailOpen', () => {
    it('updates emailEngagement with openedAt timestamp', async () => {
      const { service, prisma } = makeService();
      await service.trackEmailOpen('track-123', '10.0.0.1', 'Mozilla');

      expect(prisma.emailEngagement.update).toHaveBeenCalledWith({
        where: { trackingId: 'track-123' },
        data: expect.objectContaining({
          openedAt: expect.any(Date),
          ipAddress: '10.0.0.1',
          userAgent: 'Mozilla',
        }),
      });
    });

    it('silently ignores when trackingId is not found (Prisma throws)', async () => {
      const { service, prisma } = makeService();
      prisma.emailEngagement.update.mockRejectedValue(new Error('Record not found'));

      // Should not throw
      await expect(service.trackEmailOpen('nonexistent')).resolves.toBeUndefined();
    });

    it('tracks an open without optional IP and user-agent', async () => {
      const { service, prisma } = makeService();
      await service.trackEmailOpen('track-456');

      expect(prisma.emailEngagement.update).toHaveBeenCalledWith({
        where: { trackingId: 'track-456' },
        data: expect.objectContaining({ openedAt: expect.any(Date) }),
      });
    });
  });

  // ─── createEmailEngagement ────────────────────────────────────────────────

  describe('createEmailEngagement', () => {
    it('creates a new email engagement record', async () => {
      const { service, prisma } = makeService();
      prisma.emailEngagement.create.mockResolvedValue({ id: 'eng-1', userId: 'u-1' });

      const result = await service.createEmailEngagement('u-1', 'WELCOME', 'tid-abc');

      expect(result.id).toBe('eng-1');
      expect(prisma.emailEngagement.create).toHaveBeenCalledWith({
        data: { userId: 'u-1', emailType: 'WELCOME', trackingId: 'tid-abc' },
      });
    });
  });

  // ─── getClickStats ────────────────────────────────────────────────────────

  describe('getClickStats', () => {
    it('returns empty array when no clicks recorded', async () => {
      const { service } = makeService();
      const result = await service.getClickStats();
      expect(result).toEqual([]);
    });

    it('maps groupBy result to { url, clicks } objects', async () => {
      const { service, prisma } = makeService();
      prisma.linkClick.groupBy.mockResolvedValue([
        { url: 'https://a.com', _count: { _all: 5 } },
        { url: 'https://b.com', _count: { _all: 3 } },
      ]);

      const result = await service.getClickStats();

      expect(result).toEqual([
        { url: 'https://a.com', clicks: 5 },
        { url: 'https://b.com', clicks: 3 },
      ]);
    });

    it('queries top 10 URLs ordered by click count descending', async () => {
      const { service, prisma } = makeService();
      await service.getClickStats();

      expect(prisma.linkClick.groupBy).toHaveBeenCalledWith(
        expect.objectContaining({
          take: 10,
          orderBy: { _count: { url: 'desc' } },
        }),
      );
    });
  });

  // ─── getEmailStats ────────────────────────────────────────────────────────

  describe('getEmailStats', () => {
    it('returns zero openRate when no emails sent', async () => {
      const { service } = makeService();
      const result = await service.getEmailStats();
      expect(result.openRate).toBe(0);
      expect(result.totalSent).toBe(0);
      expect(result.totalOpened).toBe(0);
    });

    it('calculates openRate correctly', async () => {
      const { service, prisma } = makeService();
      prisma.emailEngagement.count
        .mockResolvedValueOnce(100) // totalSent
        .mockResolvedValueOnce(40); // totalOpened

      const result = await service.getEmailStats();

      expect(result.totalSent).toBe(100);
      expect(result.totalOpened).toBe(40);
      expect(result.openRate).toBeCloseTo(40, 1);
    });

    it('openRate is 0 when no emails have been sent (guards division by zero)', async () => {
      const { service, prisma } = makeService();
      prisma.emailEngagement.count.mockResolvedValueOnce(0).mockResolvedValueOnce(0);

      const result = await service.getEmailStats();
      expect(result.openRate).toBe(0);
    });

    it('openRate is 100 when all sent emails were opened', async () => {
      const { service, prisma } = makeService();
      prisma.emailEngagement.count.mockResolvedValueOnce(50).mockResolvedValueOnce(50);

      const result = await service.getEmailStats();
      expect(result.openRate).toBeCloseTo(100, 1);
    });
  });
});
