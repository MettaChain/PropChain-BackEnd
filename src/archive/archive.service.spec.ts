import * as fs from 'fs';
import * as path from 'path';
import * as zlib from 'zlib';
import { ArchiveService, getLastArchiveSummary } from './archive.service';
import { PrismaService } from '../database/prisma.service';

jest.mock('fs', () => {
  const actual = jest.requireActual('fs');
  return {
    ...actual,
    existsSync: jest.fn(),
    mkdirSync: jest.fn(),
    createWriteStream: jest.fn(),
    readdirSync: jest.fn(),
    statSync: jest.fn(),
    readFileSync: jest.fn(),
    unlinkSync: jest.fn(),
  };
});

jest.mock('zlib', () => {
  const actual = jest.requireActual('zlib');
  return {
    ...actual,
    createGzip: jest.fn(),
    gunzipSync: jest.fn(),
  };
});

interface MockDelegate {
  findMany: jest.Mock;
  deleteMany: jest.Mock;
  upsert: jest.Mock;
}

interface MockPrisma {
  loginHistory: MockDelegate;
  activityLog: MockDelegate;
  propertyView: MockDelegate;
}

interface MockGzip {
  pipe: jest.Mock;
  write: jest.Mock;
  end: jest.Mock;
}

const DAY_MS = 86_400_000;

