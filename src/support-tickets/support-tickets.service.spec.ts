import { SupportTicketsService } from './support-tickets.service';
import { PrismaService } from '../database/prisma.service';
import { NotificationsService } from '../notifications/notifications.service';
import { BadRequestException, NotFoundException } from '@nestjs/common';

describe('SupportTicketsService', () => {
  let service: SupportTicketsService;
  let prisma: any;
  let notifications: jest.Mocked<Partial<NotificationsService>>;

  beforeEach(() => {
    prisma = {
      supportTicket: {
        create: jest
          .fn()
          .mockResolvedValue({ id: 'ticket-1', priority: 'HIGH', slaDeadline: new Date() }),
        findUnique: jest.fn().mockResolvedValue(null),
        findMany: jest.fn().mockResolvedValue([]),
        update: jest.fn().mockResolvedValue({}),
        updateMany: jest.fn().mockResolvedValue({ count: 0 }),
        count: jest.fn().mockResolvedValue(0),
        groupBy: jest.fn().mockResolvedValue([]),
      },
    };
    notifications = { sendNotification: jest.fn().mockResolvedValue(undefined) };
    service = new SupportTicketsService(
      prisma as unknown as PrismaService,
      notifications as unknown as NotificationsService,
    );
  });

  it('creates a ticket with correct SLA deadline for HIGH priority', async () => {
    const result = await service.createTicket('user-1', {
      subject: 'Test',
      description: 'Desc',
      priority: 'HIGH',
    } as any);
    expect(prisma.supportTicket.create).toHaveBeenCalled();
    expect(result.id).toBe('ticket-1');
  });

  describe('getTicketMetrics (#1432)', () => {
    it('derives total/open/resolved from a single grouped query', async () => {
      prisma.supportTicket.groupBy.mockResolvedValue([
        { status: 'NEW', _count: { _all: 3 } },
        { status: 'IN_PROGRESS', _count: { _all: 2 } },
        { status: 'WAITING_ON_CUSTOMER', _count: { _all: 1 } },
        { status: 'RESOLVED', _count: { _all: 4 } },
        { status: 'CLOSED', _count: { _all: 5 } },
      ]);
      prisma.supportTicket.count.mockResolvedValue(2);

      const metrics = await service.getTicketMetrics();

      expect(metrics).toEqual({ total: 15, open: 6, resolved: 9, breached: 2 });
    });

    it('issues one grouped query plus one breach count, not four counts', async () => {
      await service.getTicketMetrics('agent-1');

      expect(prisma.supportTicket.groupBy).toHaveBeenCalledTimes(1);
      expect(prisma.supportTicket.groupBy).toHaveBeenCalledWith(
        expect.objectContaining({ where: { assignedToId: 'agent-1' } }),
      );
      expect(prisma.supportTicket.count).toHaveBeenCalledTimes(1);
      expect(prisma.supportTicket.count).toHaveBeenCalledWith({
        where: { assignedToId: 'agent-1', slaBreached: true },
      });
    });

    it('returns zeroed buckets when there are no tickets', async () => {
      prisma.supportTicket.groupBy.mockResolvedValue([]);
      prisma.supportTicket.count.mockResolvedValue(0);

      await expect(service.getTicketMetrics()).resolves.toEqual({
        total: 0,
        open: 0,
        resolved: 0,
        breached: 0,
      });
    });
  });

  describe('checkSlaBreaches (#1432)', () => {
    it('marks every breached ticket with a single updateMany', async () => {
      prisma.supportTicket.findMany.mockResolvedValue([
        { id: 't1', priority: 'HIGH', assignedToId: 'agent-1', subject: 'A' },
        { id: 't2', priority: 'LOW', assignedToId: null, subject: 'B' },
        { id: 't3', priority: 'CRITICAL', assignedToId: 'agent-2', subject: 'C' },
      ]);

      await service.checkSlaBreaches();

      expect(prisma.supportTicket.updateMany).toHaveBeenCalledTimes(1);
      expect(prisma.supportTicket.updateMany).toHaveBeenCalledWith({
        where: { id: { in: ['t1', 't2', 't3'] } },
        data: { slaBreached: true },
      });
      expect(prisma.supportTicket.update).not.toHaveBeenCalled();
    });

    it('notifies only assigned agents', async () => {
      prisma.supportTicket.findMany.mockResolvedValue([
        { id: 't1', priority: 'HIGH', assignedToId: 'agent-1', subject: 'A' },
        { id: 't2', priority: 'LOW', assignedToId: null, subject: 'B' },
      ]);

      await service.checkSlaBreaches();

      expect(notifications.sendNotification).toHaveBeenCalledTimes(1);
      expect(notifications.sendNotification).toHaveBeenCalledWith(
        'agent-1',
        'SLA Breach Alert',
        expect.any(String),
        'SUPPORT_TICKET_SLA_BREACH',
        expect.objectContaining({ ticketId: 't1' }),
      );
    });

    it('does not write when there are no breaches', async () => {
      prisma.supportTicket.findMany.mockResolvedValue([]);

      await service.checkSlaBreaches();

      expect(prisma.supportTicket.updateMany).not.toHaveBeenCalled();
      expect(notifications.sendNotification).not.toHaveBeenCalled();
    });
  });

  describe('additional coverage (#1658)', () => {
    afterEach(() => {
      jest.restoreAllMocks();
    });

    describe('createTicket', () => {
      it('defaults category to GENERAL and priority to MEDIUM with a 24 hour SLA', async () => {
        const now = 1_700_000_000_000;
        jest.spyOn(Date, 'now').mockReturnValue(now);

        await service.createTicket('user-1', { subject: 'S', description: 'D' } as any);

        expect(prisma.supportTicket.create).toHaveBeenCalledWith({
          data: expect.objectContaining({
            userId: 'user-1',
            category: 'GENERAL',
            priority: 'MEDIUM',
            subject: 'S',
            description: 'D',
            slaDeadline: new Date(now + 24 * 60 * 60 * 1000),
          }),
        });
      });

      it.each([
        ['CRITICAL', 4],
        ['HIGH', 8],
        ['MEDIUM', 24],
        ['LOW', 72],
      ])('uses the %s SLA of %i hours', async (priority, hours) => {
        const now = 1_700_000_000_000;
        jest.spyOn(Date, 'now').mockReturnValue(now);

        await service.createTicket('user-1', { subject: 'S', description: 'D', priority } as any);

        expect(prisma.supportTicket.create).toHaveBeenCalledWith({
          data: expect.objectContaining({
            priority,
            slaDeadline: new Date(now + (hours as number) * 60 * 60 * 1000),
          }),
        });
      });

      it('falls back to the MEDIUM SLA but keeps an unknown priority string', async () => {
        const now = 1_700_000_000_000;
        jest.spyOn(Date, 'now').mockReturnValue(now);

        await service.createTicket('user-1', {
          subject: 'S',
          description: 'D',
          priority: 'URGENT',
        } as any);

        expect(prisma.supportTicket.create).toHaveBeenCalledWith({
          data: expect.objectContaining({
            priority: 'URGENT',
            slaDeadline: new Date(now + 24 * 60 * 60 * 1000),
          }),
        });
      });

      it('passes optional transactionId and propertyId through to persistence', async () => {
        await service.createTicket('user-1', {
          subject: 'S',
          description: 'D',
          transactionId: 'tx-1',
          propertyId: 'prop-1',
        } as any);

        expect(prisma.supportTicket.create).toHaveBeenCalledWith({
          data: expect.objectContaining({ transactionId: 'tx-1', propertyId: 'prop-1' }),
        });
      });
    });

    describe('getTicket', () => {
      it('loads the ticket with user, assignee and ordered notes', async () => {
        const ticket = { id: 't1', subject: 'S' };
        prisma.supportTicket.findUnique.mockResolvedValue(ticket);

        await expect(service.getTicket('t1')).resolves.toBe(ticket);
        expect(prisma.supportTicket.findUnique).toHaveBeenCalledWith({
          where: { id: 't1' },
          include: {
            user: { select: { id: true, firstName: true, lastName: true, email: true } },
            assignedTo: { select: { id: true, firstName: true, lastName: true, email: true } },
            notes: {
              orderBy: { createdAt: 'asc' },
              include: { author: { select: { id: true, firstName: true, lastName: true } } },
            },
          },
        });
      });

      it('throws NotFound when the ticket does not exist', async () => {
        prisma.supportTicket.findUnique.mockResolvedValue(null);

        await expect(service.getTicket('missing')).rejects.toBeInstanceOf(NotFoundException);
      });
    });

    describe('updateStatus', () => {
      it('sets firstResponseAt and notifies the user for NEW to IN_PROGRESS', async () => {
        prisma.supportTicket.findUnique.mockResolvedValue({
          id: 't1',
          status: 'NEW',
          firstResponseAt: null,
          userId: 'user-1',
          subject: 'Subj',
        });
        prisma.supportTicket.update.mockResolvedValue({
          id: 't1',
          userId: 'user-1',
          subject: 'Subj',
        });

        await service.updateStatus('t1', { status: 'IN_PROGRESS' });

        expect(prisma.supportTicket.update).toHaveBeenCalledWith(
          expect.objectContaining({
            data: expect.objectContaining({
              status: 'IN_PROGRESS',
              firstResponseAt: expect.any(Date),
            }),
          }),
        );
        expect(notifications.sendNotification).toHaveBeenCalledWith(
          'user-1',
          'Ticket Status Updated',
          'Your ticket "Subj" is now IN_PROGRESS.',
          'SUPPORT_TICKET_UPDATE',
          { ticketId: 't1', status: 'IN_PROGRESS' },
        );
      });

      it('sets resolvedAt on RESOLVED and closedAt on CLOSED', async () => {
        prisma.supportTicket.findUnique.mockResolvedValue({
          id: 't1',
          status: 'IN_PROGRESS',
          userId: null,
          subject: 'Subj',
        });
        await service.updateStatus('t1', { status: 'RESOLVED' });
        expect(prisma.supportTicket.update).toHaveBeenCalledWith(
          expect.objectContaining({
            data: expect.objectContaining({
              status: 'RESOLVED',
              resolvedAt: expect.any(Date),
            }),
          }),
        );

        prisma.supportTicket.findUnique.mockResolvedValue({
          id: 't1',
          status: 'RESOLVED',
          userId: null,
          subject: 'Subj',
        });
        await service.updateStatus('t1', { status: 'CLOSED' });
        expect(prisma.supportTicket.update).toHaveBeenLastCalledWith(
          expect.objectContaining({
            data: expect.objectContaining({ status: 'CLOSED', closedAt: expect.any(Date) }),
          }),
        );
      });

      it('does not set firstResponseAt when it is already recorded', async () => {
        prisma.supportTicket.findUnique.mockResolvedValue({
          id: 't1',
          status: 'NEW',
          firstResponseAt: new Date(),
          userId: null,
          subject: 'Subj',
        });

        await service.updateStatus('t1', { status: 'IN_PROGRESS' });

        expect(prisma.supportTicket.update).toHaveBeenCalledWith(
          expect.objectContaining({ data: { status: 'IN_PROGRESS' } }),
        );
      });

      it('does not notify when the updated ticket has no userId', async () => {
        prisma.supportTicket.findUnique.mockResolvedValue({
          id: 't1',
          status: 'NEW',
          firstResponseAt: new Date(),
          userId: null,
          subject: 'Subj',
        });
        prisma.supportTicket.update.mockResolvedValue({ id: 't1', userId: null });

        await service.updateStatus('t1', { status: 'IN_PROGRESS' });

        expect(notifications.sendNotification).not.toHaveBeenCalled();
      });

      it('rejects an invalid transition with the allowed statuses in the message', async () => {
        prisma.supportTicket.findUnique.mockResolvedValue({ id: 't1', status: 'NEW' });

        await expect(service.updateStatus('t1', { status: 'RESOLVED' })).rejects.toThrow(
          'Cannot transition from NEW to RESOLVED. Allowed: IN_PROGRESS, CLOSED',
        );
        expect(prisma.supportTicket.update).not.toHaveBeenCalled();
      });

      it('rejects any transition from an unrecognised current status', async () => {
        prisma.supportTicket.findUnique.mockResolvedValue({ id: 't1', status: 'UNKNOWN' });

        await expect(service.updateStatus('t1', { status: 'CLOSED' })).rejects.toBeInstanceOf(
          BadRequestException,
        );
        expect(prisma.supportTicket.update).not.toHaveBeenCalled();
      });

      it('throws NotFound when the ticket is missing', async () => {
        prisma.supportTicket.findUnique.mockResolvedValue(null);

        await expect(service.updateStatus('t1', { status: 'CLOSED' })).rejects.toBeInstanceOf(
          NotFoundException,
        );
      });

      it('adds a public note when an actor and notes are supplied', async () => {
        prisma.supportTicketNote = { create: jest.fn().mockResolvedValue({ id: 'note-1' }) };
        prisma.supportTicket.findUnique.mockResolvedValue({
          id: 't1',
          status: 'IN_PROGRESS',
          firstResponseAt: new Date(),
          userId: null,
          subject: 'Subj',
        });

        await service.updateStatus('t1', { status: 'CLOSED', notes: 'done' }, 'actor-1');

        expect(prisma.supportTicketNote.create).toHaveBeenCalledWith({
          data: { ticketId: 't1', authorId: 'actor-1', content: 'done', isPublic: true },
          include: { author: { select: { id: true, firstName: true, lastName: true } } },
        });
      });
    });

    describe('assignTicket', () => {
      it('moves a NEW ticket to IN_PROGRESS, records firstResponseAt and notifies the agent', async () => {
        prisma.supportTicket.findUnique.mockResolvedValue({
          id: 't1',
          status: 'NEW',
          subject: 'Subj',
          priority: 'HIGH',
        });

        await service.assignTicket('t1', { agentId: 'agent-2' });

        expect(prisma.supportTicket.update).toHaveBeenCalledWith(
          expect.objectContaining({
            data: expect.objectContaining({
              assignedToId: 'agent-2',
              status: 'IN_PROGRESS',
              firstResponseAt: expect.any(Date),
            }),
          }),
        );
        expect(notifications.sendNotification).toHaveBeenCalledWith(
          'agent-2',
          'Ticket Assigned',
          'You have been assigned ticket "Subj".',
          'SUPPORT_TICKET_ASSIGNED',
          { ticketId: 't1', priority: 'HIGH' },
        );
      });

      it('keeps a non-NEW status and does not set firstResponseAt', async () => {
        prisma.supportTicket.findUnique.mockResolvedValue({
          id: 't1',
          status: 'WAITING_ON_CUSTOMER',
          subject: 'Subj',
          priority: 'LOW',
        });

        await service.assignTicket('t1', { agentId: 'agent-2' });

        expect(prisma.supportTicket.update).toHaveBeenCalledWith(
          expect.objectContaining({
            data: { assignedToId: 'agent-2', status: 'WAITING_ON_CUSTOMER' },
          }),
        );
      });

      it('throws NotFound when the ticket is missing', async () => {
        prisma.supportTicket.findUnique.mockResolvedValue(null);

        await expect(service.assignTicket('t1', { agentId: 'agent-2' })).rejects.toBeInstanceOf(
          NotFoundException,
        );
        expect(notifications.sendNotification).not.toHaveBeenCalled();
      });
    });

    describe('addNote', () => {
      beforeEach(() => {
        prisma.supportTicketNote = { create: jest.fn().mockResolvedValue({ id: 'note-1' }) };
      });

      it('records firstResponseAt and defaults isPublic to true', async () => {
        prisma.supportTicket.findUnique.mockResolvedValue({ id: 't1', firstResponseAt: null });

        await service.addNote('t1', { content: 'hello' }, 'author-1');

        expect(prisma.supportTicket.update).toHaveBeenCalledWith({
          where: { id: 't1' },
          data: { firstResponseAt: expect.any(Date) },
        });
        expect(prisma.supportTicketNote.create).toHaveBeenCalledWith({
          data: { ticketId: 't1', authorId: 'author-1', content: 'hello', isPublic: true },
          include: { author: { select: { id: true, firstName: true, lastName: true } } },
        });
      });

      it('does not touch firstResponseAt when it is already set', async () => {
        prisma.supportTicket.findUnique.mockResolvedValue({
          id: 't1',
          firstResponseAt: new Date(),
        });

        await service.addNote('t1', { content: 'hello' }, 'author-1');

        expect(prisma.supportTicket.update).not.toHaveBeenCalled();
        expect(prisma.supportTicketNote.create).toHaveBeenCalledTimes(1);
      });

      it('respects an explicit isPublic false', async () => {
        prisma.supportTicket.findUnique.mockResolvedValue({
          id: 't1',
          firstResponseAt: new Date(),
        });

        await service.addNote('t1', { content: 'internal', isPublic: false }, 'author-1');

        expect(prisma.supportTicketNote.create).toHaveBeenCalledWith(
          expect.objectContaining({
            data: expect.objectContaining({ isPublic: false, content: 'internal' }),
          }),
        );
      });

      it('throws NotFound when the ticket is missing', async () => {
        prisma.supportTicket.findUnique.mockResolvedValue(null);

        await expect(service.addNote('t1', { content: 'x' }, 'author-1')).rejects.toBeInstanceOf(
          NotFoundException,
        );
        expect(prisma.supportTicketNote.create).not.toHaveBeenCalled();
      });
    });

    describe('listTickets', () => {
      it('applies every filter, ordering, skip/take and returns totalPages', async () => {
        prisma.supportTicket.findMany.mockResolvedValue([]);
        prisma.supportTicket.count.mockResolvedValue(5);

        const result = await service.listTickets({
          userId: 'u1',
          assignedToId: 'a1',
          status: 'NEW',
          priority: 'HIGH',
          category: 'GENERAL',
          page: 2,
          limit: 5,
        });

        expect(prisma.supportTicket.findMany).toHaveBeenCalledWith(
          expect.objectContaining({
            where: {
              userId: 'u1',
              assignedToId: 'a1',
              status: 'NEW',
              priority: 'HIGH',
              category: 'GENERAL',
            },
            orderBy: [{ priority: 'asc' }, { createdAt: 'desc' }],
            skip: 5,
            take: 5,
          }),
        );
        expect(result).toEqual({
          tickets: [],
          total: 5,
          page: 2,
          limit: 5,
          totalPages: 1,
        });
      });

      it('defaults falsy page and limit values to page 1 and limit 20', async () => {
        prisma.supportTicket.findMany.mockResolvedValue([]);
        prisma.supportTicket.count.mockResolvedValue(0);

        const result = await service.listTickets({ page: 0, limit: 0 });

        expect(prisma.supportTicket.findMany).toHaveBeenCalledWith(
          expect.objectContaining({ skip: 0, take: 20 }),
        );
        expect(result.page).toBe(1);
        expect(result.limit).toBe(20);
        expect(result.totalPages).toBe(0);
      });
    });

    describe('getUnassignedTickets', () => {
      it('queries only unbreached-assignment NEW tickets ordered by oldest first', async () => {
        prisma.supportTicket.findMany.mockResolvedValue([]);

        await service.getUnassignedTickets();

        expect(prisma.supportTicket.findMany).toHaveBeenCalledWith({
          where: { assignedToId: null, status: 'NEW' },
          include: { user: { select: { id: true, firstName: true, lastName: true, email: true } } },
          orderBy: { createdAt: 'asc' },
        });
      });
    });

    describe('getSlaInfo', () => {
      it('returns null deadline and timeRemaining when no SLA is set', async () => {
        prisma.supportTicket.findUnique.mockResolvedValue({
          id: 't1',
          slaDeadline: null,
          slaBreached: true,
        });

        await expect(service.getSlaInfo('t1')).resolves.toEqual({
          deadline: null,
          breached: true,
          timeRemaining: null,
        });
      });

      it('formats the remaining time for a future deadline', async () => {
        const deadline = new Date(Date.now() + 5 * 60 * 60 * 1000 + 30 * 60 * 1000 + 10_000);
        prisma.supportTicket.findUnique.mockResolvedValue({
          id: 't1',
          slaDeadline: deadline,
          slaBreached: false,
        });

        await expect(service.getSlaInfo('t1')).resolves.toEqual({
          deadline,
          breached: false,
          timeRemaining: '5h 30m',
        });
      });

      it('reports a past deadline as breached with no remaining time', async () => {
        const deadline = new Date(Date.now() - 60 * 1000);
        prisma.supportTicket.findUnique.mockResolvedValue({
          id: 't1',
          slaDeadline: deadline,
          slaBreached: false,
        });

        await expect(service.getSlaInfo('t1')).resolves.toEqual({
          deadline,
          breached: true,
          timeRemaining: null,
        });
      });

      it('treats a future deadline as breached when the flag is already set', async () => {
        prisma.supportTicket.findUnique.mockResolvedValue({
          id: 't1',
          slaDeadline: new Date(Date.now() + 60 * 60 * 1000),
          slaBreached: true,
        });

        const result = await service.getSlaInfo('t1');

        expect(result.breached).toBe(true);
        expect(result.timeRemaining).toBeNull();
      });

      it('throws NotFound when the ticket is missing', async () => {
        prisma.supportTicket.findUnique.mockResolvedValue(null);

        await expect(service.getSlaInfo('t1')).rejects.toBeInstanceOf(NotFoundException);
      });
    });

    describe('checkSlaBreaches query shape', () => {
      it('selects only unbreached open tickets whose deadline is in the past', async () => {
        prisma.supportTicket.findMany.mockResolvedValue([]);

        await service.checkSlaBreaches();

        expect(prisma.supportTicket.findMany).toHaveBeenCalledWith({
          where: {
            slaBreached: false,
            status: { in: ['NEW', 'IN_PROGRESS', 'WAITING_ON_CUSTOMER'] },
            slaDeadline: { lt: expect.any(Date) },
          },
          include: { user: { select: { id: true, firstName: true, email: true } } },
        });
      });
    });
  });
});
