import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { BackupService } from './backup.service';
import { PrismaService } from '../database/prisma.service';
import { ConfigService } from '@nestjs/config';
import { NotificationsService } from '../notifications/notifications.service';
import { ConflictException, NotFoundException, BadRequestException } from '@nestjs/common';

const DEFAULT_SCHEDULE = {
  id: 'default',
  enabled: false,
  cronExpression: '0 2 * * *',
  retentionCount: 10,
  lastRunAt: null,
};

interface MockPrisma {
  databaseBackup: {
    findMany: jest.Mock;
    count: jest.Mock;
    findFirst: jest.Mock;
    findUnique: jest.Mock;
    create: jest.Mock;
    update: jest.Mock;
    delete: jest.Mock;
  };
  backupScheduleConfig: {
    findUnique: jest.Mock;
    upsert: jest.Mock;
    update: jest.Mock;
  };
  user: {
    findMany: jest.Mock;
  };
}

function makePrisma(overrides: Partial<MockPrisma> = {}): MockPrisma {
  return {
    databaseBackup: {
      findMany: jest.fn().mockResolvedValue([]),
      count: jest.fn().mockResolvedValue(0),
      findFirst: jest.fn().mockResolvedValue(null),
      findUnique: jest.fn().mockResolvedValue(null),
      create: jest
        .fn()
        .mockResolvedValue({ id: 'backup-1', filePath: '/tmp/backup.sql', filename: 'backup.sql' }),
      update: jest.fn().mockResolvedValue({ id: 'backup-1', sizeBytes: null }),
      delete: jest.fn().mockResolvedValue({}),
    },
    backupScheduleConfig: {
      findUnique: jest.fn().mockResolvedValue(DEFAULT_SCHEDULE),
      upsert: jest.fn().mockResolvedValue(DEFAULT_SCHEDULE),
      update: jest.fn().mockResolvedValue(DEFAULT_SCHEDULE),
    },
    user: {
      findMany: jest.fn().mockResolvedValue([]),
    },
    ...overrides,
  };
}

function makeService(
  prismaOverrides: Partial<MockPrisma> = {},
  configValues: Record<string, any> = {},
) {
  const prisma = makePrisma(prismaOverrides);
  const configService = {
    get: jest.fn((key: string) => configValues[key] ?? undefined),
  } as unknown as ConfigService;
  const notifications = {
    sendNotification: jest.fn().mockResolvedValue(undefined),
  } as unknown as NotificationsService;
  const service = new BackupService(
    prisma as unknown as PrismaService,
    configService,
    notifications,
  );
  return { service, prisma, notifications };
}