describe('ArchiveService', () => {
  let service: ArchiveService;
  let prisma: MockPrisma;
  let gzipStreams: MockGzip[];
  let originalEnv: NodeJS.ProcessEnv;

  beforeEach(() => {
    originalEnv = process.env;
    process.env = { ...originalEnv };
    delete process.env.ARCHIVE_LOGIN_HISTORY_RETENTION_DAYS;
    delete process.env.ARCHIVE_ACTIVITY_LOG_RETENTION_DAYS;
    delete process.env.ARCHIVE_PROPERTY_VIEW_RETENTION_DAYS;

    gzipStreams = [];

    (fs.existsSync as jest.Mock).mockReset().mockReturnValue(true);
    (fs.mkdirSync as jest.Mock).mockReset();
    (fs.unlinkSync as jest.Mock).mockReset();
    (fs.readdirSync as jest.Mock).mockReset().mockReturnValue([]);
    (fs.statSync as jest.Mock)
      .mockReset()
      .mockReturnValue({ size: 0, birthtime: new Date(0) });
    (fs.readFileSync as jest.Mock).mockReset().mockReturnValue(Buffer.from(''));
    (zlib.gunzipSync as jest.Mock).mockReset().mockReturnValue(Buffer.from(''));

    (zlib.createGzip as jest.Mock).mockReset().mockImplementation(() => {
      const gzip: MockGzip = { pipe: jest.fn(), write: jest.fn(), end: jest.fn() };
      gzipStreams.push(gzip);
      return gzip;
    });
    (fs.createWriteStream as jest.Mock).mockReset().mockImplementation(() => ({
      on: jest.fn((event: string, cb: () => void) => {
        if (event === 'finish') cb();
      }),
    }));

    const delegate = (): MockDelegate => ({
      findMany: jest.fn().mockResolvedValue([]),
      deleteMany: jest.fn().mockResolvedValue({ count: 0 }),
      upsert: jest.fn().mockResolvedValue({}),
    });
    prisma = {
      loginHistory: delegate(),
      activityLog: delegate(),
      propertyView: delegate(),
    };
    service = new ArchiveService(prisma as unknown as PrismaService);
  });

  afterEach(() => {
    process.env = originalEnv;
  });

  it('should be defined', () => {
    expect(service).toBeDefined();
  });

  it('creates the archive directory when it is missing', () => {
    (fs.existsSync as jest.Mock).mockReturnValue(false);

    new ArchiveService(prisma as unknown as PrismaService);

    expect(fs.mkdirSync).toHaveBeenCalledWith(expect.any(String), { recursive: true });
  });

  describe('runArchival selection and aggregation', () => {
    it('archives all three entities and aggregates counts and filenames', async () => {
      prisma.loginHistory.findMany.mockResolvedValueOnce([{ id: 'l1' }]);
      prisma.activityLog.findMany.mockResolvedValueOnce([{ id: 'a1' }]);
      prisma.propertyView.findMany.mockResolvedValueOnce([{ id: 'p1' }]);

      const summary = await service.runArchival();

      expect(summary.jobs.map((j) => j.entity)).toEqual([
        'LoginHistory',
        'ActivityLog',
        'PropertyView',
      ]);
      expect(summary.jobs.map((j) => j.archivedCount)).toEqual([1, 1, 1]);
      expect(summary.totalArchived).toBe(3);
      expect(new Date(summary.ranAt).toISOString()).toBe(summary.ranAt);
      expect(summary.totalDurationMs).toBeGreaterThanOrEqual(0);
      expect(summary.jobs[0].archiveFile).toMatch(/^login_history_.*\.ndjson\.gz$/);
      expect(summary.jobs[1].archiveFile).toMatch(/^activity_logs_.*\.ndjson\.gz$/);
      expect(summary.jobs[2].archiveFile).toMatch(/^property_views_.*\.ndjson\.gz$/);
      expect(summary.jobs.every((j) => j.error === undefined)).toBe(true);
    });

    it('pages by id cursor and selects only rows older than the configured cutoff', async () => {
      process.env.ARCHIVE_LOGIN_HISTORY_RETENTION_DAYS = '45';
      const firstBatch = Array.from({ length: 1000 }, (_, i) => ({ id: `l${i}` }));
      prisma.loginHistory.findMany
        .mockResolvedValueOnce(firstBatch)
        .mockResolvedValueOnce([{ id: 'l1000' }]);

      const summary = await service.runArchival();

      const cutoff = new Date(new Date(summary.ranAt).getTime() - 45 * DAY_MS);
      expect(prisma.loginHistory.findMany).toHaveBeenCalledTimes(2);
      expect(prisma.loginHistory.findMany).toHaveBeenNthCalledWith(1, {
        where: { timestamp: { lt: cutoff }, id: undefined },
        orderBy: { id: 'asc' },
        take: 1000,
      });
      expect(prisma.loginHistory.findMany).toHaveBeenNthCalledWith(2, {
        where: { timestamp: { lt: cutoff }, id: { gt: 'l999' } },
        orderBy: { id: 'asc' },
        take: 1000,
      });
      expect(prisma.loginHistory.deleteMany).toHaveBeenNthCalledWith(1, {
        where: { id: { in: firstBatch.map((r) => r.id) } },
      });
      expect(prisma.loginHistory.deleteMany).toHaveBeenNthCalledWith(2, {
        where: { id: { in: ['l1000'] } },
      });
      expect(summary.jobs[0].archivedCount).toBe(1001);
    });

    it('applies default retention windows of 180 days and 365 days', async () => {
      const summary = await service.runArchival();

      const nowMs = new Date(summary.ranAt).getTime();
      expect(prisma.activityLog.findMany).toHaveBeenCalledWith(
        expect.objectContaining({
          where: { createdAt: { lt: new Date(nowMs - 180 * DAY_MS) }, id: undefined },
        }),
      );
      expect(prisma.propertyView.findMany).toHaveBeenCalledWith(
        expect.objectContaining({
          where: { viewedAt: { lt: new Date(nowMs - 365 * DAY_MS) }, id: undefined },
        }),
      );
    });

    it('honors a custom property-view retention window', async () => {
      process.env.ARCHIVE_PROPERTY_VIEW_RETENTION_DAYS = '10';

      const summary = await service.runArchival();

      const cutoff = new Date(new Date(summary.ranAt).getTime() - 10 * DAY_MS);
      expect(prisma.propertyView.findMany).toHaveBeenCalledWith(
        expect.objectContaining({ where: { viewedAt: { lt: cutoff }, id: undefined } }),
      );
    });
  });

  describe('data integrity', () => {
    it('writes tagged NDJSON before deleting rows from the database', async () => {
      prisma.loginHistory.findMany.mockResolvedValueOnce([{ id: 'l1', userId: 'u1' }]);

      await service.runArchival();

      expect(gzipStreams).toHaveLength(3);
      const gzip = gzipStreams[0];
      expect(gzip.write).toHaveBeenCalledWith(
        JSON.stringify({ __entity: 'LoginHistory', id: 'l1', userId: 'u1' }) + '\n',
      );
      expect(gzip.pipe).toHaveBeenCalledTimes(1);
      expect(gzip.end).toHaveBeenCalledTimes(1);
      expect(gzip.write.mock.invocationCallOrder[0]).toBeLessThan(
        prisma.loginHistory.deleteMany.mock.invocationCallOrder[0],
      );
    });

    it('removes the generated file when a job archived nothing', async () => {
      const summary = await service.runArchival();

      expect(summary.totalArchived).toBe(0);
      expect(fs.unlinkSync).toHaveBeenCalledTimes(3);
    });

    it('keeps the generated file when records were archived', async () => {
      prisma.loginHistory.findMany.mockResolvedValueOnce([{ id: 'l1' }]);

      await service.runArchival();

      expect(fs.unlinkSync).toHaveBeenCalledTimes(2);
    });

    it('captures a per-entity error and continues the remaining jobs on fetch failure', async () => {
      prisma.loginHistory.findMany.mockRejectedValueOnce(new Error('login table unavailable'));

      const summary = await service.runArchival();

      expect(summary.jobs[0]).toMatchObject({
        entity: 'LoginHistory',
        archivedCount: 0,
        archiveFile: null,
        error: 'login table unavailable',
      });
      expect(prisma.activityLog.findMany).toHaveBeenCalled();
      expect(prisma.propertyView.findMany).toHaveBeenCalled();
      expect(summary.jobs[1].error).toBeUndefined();
      expect(summary.totalArchived).toBe(0);
    });

    it('captures a per-entity error when the delete step fails', async () => {
      prisma.activityLog.findMany.mockResolvedValueOnce([{ id: 'a1' }]);
      prisma.activityLog.deleteMany.mockRejectedValueOnce(new Error('delete denied'));

      const summary = await service.runArchival();

      expect(summary.jobs[1]).toMatchObject({
        entity: 'ActivityLog',
        archivedCount: 0,
        archiveFile: null,
        error: 'delete denied',
      });
      expect(summary.jobs[2].error).toBeUndefined();
    });

    it('publishes the last run summary on scheduled runs', async () => {
      prisma.loginHistory.findMany.mockResolvedValueOnce([{ id: 'l1' }]);

      await service.runScheduledArchival();

      const summary = service.getLastSummary();
      expect(summary).not.toBeNull();
      expect(summary!.totalArchived).toBe(1);
      expect(getLastArchiveSummary()).toBe(summary);
    });
  });

  describe('restoreFromArchive', () => {
    it('throws when the archive file does not exist', async () => {
      (fs.existsSync as jest.Mock).mockReturnValue(false);

      await expect(service.restoreFromArchive('missing.ndjson.gz')).rejects.toThrow(
        /Archive file not found/,
      );
      expect(prisma.loginHistory.upsert).not.toHaveBeenCalled();
    });

    it('restores supported entities and reports unknown and malformed lines', async () => {
      const lines = [
        JSON.stringify({
          __entity: 'LoginHistory',
          id: 'l1',
          userId: 'u1',
          timestamp: '2026-01-01T00:00:00.000Z',
        }),
        JSON.stringify({ __entity: 'ActivityLog', id: 'a1', action: 'LOGIN' }),
        JSON.stringify({ __entity: 'PropertyView', id: 'p1' }),
        '{not json',
      ];
      (fs.readFileSync as jest.Mock).mockReturnValue(Buffer.from(lines.join('\n')));

      const result = await service.restoreFromArchive('restore.ndjson');

      expect(result.restored).toBe(2);
      expect(result.errors).toHaveLength(2);
      expect(result.errors[0]).toContain('Unknown entity type: PropertyView');
      expect(prisma.loginHistory.upsert).toHaveBeenCalledWith({
        where: { id: 'l1' },
        create: {
          id: 'l1',
          userId: 'u1',
          timestamp: '2026-01-01T00:00:00.000Z',
        },
        update: {},
      });
      expect(prisma.activityLog.upsert).toHaveBeenCalledWith({
        where: { id: 'a1' },
        create: { id: 'a1', action: 'LOGIN' },
        update: {},
      });
      const created = (prisma.loginHistory.upsert as jest.Mock).mock.calls[0][0].create;
      expect(created.__entity).toBeUndefined();
      expect(fs.readFileSync).toHaveBeenCalledWith(expect.stringContaining('restore.ndjson'));
    });

    it('gunzips .gz archives before parsing records', async () => {
      const raw = Buffer.from('compressed-bytes');
      const line = JSON.stringify({ __entity: 'LoginHistory', id: 'lz1' });
      (fs.readFileSync as jest.Mock).mockReturnValue(raw);
      (zlib.gunzipSync as jest.Mock).mockReturnValue(Buffer.from(line));

      const result = await service.restoreFromArchive('restore.ndjson.gz');

      expect(zlib.gunzipSync).toHaveBeenCalledWith(raw);
      expect(result.restored).toBe(1);
      expect(result.errors).toHaveLength(0);
    });

    it('honors an absolute archive path instead of joining the archive directory', async () => {
      const absolutePath = path.resolve('tmp', 'absolute.ndjson');
      (fs.readFileSync as jest.Mock).mockReturnValue(
        Buffer.from(JSON.stringify({ __entity: 'LoginHistory', id: 'abs1' })),
      );

      const result = await service.restoreFromArchive(absolutePath);

      expect(fs.readFileSync).toHaveBeenCalledWith(absolutePath);
      expect(result.restored).toBe(1);
    });
  });

  describe('listArchiveFiles', () => {
    it('lists only NDJSON files with size and creation timestamp', () => {
      (fs.readdirSync as jest.Mock).mockReturnValue([
        'a.ndjson',
        'b.ndjson.gz',
        'notes.txt',
        'c.ndjson.bak',
      ]);
      (fs.statSync as jest.Mock).mockReturnValue({
        size: 321,
        birthtime: new Date('2026-02-03T04:05:06.000Z'),
      });

      const files = service.listArchiveFiles();

      expect(files.map((f) => f.name)).toEqual(['a.ndjson', 'b.ndjson.gz']);
      expect(files[0].sizeBytes).toBe(321);
      expect(files[0].createdAt).toBe('2026-02-03T04:05:06.000Z');
      expect(fs.statSync).toHaveBeenCalledTimes(2);
      expect(fs.existsSync).toHaveBeenCalled();
    });
  });
});
