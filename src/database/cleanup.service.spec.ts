import * as fs from 'fs';
import { CleanupService, getLastCleanupSummary } from './cleanup.service';
import { PrismaService } from './prisma.service';

jest.mock('fs', () => {
  const actual = jest.requireActual('fs');
  return {
    ...actual,
    promises: {
      ...actual.promises,
      unlink: jest.fn().mockResolvedValue(undefined),
    },
  };
});

describe('CleanupService', () => {
  let service: CleanupService;
  let prisma: jest.Mocked<Partial<PrismaService>>;
  const originalEnv = process.env;
  const DAY_MS = 86_400_000;

  beforeEach(() => {
    process.env = { ...originalEnv };
    [
      'CLEANUP_BLACKLISTED_TOKEN_RETENTION_DAYS',
      'CLEANUP_PASSWORD_RESET_TOKEN_RETENTION_DAYS',
      'CLEANUP_SESSION_RETENTION_DAYS',
      'CLEANUP_LOGIN_HISTORY_RETENTION_DAYS',
      'CLEANUP_SEARCH_RETENTION_DAYS',
      'CLEANUP_WEBHOOK_LOG_DAYS',
      'CLEANUP_REQUESTLOG_DAYS',
      'CLEANUP_EXPORT_JOB_RETENTION_HOURS',
    ].forEach((key) => delete process.env[key]);
    (fs.promises.unlink as jest.Mock).mockReset().mockResolvedValue(undefined);

    prisma = {
      blacklistedToken: {
        findMany: jest.fn().mockResolvedValue([]),
        deleteMany: jest.fn().mockResolvedValue({ count: 0 }),
      } as any,
      passwordResetToken: {
        findMany: jest.fn().mockResolvedValue([]),
        deleteMany: jest.fn().mockResolvedValue({ count: 0 }),
      } as any,
      session: {
        findMany: jest.fn().mockResolvedValue([]),
        deleteMany: jest.fn().mockResolvedValue({ count: 0 }),
      } as any,
      loginHistory: {
        findMany: jest.fn().mockResolvedValue([]),
        deleteMany: jest.fn().mockResolvedValue({ count: 0 }),
      } as any,
      searchAnalytics: {
        findMany: jest.fn().mockResolvedValue([]),
        deleteMany: jest.fn().mockResolvedValue({ count: 0 }),
      } as any,
      searchHistory: {
        findMany: jest.fn().mockResolvedValue([]),
        deleteMany: jest.fn().mockResolvedValue({ count: 0 }),
      } as any,
      webhookDeliveryLog: {
        findMany: jest.fn().mockResolvedValue([]),
        deleteMany: jest.fn().mockResolvedValue({ count: 0 }),
      } as any,
      requestLog: {
        findMany: jest.fn().mockResolvedValue([]),
        deleteMany: jest.fn().mockResolvedValue({ count: 0 }),
      } as any,
      exportJob: {
        findMany: jest.fn().mockResolvedValue([]),
        deleteMany: jest.fn().mockResolvedValue({ count: 0 }),
      } as any,
    };
    service = new CleanupService(prisma as unknown as PrismaService);
  });

  afterEach(() => {
    process.env = originalEnv;
  });

  it('performCleanup returns summary with totalDeleted of 0 when no records exist', async () => {
    const summary = await service.performCleanup();
    expect(summary.totalDeleted).toBe(0);
    expect(summary.results).toHaveLength(9);
    expect(summary.results.map((r) => r.entity)).toEqual(
      expect.arrayContaining(['SearchAnalytics', 'SearchHistory']),
    );
  });

  it('prunes RequestLog rows on the CLEANUP_REQUESTLOG_DAYS window (#1296)', async () => {
    process.env.CLEANUP_REQUESTLOG_DAYS = '7';
    const requestLog = prisma.requestLog!;
    (requestLog.findMany as jest.Mock).mockResolvedValueOnce([{ id: 'r1' }, { id: 'r2' }]);
    (requestLog.deleteMany as jest.Mock).mockResolvedValueOnce({ count: 2 });

    const summary = await service.performCleanup();

    const row = summary.results.find((r) => r.entity === 'RequestLog');
    expect(row?.deleted).toBe(2);
  });

  it('prunes WebhookDeliveryLog rows on the CLEANUP_WEBHOOK_LOG_DAYS window (#1295)', async () => {
    process.env.CLEANUP_WEBHOOK_LOG_DAYS = '30';
    const logs = prisma.webhookDeliveryLog!;
    (logs.findMany as jest.Mock).mockResolvedValueOnce([{ id: 'w1' }]);
    (logs.deleteMany as jest.Mock).mockResolvedValueOnce({ count: 1 });

    const summary = await service.performCleanup();

    const row = summary.results.find((r) => r.entity === 'WebhookDeliveryLog');
    expect(row?.deleted).toBe(1);
  });

  it('getLastSummary returns null before any cleanup run', () => {
    const result = service.getLastSummary();
    expect(result).toBeNull();
  });

  it('deletes old SearchAnalytics and SearchHistory rows and returns their counts', async () => {
    process.env.CLEANUP_SEARCH_RETENTION_DAYS = '30';
    const searchAnalytics = prisma.searchAnalytics!;
    const searchHistory = prisma.searchHistory!;
    (searchAnalytics.findMany as jest.Mock).mockResolvedValueOnce([{ id: 'a1' }]);
    (searchAnalytics.deleteMany as jest.Mock).mockResolvedValueOnce({ count: 1 });
    (searchHistory.findMany as jest.Mock).mockResolvedValueOnce([{ id: 'h1' }, { id: 'h2' }]);
    (searchHistory.deleteMany as jest.Mock).mockResolvedValueOnce({ count: 2 });

    const summary = await service.performCleanup();

    const searchRow = summary.results.find((r) => r.entity === 'SearchAnalytics');
    const historyRow = summary.results.find((r) => r.entity === 'SearchHistory');
    expect(searchRow?.deleted).toBe(1);
    expect(historyRow?.deleted).toBe(2);
  });

  it('returns one result per entity in order and never deletes when nothing matches', async () => {
    const summary = await service.performCleanup();

    expect(summary.results.map((r) => r.entity)).toEqual([
      'BlacklistedToken',
      'PasswordResetToken',
      'Session',
      'LoginHistory',
      'SearchAnalytics',
      'SearchHistory',
      'WebhookDeliveryLog',
      'RequestLog',
      'ExportJob',
    ]);
    expect(summary.totalDeleted).toBe(0);
    expect(summary.totalDurationMs).toBeGreaterThanOrEqual(0);
    expect(new Date(summary.ranAt).toISOString()).toBe(summary.ranAt);
    expect(prisma.blacklistedToken!.deleteMany).not.toHaveBeenCalled();
    expect(prisma.exportJob!.deleteMany).not.toHaveBeenCalled();
  });

  it('computes per-entity cutoffs from configured and default retention windows', async () => {
    process.env.CLEANUP_BLACKLISTED_TOKEN_RETENTION_DAYS = '3';
    process.env.CLEANUP_SESSION_RETENTION_DAYS = '10';
    process.env.CLEANUP_EXPORT_JOB_RETENTION_HOURS = '12';

    const summary = await service.performCleanup();
    const nowMs = new Date(summary.ranAt).getTime();

    expect(prisma.blacklistedToken!.findMany).toHaveBeenCalledWith({
      where: { expiresAt: { lt: new Date(nowMs - 3 * DAY_MS) } },
      select: { id: true },
      take: 500,
    });
    expect(prisma.passwordResetToken!.findMany).toHaveBeenCalledWith({
      where: { expiresAt: { lt: new Date(nowMs - 1 * DAY_MS) } },
      select: { id: true },
      take: 500,
    });
    expect(prisma.session!.findMany).toHaveBeenCalledWith({
      where: {
        AND: [{ expiresAt: { lt: new Date(nowMs - 10 * DAY_MS) } }, { isRevoked: true }],
      },
      select: { id: true },
      take: 500,
    });
    expect(prisma.exportJob!.findMany).toHaveBeenCalledWith({
      where: { createdAt: { lt: new Date(nowMs - 12 * 60 * 60 * 1000) } },
      select: { id: true, fileUrl: true },
    });
    expect(prisma.webhookDeliveryLog!.findMany).toHaveBeenCalledWith({
      where: { createdAt: { lt: new Date(nowMs - 30 * DAY_MS) } },
      select: { id: true },
      take: 500,
    });
    expect(prisma.requestLog!.findMany).toHaveBeenCalledWith({
      where: { timestamp: { lt: new Date(nowMs - 7 * DAY_MS) } },
      select: { id: true },
      take: 500,
    });
  });

  it('uses the correct timestamp field for login and search records', async () => {
    const summary = await service.performCleanup();
    const nowMs = new Date(summary.ranAt).getTime();

    expect(prisma.loginHistory!.findMany).toHaveBeenCalledWith({
      where: { timestamp: { lt: new Date(nowMs - 90 * DAY_MS) } },
      select: { id: true },
      take: 500,
    });
    expect(prisma.searchAnalytics!.findMany).toHaveBeenCalledWith({
      where: { createdAt: { lt: new Date(nowMs - 30 * DAY_MS) } },
      select: { id: true },
      take: 500,
    });
    expect(prisma.searchHistory!.findMany).toHaveBeenCalledWith({
      where: { lastSearched: { lt: new Date(nowMs - 30 * DAY_MS) } },
      select: { id: true },
      take: 500,
    });
  });

  it('batches deletions until a short batch and sums the counts', async () => {
    const ids = Array.from({ length: 500 }, (_, i) => ({ id: `b${i}` }));
    (prisma.blacklistedToken!.findMany as jest.Mock)
      .mockResolvedValueOnce(ids)
      .mockResolvedValueOnce([{ id: 'last' }]);
    (prisma.blacklistedToken!.deleteMany as jest.Mock)
      .mockResolvedValueOnce({ count: 500 })
      .mockResolvedValueOnce({ count: 1 });

    const summary = await service.performCleanup();

    expect(summary.results.find((r) => r.entity === 'BlacklistedToken')?.deleted).toBe(501);
    expect(prisma.blacklistedToken!.findMany).toHaveBeenCalledTimes(2);
    expect(prisma.blacklistedToken!.deleteMany).toHaveBeenCalledTimes(2);
    expect(prisma.blacklistedToken!.deleteMany).toHaveBeenNthCalledWith(2, {
      where: { id: { in: ['last'] } },
    });
  });

  it('is idempotent across repeated cron runs when nothing matches', async () => {
    const first = await service.performCleanup();
    const second = await service.performCleanup();

    expect(first.totalDeleted).toBe(0);
    expect(second.totalDeleted).toBe(0);
    expect(prisma.blacklistedToken!.findMany).toHaveBeenCalledTimes(2);
    expect(prisma.blacklistedToken!.deleteMany).not.toHaveBeenCalled();
  });

  it('removes export job files and their .json sidecars before deleting rows', async () => {
    (prisma.exportJob!.findMany as jest.Mock).mockResolvedValueOnce([
      { id: 'e1', fileUrl: '/exports/report.pdf' },
      { id: 'e2', fileUrl: null },
    ]);
    (prisma.exportJob!.deleteMany as jest.Mock).mockResolvedValueOnce({ count: 2 });

    const summary = await service.performCleanup();

    expect(summary.results.find((r) => r.entity === 'ExportJob')?.deleted).toBe(2);
    expect(fs.promises.unlink).toHaveBeenCalledWith('/exports/report.pdf');
    expect(fs.promises.unlink).toHaveBeenCalledWith('/exports/report.pdf.json');
    expect(fs.promises.unlink).toHaveBeenCalledTimes(2);
    expect(prisma.exportJob!.deleteMany).toHaveBeenCalledWith({
      where: { id: { in: ['e1', 'e2'] } },
    });
  });

  it('does not abort cleanup when an export file is already missing', async () => {
    (prisma.exportJob!.findMany as jest.Mock).mockResolvedValueOnce([
      { id: 'e1', fileUrl: '/exports/gone.pdf' },
    ]);
    (prisma.exportJob!.deleteMany as jest.Mock).mockResolvedValueOnce({ count: 1 });
    (fs.promises.unlink as jest.Mock).mockRejectedValueOnce(new Error('ENOENT'));

    const summary = await service.performCleanup();

    expect(summary.results.find((r) => r.entity === 'ExportJob')?.deleted).toBe(1);
    expect(fs.promises.unlink).toHaveBeenCalledTimes(1);
  });

  it('publishes the last run summary on scheduled runs', async () => {
    (prisma.blacklistedToken!.findMany as jest.Mock).mockResolvedValueOnce([{ id: 'b1' }]);
    (prisma.blacklistedToken!.deleteMany as jest.Mock).mockResolvedValueOnce({ count: 1 });

    await service.runDailyCleanup();

    const summary = service.getLastSummary();
    expect(summary).not.toBeNull();
    expect(summary!.totalDeleted).toBe(1);
    expect(getLastCleanupSummary()).toBe(summary);
  });
});
