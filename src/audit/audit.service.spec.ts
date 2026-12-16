import { Test, TestingModule } from '@nestjs/testing';
import { PrismaService } from '../database/prisma.service';
import { AuditPruningService } from './audit-pruning.service';
import * as fs from 'fs/promises';
import * as path from 'path';

jest.mock('fs/promises', () => ({
  mkdir: jest.fn().mockResolvedValue(undefined),
  writeFile: jest.fn().mockResolvedValue(undefined),
}));

const mockedFs = fs as jest.Mocked<typeof fs>;

describe('AuditPruningService (issue #1659 - real service is AuditPruningService)', () => {
  let service: AuditPruningService;

  const mockPrisma = {
    transactionHistory: {
      findMany: jest.fn(),
      deleteMany: jest.fn(),
    },
    loginHistory: {
      findMany: jest.fn(),
      deleteMany: jest.fn(),
    },
  };

  beforeEach(async () => {
    jest.clearAllMocks();
    mockPrisma.transactionHistory.findMany.mockResolvedValue([]);
    mockPrisma.loginHistory.findMany.mockResolvedValue([]);
    mockPrisma.transactionHistory.deleteMany.mockResolvedValue({ count: 0 });
    mockPrisma.loginHistory.deleteMany.mockResolvedValue({ count: 0 });
    mockedFs.mkdir.mockResolvedValue(undefined);
    mockedFs.writeFile.mockResolvedValue(undefined);

    const module: TestingModule = await Test.createTestingModule({
      providers: [AuditPruningService, { provide: PrismaService, useValue: mockPrisma }],
    }).compile();

    service = module.get<AuditPruningService>(AuditPruningService);
  });

  describe('handleCron', () => {
    it('delegates to prune on the daily schedule', async () => {
      const pruneSpy = jest.spyOn(service, 'prune').mockResolvedValue(undefined);

      await service.handleCron();

      expect(pruneSpy).toHaveBeenCalledTimes(1);
      pruneSpy.mockRestore();
    });
  });

  describe('prune', () => {
    it('creates the archive directory and queries both tables with a ~365 day cutoff', async () => {
      const before = Date.now();
      await service.prune();
      const after = Date.now();

      const archivePath = path.join(__dirname, '..', '..', 'archives');
      expect(mockedFs.mkdir).toHaveBeenCalledWith(archivePath, { recursive: true });

      const historyWhere = mockPrisma.transactionHistory.findMany.mock.calls[0][0].where;
      const loginWhere = mockPrisma.loginHistory.findMany.mock.calls[0][0].where;
      const oneYearMs = 365 * 24 * 60 * 60 * 1000;

      expect(historyWhere.createdAt.lt).toBeInstanceOf(Date);
      expect(loginWhere.timestamp.lt).toBeInstanceOf(Date);
      expect(Math.abs(historyWhere.createdAt.lt.getTime() - (before - oneYearMs))).toBeLessThan(
        2 * 24 * 60 * 60 * 1000,
      );
      expect(Math.abs(loginWhere.timestamp.lt.getTime() - (after - oneYearMs))).toBeLessThan(
        2 * 24 * 60 * 60 * 1000,
      );
    });

    it('does not write or delete anything when both tables have no expired rows', async () => {
      await service.prune();

      expect(mockedFs.writeFile).not.toHaveBeenCalled();
      expect(mockPrisma.transactionHistory.deleteMany).not.toHaveBeenCalled();
      expect(mockPrisma.loginHistory.deleteMany).not.toHaveBeenCalled();
    });

    it('archives expired transaction history as pretty JSON then deletes those rows', async () => {
      const records = [
        { id: 'txh-1', action: 'CREATED' },
        { id: 'txh-2', action: 'UPDATED' },
      ];
      mockPrisma.transactionHistory.findMany.mockResolvedValue(records);

      await service.prune();

      expect(mockedFs.writeFile).toHaveBeenCalledTimes(1);
      const [file, contents] = mockedFs.writeFile.mock.calls[0];
      expect(String(file)).toContain('transaction-history-');
      expect(String(file)).toMatch(/\.json$/);
      expect(contents).toBe(JSON.stringify(records, null, 2));
      expect(mockPrisma.transactionHistory.deleteMany).toHaveBeenCalledWith({
        where: { id: { in: ['txh-1', 'txh-2'] } },
      });
      expect(mockPrisma.loginHistory.deleteMany).not.toHaveBeenCalled();
    });

    it('archives expired login history then deletes those rows', async () => {
      const records = [{ id: 'log-1', userId: 'user-1' }];
      mockPrisma.loginHistory.findMany.mockResolvedValue(records);

      await service.prune();

      expect(mockedFs.writeFile).toHaveBeenCalledTimes(1);
      expect(String(mockedFs.writeFile.mock.calls[0][0])).toContain('login-history-');
      expect(mockedFs.writeFile.mock.calls[0][1]).toBe(JSON.stringify(records, null, 2));
      expect(mockPrisma.loginHistory.deleteMany).toHaveBeenCalledWith({
        where: { id: { in: ['log-1'] } },
      });
      expect(mockPrisma.transactionHistory.deleteMany).not.toHaveBeenCalled();
    });

    it('archives and prunes both tables when both have expired rows', async () => {
      mockPrisma.transactionHistory.findMany.mockResolvedValue([{ id: 'txh-1' }]);
      mockPrisma.loginHistory.findMany.mockResolvedValue([{ id: 'log-1' }]);

      await service.prune();

      expect(mockedFs.writeFile).toHaveBeenCalledTimes(2);
      expect(mockPrisma.transactionHistory.deleteMany).toHaveBeenCalledTimes(1);
      expect(mockPrisma.loginHistory.deleteMany).toHaveBeenCalledTimes(1);
    });

    it('propagates a failure to create the archive directory', async () => {
      mockedFs.mkdir.mockRejectedValue(new Error('disk unavailable'));

      await expect(service.prune()).rejects.toThrow('disk unavailable');
      expect(mockPrisma.transactionHistory.findMany).not.toHaveBeenCalled();
    });

    it('propagates a write failure without deleting the rows', async () => {
      mockPrisma.transactionHistory.findMany.mockResolvedValue([{ id: 'txh-1' }]);
      mockedFs.writeFile.mockRejectedValue(new Error('write failed'));

      await expect(service.prune()).rejects.toThrow('write failed');
      expect(mockPrisma.transactionHistory.deleteMany).not.toHaveBeenCalled();
    });
  });
});
