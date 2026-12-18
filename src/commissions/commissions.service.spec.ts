import { Test, TestingModule } from '@nestjs/testing';
import { CommissionsService } from './commissions.service';
import { PrismaService } from '../database/prisma.service';
// eslint-disable-next-line @typescript-eslint/no-unused-vars
import { ForbiddenException, NotFoundException } from '@nestjs/common';
import { Decimal } from '@prisma/client/runtime/library';

describe('CommissionsService', () => {
  let service: CommissionsService;

  const mockPrismaService = {
    transaction: {
      findUnique: jest.fn(),
    },
    user: {
      findMany: jest.fn(),
    },
    commission: {
      findUnique: jest.fn(),
      create: jest.fn(),
      createMany: jest.fn(),
      updateMany: jest.fn(),
      findMany: jest.fn(),
      count: jest.fn(),
      aggregate: jest.fn(),
      groupBy: jest.fn(),
    },
  };

  beforeEach(async () => {
    const module: TestingModule = await Test.createTestingModule({
      providers: [CommissionsService, { provide: PrismaService, useValue: mockPrismaService }],
    }).compile();

    service = module.get<CommissionsService>(CommissionsService);
  });

  afterEach(() => {
    jest.clearAllMocks();
  });

  describe('createCommissionsForTransaction', () => {
    it('creates commission records based on assigned agents and commission rates', async () => {
      mockPrismaService.transaction.findUnique.mockResolvedValue({
        id: 'tx-1',
        amount: new Decimal('500000'),
        status: 'PENDING',
        propertyId: 'prop-1',
        property: {
          agents: [
            { agentId: 'agent-1', commissionRate: new Decimal('0.02') },
            { agentId: 'agent-2', commissionRate: new Decimal('0.035') },
          ],
        },
      });
      mockPrismaService.commission.findMany.mockResolvedValue([]);

      await service.createCommissionsForTransaction('tx-1');

      expect(mockPrismaService.commission.createMany).toHaveBeenCalledTimes(1);
      expect(mockPrismaService.commission.createMany).toHaveBeenCalledWith({
        data: [
          {
            transactionId: 'tx-1',
            agentId: 'agent-1',
            propertyId: 'prop-1',
            amount: new Decimal('10000.00'), // 500000 * 0.02
            rate: new Decimal('0.02'),
            status: 'PENDING',
          },
          {
            transactionId: 'tx-1',
            agentId: 'agent-2',
            propertyId: 'prop-1',
            amount: new Decimal('17500.000'), // 500000 * 0.035
            rate: new Decimal('0.035'),
            status: 'PENDING',
          },
        ],
      });
    });

    it('does not issue a query per agent (no N+1)', async () => {
      mockPrismaService.transaction.findUnique.mockResolvedValue({
        id: 'tx-1',
        amount: new Decimal('100000'),
        status: 'PENDING',
        propertyId: 'prop-1',
        property: {
          agents: Array.from({ length: 25 }, (_, i) => ({
            agentId: `agent-${i}`,
            commissionRate: new Decimal('0.01'),
          })),
        },
      });
      mockPrismaService.commission.findMany.mockResolvedValue([]);

      await service.createCommissionsForTransaction('tx-1');

      // Exactly three queries total: transaction, existing-commissions, insert.
      expect(mockPrismaService.commission.findMany).toHaveBeenCalledTimes(1);
      expect(mockPrismaService.commission.createMany).toHaveBeenCalledTimes(1);
      expect(mockPrismaService.commission.findUnique).not.toHaveBeenCalled();
      expect(mockPrismaService.commission.create).not.toHaveBeenCalled();
    });

    it('skips agents that already have a commission record', async () => {
      mockPrismaService.transaction.findUnique.mockResolvedValue({
        id: 'tx-1',
        amount: new Decimal('500000'),
        status: 'PENDING',
        propertyId: 'prop-1',
        property: {
          agents: [
            { agentId: 'agent-1', commissionRate: new Decimal('0.02') },
            { agentId: 'agent-2', commissionRate: new Decimal('0.035') },
          ],
        },
      });
      mockPrismaService.commission.findMany.mockResolvedValue([{ agentId: 'agent-1' }]);

      await service.createCommissionsForTransaction('tx-1');

      expect(mockPrismaService.commission.createMany).toHaveBeenCalledWith({
        data: [expect.objectContaining({ agentId: 'agent-2' })],
      });
    });

    it('does not touch the database when every agent already has a commission', async () => {
      mockPrismaService.transaction.findUnique.mockResolvedValue({
        id: 'tx-1',
        amount: new Decimal('500000'),
        status: 'PENDING',
        propertyId: 'prop-1',
        property: { agents: [{ agentId: 'agent-1', commissionRate: new Decimal('0.02') }] },
      });
      mockPrismaService.commission.findMany.mockResolvedValue([{ agentId: 'agent-1' }]);

      await service.createCommissionsForTransaction('tx-1');

      expect(mockPrismaService.commission.createMany).not.toHaveBeenCalled();
    });

    it('does nothing when the transaction has no assigned agents', async () => {
      mockPrismaService.transaction.findUnique.mockResolvedValue({
        id: 'tx-1',
        amount: new Decimal('500000'),
        status: 'PENDING',
        propertyId: 'prop-1',
        property: { agents: [] },
      });

      await service.createCommissionsForTransaction('tx-1');

      expect(mockPrismaService.commission.findMany).not.toHaveBeenCalled();
      expect(mockPrismaService.commission.createMany).not.toHaveBeenCalled();
    });
  });

  describe('updateCommissionsStatus', () => {
    it('syncs statuses with transaction', async () => {
      mockPrismaService.commission.updateMany.mockResolvedValue({ count: 2 });

      await service.updateCommissionsStatus('tx-1', 'COMPLETED');

      expect(mockPrismaService.commission.updateMany).toHaveBeenCalledWith({
        where: { transactionId: 'tx-1' },
        data: { status: 'COMPLETED' },
      });
    });
  });

  describe('findAll', () => {
    it('enforces agent filter for AGENT users', async () => {
      mockPrismaService.commission.findMany.mockResolvedValue([]);
      mockPrismaService.commission.count.mockResolvedValue(0);

      await service.findAll(
        { page: 1, limit: 10 },
        { sub: 'agent-1', email: 'agent@test.com', role: 'AGENT', tier: 'FREE', type: 'access' },
      );

      expect(mockPrismaService.commission.findMany).toHaveBeenCalledWith(
        expect.objectContaining({
          where: expect.objectContaining({ agentId: 'agent-1' }),
        }),
      );
    });
  });

  describe('findOne', () => {
    it('throws Forbidden if agent requests another agent commission record', async () => {
      mockPrismaService.commission.findUnique.mockResolvedValue({
        id: 'c-1',
        agentId: 'agent-1',
        amount: new Decimal('1000'),
        rate: new Decimal('0.03'),
        property: { price: new Decimal('100000') },
        transaction: { amount: new Decimal('100000') },
      });

      await expect(
        service.findOne('c-1', {
          sub: 'agent-2',
          email: 'agent2@test.com',
          role: 'AGENT',
          tier: 'FREE',
          type: 'access',
        }),
      ).rejects.toBeInstanceOf(ForbiddenException);
    });
  });

  describe('getStats', () => {
    it('computes metrics globally for administrators from grouped queries', async () => {
      mockPrismaService.commission.groupBy
        .mockResolvedValueOnce([
          { status: 'COMPLETED', _sum: { amount: new Decimal('30000') }, _count: { _all: 3 } },
          { status: 'PENDING', _sum: { amount: new Decimal('15000') }, _count: { _all: 2 } },
          { status: 'CANCELLED', _sum: { amount: new Decimal('0') }, _count: { _all: 0 } },
        ])
        .mockResolvedValueOnce([
          { agentId: 'agent-1', status: 'COMPLETED', _sum: { amount: new Decimal('10000') } },
          { agentId: 'agent-1', status: 'PENDING', _sum: { amount: new Decimal('5000') } },
        ]);
      mockPrismaService.user.findMany.mockResolvedValue([
        { id: 'agent-1', firstName: 'Agent', lastName: 'One', email: 'a1@test.com' },
      ]);

      const result = await service.getStats({
        sub: 'admin-1',
        email: 'admin@test.com',
        role: 'ADMIN',
        tier: 'FREE',
        type: 'access',
      });

      expect(result.totalEarned).toBe(30000);
      expect(result.totalPending).toBe(15000);
      expect(result.agentStats).toEqual([
        expect.objectContaining({
          agentId: 'agent-1',
          name: 'Agent One',
          email: 'a1@test.com',
          earned: 10000,
          pending: 5000,
        }),
      ]);
    });

    it('aggregates admin stats with a bounded number of queries regardless of row count', async () => {
      mockPrismaService.commission.groupBy
        .mockResolvedValueOnce([
          { status: 'COMPLETED', _sum: { amount: new Decimal('1') }, _count: { _all: 1 } },
        ])
        .mockResolvedValueOnce([]);
      mockPrismaService.user.findMany.mockResolvedValue([]);

      await service.getStats({
        sub: 'admin-1',
        email: 'admin@test.com',
        role: 'ADMIN',
        tier: 'FREE',
        type: 'access',
      });

      // Two grouped queries + one bounded agent lookup: no full-table findMany.
      expect(mockPrismaService.commission.groupBy).toHaveBeenCalledTimes(2);
      expect(mockPrismaService.commission.findMany).not.toHaveBeenCalled();
      expect(mockPrismaService.commission.aggregate).not.toHaveBeenCalled();
      expect(mockPrismaService.commission.count).not.toHaveBeenCalled();
    });

    it('skips the agent lookup when there are no commissions', async () => {
      mockPrismaService.commission.groupBy.mockResolvedValueOnce([]).mockResolvedValueOnce([]);

      const result = await service.getStats({
        sub: 'admin-1',
        email: 'admin@test.com',
        role: 'ADMIN',
        tier: 'FREE',
        type: 'access',
      });

      expect(mockPrismaService.user.findMany).not.toHaveBeenCalled();
      expect(result.agentStats).toEqual([]);
      expect(result.completedCount).toBe(0);
      expect(result.pendingCount).toBe(0);
    });

    it('computes metrics for an agent with a single grouped query', async () => {
      mockPrismaService.commission.groupBy.mockResolvedValueOnce([
        { status: 'COMPLETED', _sum: { amount: new Decimal('7000') }, _count: { _all: 4 } },
        { status: 'PENDING', _sum: { amount: new Decimal('2000') }, _count: { _all: 1 } },
      ]);

      const result = await service.getStats({
        sub: 'agent-1',
        email: 'a1@test.com',
        role: 'AGENT',
        tier: 'FREE',
        type: 'access',
      });

      expect(result).toEqual({
        earned: 7000,
        pending: 2000,
        completedCount: 4,
        pendingCount: 1,
      });
      expect(mockPrismaService.commission.groupBy).toHaveBeenCalledTimes(1);
      expect(mockPrismaService.commission.groupBy).toHaveBeenCalledWith(
        expect.objectContaining({ where: { agentId: 'agent-1' } }),
      );
      expect(mockPrismaService.commission.aggregate).not.toHaveBeenCalled();
      expect(mockPrismaService.commission.count).not.toHaveBeenCalled();
    });

    it('defaults missing status buckets to zero for an agent', async () => {
      mockPrismaService.commission.groupBy.mockResolvedValueOnce([]);

      const result = await service.getStats({
        sub: 'agent-1',
        email: 'a1@test.com',
        role: 'AGENT',
        tier: 'FREE',
        type: 'access',
      });

      expect(result).toEqual({ earned: 0, pending: 0, completedCount: 0, pendingCount: 0 });
    });
  });

  describe('additional coverage (#1656)', () => {
    const adminUser: any = {
      sub: 'admin-1',
      email: 'admin@test.com',
      role: 'ADMIN',
      tier: 'FREE',
      type: 'access',
    };
    const agentUser: any = {
      sub: 'agent-1',
      email: 'agent1@test.com',
      role: 'AGENT',
      tier: 'FREE',
      type: 'access',
    };

    describe('createCommissionsForTransaction edge cases', () => {
      it('logs and returns without writing when the transaction does not exist', async () => {
        mockPrismaService.transaction.findUnique.mockResolvedValue(null);

        await expect(service.createCommissionsForTransaction('missing')).resolves.toBeUndefined();

        expect(mockPrismaService.commission.findMany).not.toHaveBeenCalled();
        expect(mockPrismaService.commission.createMany).not.toHaveBeenCalled();
      });

      it('does nothing when the transaction has no property object', async () => {
        mockPrismaService.transaction.findUnique.mockResolvedValue({
          id: 'tx-1',
          amount: new Decimal('1000'),
          status: 'PENDING',
          propertyId: 'prop-1',
          property: null,
        });

        await service.createCommissionsForTransaction('tx-1');

        expect(mockPrismaService.commission.findMany).not.toHaveBeenCalled();
        expect(mockPrismaService.commission.createMany).not.toHaveBeenCalled();
      });

      it('swallows a database failure instead of rejecting', async () => {
        mockPrismaService.transaction.findUnique.mockRejectedValue(new Error('db down'));

        await expect(service.createCommissionsForTransaction('tx-1')).resolves.toBeUndefined();
        expect(mockPrismaService.commission.createMany).not.toHaveBeenCalled();
      });

      it('builds one existing-record lookup with agentId IN and a select', async () => {
        mockPrismaService.transaction.findUnique.mockResolvedValue({
          id: 'tx-lookup',
          amount: new Decimal('1000'),
          status: 'PENDING',
          propertyId: 'prop-1',
          property: {
            agents: [
              { agentId: 'agent-1', commissionRate: new Decimal('0.01') },
              { agentId: 'agent-2', commissionRate: new Decimal('0.01') },
            ],
          },
        });
        mockPrismaService.commission.findMany.mockResolvedValue([]);

        await service.createCommissionsForTransaction('tx-lookup');

        expect(mockPrismaService.commission.findMany).toHaveBeenCalledWith({
          where: { transactionId: 'tx-lookup', agentId: { in: ['agent-1', 'agent-2'] } },
          select: { agentId: true },
        });
      });

      it('computes exact Decimal amounts for a fractional three-way split', async () => {
        const transactionAmount = new Decimal('300');
        mockPrismaService.transaction.findUnique.mockResolvedValue({
          id: 'tx-split',
          amount: transactionAmount,
          status: 'COMPLETED',
          propertyId: 'prop-split',
          property: {
            agents: [
              { agentId: 'agent-1', commissionRate: new Decimal('0.33') },
              { agentId: 'agent-2', commissionRate: new Decimal('0.33') },
              { agentId: 'agent-3', commissionRate: new Decimal('0.34') },
            ],
          },
        });
        mockPrismaService.commission.findMany.mockResolvedValue([]);

        await service.createCommissionsForTransaction('tx-split');

        const { data } = mockPrismaService.commission.createMany.mock.calls[0][0];
        expect(data.map((row: any) => row.amount.toString())).toEqual(['99', '99', '102']);
        expect(
          data.reduce((sum: Decimal, row: any) => sum.plus(row.amount), new Decimal(0)).toString(),
        ).toBe('300');
        expect(data.map((row: any) => row.rate.toString())).toEqual(['0.33', '0.33', '0.34']);
        expect(data.every((row: any) => row.status === 'COMPLETED')).toBe(true);
      });

      it('still creates a record with a zero amount for a zero commission rate', async () => {
        mockPrismaService.transaction.findUnique.mockResolvedValue({
          id: 'tx-zero',
          amount: new Decimal('5000'),
          status: 'PENDING',
          propertyId: 'prop-1',
          property: { agents: [{ agentId: 'agent-1', commissionRate: new Decimal('0') }] },
        });
        mockPrismaService.commission.findMany.mockResolvedValue([]);

        await service.createCommissionsForTransaction('tx-zero');

        const { data } = mockPrismaService.commission.createMany.mock.calls[0][0];
        expect(data).toHaveLength(1);
        expect(data[0].amount.toString()).toBe('0');
      });
    });

    describe('updateCommissionsStatus edge cases', () => {
      it('maps CANCELLED through unchanged', async () => {
        mockPrismaService.commission.updateMany.mockResolvedValue({ count: 1 });

        await service.updateCommissionsStatus('tx-1', 'CANCELLED');

        expect(mockPrismaService.commission.updateMany).toHaveBeenCalledWith({
          where: { transactionId: 'tx-1' },
          data: { status: 'CANCELLED' },
        });
      });

      it.each(['DRAFT', 'completed', '', undefined])(
        'maps the unknown status %p to PENDING',
        async (status) => {
          mockPrismaService.commission.updateMany.mockResolvedValue({ count: 0 });

          await service.updateCommissionsStatus('tx-1', status as string);

          expect(mockPrismaService.commission.updateMany).toHaveBeenCalledWith({
            where: { transactionId: 'tx-1' },
            data: { status: 'PENDING' },
          });
        },
      );

      it('swallows an update failure instead of rejecting', async () => {
        mockPrismaService.commission.updateMany.mockRejectedValue(new Error('update failed'));

        await expect(service.updateCommissionsStatus('tx-1', 'COMPLETED')).resolves.toBeUndefined();
      });
    });

    describe('findAll edge cases', () => {
      it('applies default pagination and the mandatory agent filter', async () => {
        mockPrismaService.commission.findMany.mockResolvedValue([]);
        mockPrismaService.commission.count.mockResolvedValue(0);

        const result = await service.findAll({}, agentUser);

        expect(mockPrismaService.commission.findMany).toHaveBeenCalledWith(
          expect.objectContaining({ skip: 0, take: 20, where: { agentId: 'agent-1' } }),
        );
        expect(result).toEqual({ total: 0, page: 1, limit: 20, items: [] });
      });

      it('derives skip from the requested page and limit', async () => {
        mockPrismaService.commission.findMany.mockResolvedValue([]);
        mockPrismaService.commission.count.mockResolvedValue(0);

        await service.findAll({ page: 3, limit: 10 }, adminUser);

        expect(mockPrismaService.commission.findMany).toHaveBeenCalledWith(
          expect.objectContaining({ skip: 20, take: 10 }),
        );
      });

      it('applies all optional filters for a non-agent caller', async () => {
        mockPrismaService.commission.findMany.mockResolvedValue([]);
        mockPrismaService.commission.count.mockResolvedValue(0);

        await service.findAll(
          {
            agentId: 'agent-9',
            propertyId: 'prop-1',
            transactionId: 'tx-1',
            status: 'COMPLETED' as any,
          },
          adminUser,
        );

        expect(mockPrismaService.commission.findMany).toHaveBeenCalledWith(
          expect.objectContaining({
            where: {
              agentId: 'agent-9',
              propertyId: 'prop-1',
              transactionId: 'tx-1',
              status: 'COMPLETED',
            },
          }),
        );
        expect(mockPrismaService.commission.count).toHaveBeenCalledWith({
          where: {
            agentId: 'agent-9',
            propertyId: 'prop-1',
            transactionId: 'tx-1',
            status: 'COMPLETED',
          },
        });
      });

      it('ignores a query.agentId attempt by an AGENT to see another agent', async () => {
        mockPrismaService.commission.findMany.mockResolvedValue([]);
        mockPrismaService.commission.count.mockResolvedValue(0);

        await service.findAll({ agentId: 'agent-9' }, agentUser);

        expect(mockPrismaService.commission.findMany).toHaveBeenCalledWith(
          expect.objectContaining({ where: { agentId: 'agent-1' } }),
        );
      });

      it('converts Decimal amounts and rates to numbers in the returned items', async () => {
        mockPrismaService.commission.findMany.mockResolvedValue([
          {
            id: 'c-1',
            amount: new Decimal('2500.5'),
            rate: new Decimal('0.025'),
            agent: { id: 'agent-1', firstName: 'A', lastName: 'B', email: 'a@test.com' },
            property: { id: 'prop-1', title: 'P', address: 'A' },
            transaction: { id: 'tx-1', amount: new Decimal('100020'), status: 'COMPLETED' },
          },
        ]);
        mockPrismaService.commission.count.mockResolvedValue(1);

        const result = await service.findAll({}, adminUser);

        expect(result.total).toBe(1);
        expect(result.items[0].amount).toBe(2500.5);
        expect(result.items[0].rate).toBe(0.025);
        expect(result.items[0].transaction.amount).toBe(100020);
        expect(typeof result.items[0].amount).toBe('number');
      });
    });

    describe('findOne edge cases', () => {
      const record = {
        id: 'c-1',
        agentId: 'agent-1',
        amount: new Decimal('1000'),
        rate: new Decimal('0.02'),
        property: { id: 'prop-1', price: new Decimal('200000') },
        transaction: { id: 'tx-1', amount: new Decimal('50000') },
      };

      it('lets an admin view any agent record and converts Decimals to numbers', async () => {
        mockPrismaService.commission.findUnique.mockResolvedValue(record);

        const result = await service.findOne('c-1', adminUser);

        expect(result.amount).toBe(1000);
        expect(result.rate).toBe(0.02);
        expect(result.property.price).toBe(200000);
        expect(result.transaction.amount).toBe(50000);
      });

      it('lets an agent view their own record', async () => {
        mockPrismaService.commission.findUnique.mockResolvedValue(record);

        await expect(service.findOne('c-1', agentUser)).resolves.toEqual(
          expect.objectContaining({ id: 'c-1', agentId: 'agent-1' }),
        );
      });

      it('throws NotFound when the record does not exist', async () => {
        mockPrismaService.commission.findUnique.mockResolvedValue(null);

        await expect(service.findOne('missing', adminUser)).rejects.toBeInstanceOf(
          NotFoundException,
        );
      });
    });

    describe('getStats edge cases', () => {
      it('defaults missing status buckets to zero for an admin', async () => {
        mockPrismaService.commission.groupBy
          .mockResolvedValueOnce([
            { status: 'COMPLETED', _sum: { amount: new Decimal('10') }, _count: { _all: 1 } },
          ])
          .mockResolvedValueOnce([]);

        const result = await service.getStats(adminUser);

        expect(result).toEqual({
          totalEarned: 10,
          totalPending: 0,
          totalCancelled: 0,
          completedCount: 1,
          pendingCount: 0,
          agentStats: [],
        });
        expect(mockPrismaService.user.findMany).not.toHaveBeenCalled();
      });

      it('does not count CANCELLED agent groups as earned or pending', async () => {
        mockPrismaService.commission.groupBy
          .mockResolvedValueOnce([])
          .mockResolvedValueOnce([
            { agentId: 'agent-1', status: 'CANCELLED', _sum: { amount: new Decimal('500') } },
          ]);
        mockPrismaService.user.findMany.mockResolvedValue([
          { id: 'agent-1', firstName: 'Agent', lastName: 'One', email: 'a1@test.com' },
        ]);

        const result = await service.getStats(adminUser);

        expect(result.agentStats).toEqual([
          { agentId: 'agent-1', name: 'Agent One', email: 'a1@test.com', earned: 0, pending: 0 },
        ]);
      });

      it('uses empty name and email when the agent row is missing from the lookup', async () => {
        mockPrismaService.commission.groupBy
          .mockResolvedValueOnce([])
          .mockResolvedValueOnce([
            { agentId: 'ghost', status: 'COMPLETED', _sum: { amount: new Decimal('12') } },
          ]);
        mockPrismaService.user.findMany.mockResolvedValue([]);

        const result = await service.getStats(adminUser);

        expect(result.agentStats).toEqual([
          { agentId: 'ghost', name: '', email: '', earned: 12, pending: 0 },
        ]);
      });

      it('uses the agent-specific grouped path for any non-ADMIN role', async () => {
        mockPrismaService.commission.groupBy.mockResolvedValueOnce([
          { status: 'PENDING', _sum: { amount: new Decimal('7') }, _count: { _all: 2 } },
        ]);

        const result = await service.getStats({ ...agentUser, role: 'USER' as any });

        expect(result).toEqual({ earned: 0, pending: 7, completedCount: 0, pendingCount: 2 });
        expect(mockPrismaService.commission.groupBy).toHaveBeenCalledTimes(1);
        expect(mockPrismaService.commission.groupBy).toHaveBeenCalledWith(
          expect.objectContaining({ where: { agentId: 'agent-1' } }),
        );
      });
    });
  });
});