describe('BackupService', () => {
  it('should be defined', () => {
    const { service } = makeService();
    expect(service).toBeDefined();
  });

  // ─── listBackups ───────────────────────────────────────────────────────────

  describe('listBackups', () => {
    it('returns empty array when no backups exist', async () => {
      const { service } = makeService();
      const result = await service.listBackups();
      expect(result).toEqual([]);
    });

    it('serializes sizeBytes from BigInt to Number', async () => {
      const { service, prisma } = makeService();
      prisma.databaseBackup.findMany.mockResolvedValue([
        {
          id: 'b-1',
          sizeBytes: BigInt(1024),
          filename: 'backup.sql',
          filePath: '/tmp/backup.sql',
          initiatedBy: null,
          restoredBy: null,
        },
      ]);
      const result = await service.listBackups();
      expect(typeof result[0].sizeBytes).toBe('number');
      expect(result[0].sizeBytes).toBe(1024);
    });

    it('leaves sizeBytes as null when not set', async () => {
      const { service, prisma } = makeService();
      prisma.databaseBackup.findMany.mockResolvedValue([
        {
          id: 'b-2',
          sizeBytes: null,
          filename: 'backup.sql',
          filePath: '/tmp/backup.sql',
          initiatedBy: null,
          restoredBy: null,
        },
      ]);
      const result = await service.listBackups();
      expect(result[0].sizeBytes).toBeNull();
    });
  });

  // ─── getBackupStatus ──────────────────────────────────────────────────────

  describe('getBackupStatus', () => {
    it('returns totalBackups count', async () => {
      const { service } = makeService();
      const result = await service.getBackupStatus();
      expect(result.totalBackups).toBe(0);
      expect(result.latestBackup).toBeNull();
    });

    it('returns latestBackup when one exists', async () => {
      const { service, prisma } = makeService();
      prisma.databaseBackup.findFirst.mockResolvedValue({
        id: 'b-1',
        sizeBytes: BigInt(512),
        filename: 'backup.sql',
        filePath: '/tmp/backup.sql',
      });
      const result = await service.getBackupStatus();
      expect(result.latestBackup).not.toBeNull();
      expect(result.latestBackup!.id).toBe('b-1');
    });

    it('includes schedule config in response', async () => {
      const { service } = makeService();
      const result = await service.getBackupStatus();
      expect(result.schedule).toBeDefined();
      expect(result.schedule.cronExpression).toBe('0 2 * * *');
    });
  });

  // ─── getSchedule ──────────────────────────────────────────────────────────

  describe('getSchedule', () => {
    it('returns schedule config', async () => {
      const { service } = makeService();
      const result = await service.getSchedule();
      expect(result.enabled).toBe(false);
      expect(result.cronExpression).toBe('0 2 * * *');
    });

    it('returns null nextRunAt when schedule is disabled', async () => {
      const { service } = makeService();
      const result = await service.getSchedule();
      expect(result.nextRunAt).toBeNull();
    });

    it('throws NotFoundException when schedule config is missing', async () => {
      const { service, prisma } = makeService();
      prisma.backupScheduleConfig.findUnique.mockResolvedValue(null);
      await expect(service.getSchedule()).rejects.toThrow(NotFoundException);
    });
  });

  // ─── updateSchedule ───────────────────────────────────────────────────────

  describe('updateSchedule', () => {
    it('rejects an invalid cron expression', async () => {
      const { service } = makeService();
      await expect(
        service.updateSchedule({ enabled: true, cronExpression: 'not-a-cron', retentionCount: 10 }),
      ).rejects.toThrow(BadRequestException);
    });

    it('accepts a valid cron expression and upserts the schedule', async () => {
      const { service, prisma } = makeService();
      prisma.backupScheduleConfig.upsert.mockResolvedValue({
        ...DEFAULT_SCHEDULE,
        cronExpression: '0 3 * * *',
        enabled: true,
      });

      const result = await service.updateSchedule({
        enabled: true,
        cronExpression: '0 3 * * *',
        retentionCount: 10,
      });
      expect(result.cronExpression).toBe('0 3 * * *');
    });
  });

  // ─── restoreBackup ────────────────────────────────────────────────────────

  describe('restoreBackup', () => {
    it('throws NotFoundException when backup record does not exist', async () => {
      const { service } = makeService();
      await expect(service.restoreBackup('nonexistent-id')).rejects.toThrow(NotFoundException);
    });

    it('throws NotFoundException when backup file is missing from disk', async () => {
      const { service, prisma } = makeService();
      prisma.databaseBackup.findUnique.mockResolvedValue({
        id: 'b-1',
        filePath: '/nonexistent/path/backup.sql',
      });
      await expect(service.restoreBackup('b-1')).rejects.toThrow(NotFoundException);
    });

    it('throws ConflictException when another job is already running', async () => {
      const { service, prisma } = makeService();
      const tmpFile = path.join(os.tmpdir(), `test-backup-${Date.now()}.sql`);
      fs.writeFileSync(tmpFile, 'test');

      prisma.databaseBackup.findUnique.mockResolvedValue({ id: 'b-1', filePath: tmpFile });
      prisma.databaseBackup.count.mockResolvedValue(1); // active job running

      try {
        await expect(service.restoreBackup('b-1')).rejects.toThrow(ConflictException);
      } finally {
        fs.unlinkSync(tmpFile);
      }
    });
  });

  // ─── getBackupFile ────────────────────────────────────────────────────────

  describe('getBackupFile', () => {
    it('throws NotFoundException when backup record does not exist', async () => {
      const { service } = makeService();
      await expect(service.getBackupFile('nonexistent-id')).rejects.toThrow(NotFoundException);
    });

    it('throws NotFoundException when backup file is missing on disk', async () => {
      const { service, prisma } = makeService();
      prisma.databaseBackup.findUnique.mockResolvedValue({
        id: 'b-1',
        filePath: '/does/not/exist/backup.sql',
        filename: 'backup.sql',
        sizeBytes: null,
      });
      await expect(service.getBackupFile('b-1')).rejects.toThrow(NotFoundException);
    });

    it('returns backup info and file path when file exists', async () => {
      const { service, prisma } = makeService();
      const tmpFile = path.join(os.tmpdir(), `test-backup-file-${Date.now()}.sql`);
      fs.writeFileSync(tmpFile, 'backup content');

      prisma.databaseBackup.findUnique.mockResolvedValue({
        id: 'b-1',
        filePath: tmpFile,
        filename: 'backup.sql',
        sizeBytes: null,
      });

      try {
        const result = await service.getBackupFile('b-1');
        expect(result.filePath).toBe(tmpFile);
        expect(result.filename).toBe('backup.sql');
        expect(result.backup.id).toBe('b-1');
      } finally {
        fs.unlinkSync(tmpFile);
      }
    });
  });

  // ─── createManualBackup ───────────────────────────────────────────────────

  describe('createManualBackup', () => {
    it('throws BadRequestException when DATABASE_URL is not configured', async () => {
      const { service } = makeService(); // configService returns undefined for all keys
      await expect(service.createManualBackup()).rejects.toThrow(BadRequestException);
    });

    it('throws ConflictException when a backup job is already running', async () => {
      const { service, prisma } = makeService({}, { DATABASE_URL: 'postgresql://localhost/test' });
      prisma.databaseBackup.count.mockResolvedValue(1);
      await expect(service.createManualBackup()).rejects.toThrow(ConflictException);
    });
  });
});