// Issue #1683 – DTO/validation edge cases for CommissionListQueryDto
import { validate } from 'class-validator';
import { plainToInstance } from 'class-transformer';
import { CommissionListQueryDto, CommissionStatusDto } from './dto/commission.dto';

describe('CommissionListQueryDto validation (#1683)', () => {
  async function validateDto(plain: Record<string, unknown>) {
    const dto = plainToInstance(CommissionListQueryDto, plain);
    return validate(dto);
  }

  it('passes with all optional fields omitted', async () => {
    const errors = await validateDto({});
    expect(errors).toHaveLength(0);
  });

  it('passes with valid uuid agentId', async () => {
    const errors = await validateDto({ agentId: '123e4567-e89b-12d3-a456-426614174000' });
    expect(errors).toHaveLength(0);
  });

  it('fails when agentId is not a uuid', async () => {
    const errors = await validateDto({ agentId: 'not-a-uuid' });
    expect(errors.length).toBeGreaterThan(0);
    expect(errors[0].property).toBe('agentId');
  });

  it('fails when propertyId is not a uuid', async () => {
    const errors = await validateDto({ propertyId: 'bad-id' });
    expect(errors.length).toBeGreaterThan(0);
    expect(errors[0].property).toBe('propertyId');
  });

  it('fails when transactionId is not a uuid', async () => {
    const errors = await validateDto({ transactionId: 'bad-id' });
    expect(errors.length).toBeGreaterThan(0);
    expect(errors[0].property).toBe('transactionId');
  });

  it('passes with a valid CommissionStatusDto enum value', async () => {
    const errors = await validateDto({ status: CommissionStatusDto.COMPLETED });
    expect(errors).toHaveLength(0);
  });

  it('fails for an invalid status value', async () => {
    const errors = await validateDto({ status: 'UNKNOWN_STATUS' });
    expect(errors.length).toBeGreaterThan(0);
    expect(errors[0].property).toBe('status');
  });

  it('coerces page string to number and passes', async () => {
    const errors = await validateDto({ page: '2' });
    expect(errors).toHaveLength(0);
  });

  it('fails when page is below minimum (0)', async () => {
    const errors = await validateDto({ page: 0 });
    expect(errors.length).toBeGreaterThan(0);
    expect(errors[0].property).toBe('page');
  });

  it('fails when limit is below minimum (0)', async () => {
    const errors = await validateDto({ limit: 0 });
    expect(errors.length).toBeGreaterThan(0);
    expect(errors[0].property).toBe('limit');
  });

  it('defaults page to 1 when not provided', () => {
    const dto = plainToInstance(CommissionListQueryDto, {});
    expect(dto.page).toBe(1);
  });

  it('defaults limit to 20 when not provided', () => {
    const dto = plainToInstance(CommissionListQueryDto, {});
    expect(dto.limit).toBe(20);
  });
});
