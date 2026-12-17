import { OpenHouseService } from './open-house.service';
import { PrismaService } from '../database/prisma.service';
import { NotificationsService } from '../notifications/notifications.service';
import { NotFoundException } from '@nestjs/common';

const mockNotifications = { sendNotification: jest.fn().mockResolvedValue(undefined) };

function makeService(prismaOverrides: Partial<Record<string, any>> = {}) {
  const prisma: any = {
    openHouse: {
      create: jest.fn().mockResolvedValue({ id: 'oh-1' }),
      findUnique: jest.fn().mockResolvedValue(null),
      update: jest.fn().mockResolvedValue({ id: 'oh-1', isCancelled: true }),
      findMany: jest.fn().mockResolvedValue([]),
    },
    openHouseRsvp: {
      upsert: jest.fn().mockResolvedValue({ id: 'rsvp-1', status: 'GOING' }),
    },
    property: {
      findUnique: jest
        .fn()
        .mockResolvedValue({ id: 'prop-1', title: 'Test Property', address: '123 Main St' }),
    },
    tourRequest: {
      create: jest
        .fn()
        .mockResolvedValue({ id: 'tour-1', property: { title: 'Test', address: '1 St' } }),
      findUnique: jest.fn().mockResolvedValue(null),
      findMany: jest.fn().mockResolvedValue([]),
      update: jest.fn().mockResolvedValue({ id: 'tour-1', property: { title: 'Test' } }),
    },
    agentAvailability: {
      findFirst: jest.fn().mockResolvedValue(null),
      create: jest.fn().mockResolvedValue({ id: 'avail-1' }),
      update: jest.fn().mockResolvedValue({ id: 'avail-1' }),
      findMany: jest.fn().mockResolvedValue([]),
      delete: jest.fn().mockResolvedValue({ id: 'avail-1' }),
    },
    ...prismaOverrides,
  };
  const notifications = {
    ...mockNotifications,
    sendNotification: jest.fn().mockResolvedValue(undefined),
  };
  return {
    service: new OpenHouseService(
      prisma as unknown as PrismaService,
      notifications as unknown as NotificationsService,
    ),
    prisma,
    notifications,
  };
}

describe('OpenHouseService', () => {
  it('should be defined', () => {
    const { service } = makeService();
    expect(service).toBeDefined();
  });

  // ─── create ────────────────────────────────────────────────────────────────

  describe('create', () => {
    it('creates an open house with the given DTO', async () => {
      const { service, prisma } = makeService();
      prisma.openHouse.create.mockResolvedValue({ id: 'oh-1', title: 'Open Day' });
      const dto = {
        propertyId: 'prop-1',
        title: 'Open Day',
        startAt: '2025-01-01T10:00:00Z',
        endAt: '2025-01-01T12:00:00Z',
      };
      const result = await service.create(dto);
      expect(result.id).toBe('oh-1');
      expect(prisma.openHouse.create).toHaveBeenCalledWith({
        data: expect.objectContaining({ propertyId: 'prop-1', title: 'Open Day' }),
      });
    });

    it('defaults title to "Open House" when not provided', async () => {
      const { service, prisma } = makeService();
      prisma.openHouse.create.mockResolvedValue({ id: 'oh-2', title: 'Open House' });
      await service.create({
        propertyId: 'prop-1',
        startAt: '2025-01-01T10:00:00Z',
        endAt: '2025-01-01T12:00:00Z',
      });
      expect(prisma.openHouse.create).toHaveBeenCalledWith({
        data: expect.objectContaining({ title: 'Open House' }),
      });
    });
  });

  // ─── findOne ───────────────────────────────────────────────────────────────

  describe('findOne', () => {
    it('throws NotFoundException when open house not found', async () => {
      const { service } = makeService();
      await expect(service.findOne('missing-id')).rejects.toThrow(NotFoundException);
    });

    it('returns the open house when found', async () => {
      const { service, prisma } = makeService();
      const mockOH = { id: 'oh-1', title: 'Open Day', rsvps: [], property: {} };
      prisma.openHouse.findUnique.mockResolvedValue(mockOH);
      const result = await service.findOne('oh-1');
      expect(result).toBe(mockOH);
    });
  });

  // ─── cancel ────────────────────────────────────────────────────────────────

  describe('cancel', () => {
    it('marks the open house as cancelled', async () => {
      const { service, prisma } = makeService();
      await service.cancel('oh-1');
      expect(prisma.openHouse.update).toHaveBeenCalledWith({
        where: { id: 'oh-1' },
        data: expect.objectContaining({ isCancelled: true }),
      });
    });
  });

  // ─── rsvp ──────────────────────────────────────────────────────────────────

  describe('rsvp', () => {
    it('throws NotFoundException when open house does not exist', async () => {
      const { service } = makeService();
      await expect(
        service.rsvp('no-oh', { userId: 'u-1', status: 'GOING' as any }),
      ).rejects.toThrow(NotFoundException);
    });

    it('upserts the RSVP and sends a notification', async () => {
      const { service, prisma, notifications } = makeService();
      prisma.openHouse.findUnique.mockResolvedValue({
        id: 'oh-1',
        title: 'Open Day',
        startAt: new Date(),
        endAt: new Date(),
        property: { title: 'Test Property', address: '123 Main St' },
      });
      prisma.openHouseRsvp.upsert.mockResolvedValue({ id: 'rsvp-1', status: 'GOING' });

      const result = await service.rsvp('oh-1', { userId: 'u-1', status: 'GOING' as any });

      expect(result.status).toBe('GOING');
      expect(notifications.sendNotification).toHaveBeenCalledWith(
        'u-1',
        expect.any(String),
        expect.any(String),
        'OPEN_HOUSE_RSVP',
        expect.any(Object),
      );
    });

    it('updates existing RSVP when user RSVPs again', async () => {
      const { service, prisma } = makeService();
      prisma.openHouse.findUnique.mockResolvedValue({
        id: 'oh-1',
        title: 'Open Day',
        startAt: new Date(),
        endAt: new Date(),
        property: { title: 'Test Property', address: '123 Main St' },
      });
      prisma.openHouseRsvp.upsert.mockResolvedValue({ id: 'rsvp-1', status: 'NOT_GOING' });

      const result = await service.rsvp('oh-1', { userId: 'u-1', status: 'NOT_GOING' as any });
      expect(result.status).toBe('NOT_GOING');
    });
  });

  // ─── Tour Requests ─────────────────────────────────────────────────────────

  describe('createTourRequest', () => {
    it('throws NotFoundException when property does not exist', async () => {
      const { service, prisma } = makeService();
      prisma.property.findUnique.mockResolvedValue(null);
      await expect(
        service.createTourRequest('u-1', {
          propertyId: 'bad-prop',
          requestedAt: new Date().toISOString(),
        }),
      ).rejects.toThrow(NotFoundException);
    });

    it('creates a tour request and returns it', async () => {
      const { service, prisma } = makeService();
      const mockTour = {
        id: 'tour-1',
        property: { title: 'Test', address: '1 St' },
        requester: {},
      };
      prisma.tourRequest.create.mockResolvedValue(mockTour);

      const result = await service.createTourRequest('u-1', {
        propertyId: 'prop-1',
        requestedAt: new Date().toISOString(),
      });
      expect(result.id).toBe('tour-1');
    });

    it('sends notification to agent when agentId is provided', async () => {
      const { service, prisma, notifications } = makeService();
      prisma.tourRequest.create.mockResolvedValue({
        id: 'tour-1',
        property: { title: 'Test', address: '1 St' },
        requester: {},
      });

      await service.createTourRequest('u-1', {
        propertyId: 'prop-1',
        agentId: 'agent-1',
        requestedAt: new Date().toISOString(),
      });

      expect(notifications.sendNotification).toHaveBeenCalledWith(
        'agent-1',
        expect.any(String),
        expect.any(String),
        'TOUR_REQUEST',
        expect.any(Object),
      );
    });

    it('does NOT send notification when no agentId', async () => {
      const { service, prisma, notifications } = makeService();
      prisma.tourRequest.create.mockResolvedValue({
        id: 'tour-1',
        property: { title: 'Test', address: '1 St' },
        requester: {},
      });

      await service.createTourRequest('u-1', {
        propertyId: 'prop-1',
        requestedAt: new Date().toISOString(),
      });

      expect(notifications.sendNotification).not.toHaveBeenCalled();
    });
  });

  describe('getTourRequest', () => {
    it('throws NotFoundException when tour not found', async () => {
      const { service } = makeService();
      await expect(service.getTourRequest('no-tour')).rejects.toThrow(NotFoundException);
    });

    it('returns the tour request when found', async () => {
      const { service, prisma } = makeService();
      const mockTour = { id: 'tour-1', property: {}, requester: {}, agent: {} };
      prisma.tourRequest.findUnique.mockResolvedValue(mockTour);
      const result = await service.getTourRequest('tour-1');
      expect(result.id).toBe('tour-1');
    });
  });

  describe('updateTourStatus', () => {
    it('throws NotFoundException when tour not found', async () => {
      const { service } = makeService();
      await expect(service.updateTourStatus('no-tour', { status: 'CONFIRMED' })).rejects.toThrow(
        NotFoundException,
      );
    });

    it('sets confirmedAt when status is CONFIRMED', async () => {
      const { service, prisma } = makeService();
      prisma.tourRequest.findUnique.mockResolvedValue({ id: 'tour-1', requesterId: 'u-1' });
      prisma.tourRequest.update.mockResolvedValue({ id: 'tour-1', property: { title: 'Test' } });

      await service.updateTourStatus('tour-1', { status: 'CONFIRMED' });

      expect(prisma.tourRequest.update).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({ confirmedAt: expect.any(Date) }),
        }),
      );
    });

    it('sends notification to requester on status update', async () => {
      const { service, prisma, notifications } = makeService();
      prisma.tourRequest.findUnique.mockResolvedValue({ id: 'tour-1', requesterId: 'u-1' });
      prisma.tourRequest.update.mockResolvedValue({ id: 'tour-1', property: { title: 'Test' } });

      await service.updateTourStatus('tour-1', { status: 'CANCELLED' });

      expect(notifications.sendNotification).toHaveBeenCalledWith(
        'u-1',
        expect.any(String),
        expect.any(String),
        'TOUR_STATUS_UPDATE',
        expect.any(Object),
      );
    });
  });

  // ─── Agent Availability ────────────────────────────────────────────────────

  describe('setAgentAvailability', () => {
    it('creates availability when none exists', async () => {
      const { service, prisma } = makeService();
      prisma.agentAvailability.findFirst.mockResolvedValue(null);
      prisma.agentAvailability.create.mockResolvedValue({ id: 'avail-1' });

      const result = await service.setAgentAvailability('agent-1', {
        dayOfWeek: 1,
        startTime: '09:00',
        endTime: '17:00',
      });
      expect(result.id).toBe('avail-1');
      expect(prisma.agentAvailability.create).toHaveBeenCalled();
    });

    it('updates availability when a matching slot exists', async () => {
      const { service, prisma } = makeService();
      prisma.agentAvailability.findFirst.mockResolvedValue({ id: 'avail-existing' });
      prisma.agentAvailability.update.mockResolvedValue({ id: 'avail-existing' });

      const result = await service.setAgentAvailability('agent-1', {
        dayOfWeek: 1,
        startTime: '09:00',
        endTime: '18:00',
      });
      expect(result.id).toBe('avail-existing');
      expect(prisma.agentAvailability.update).toHaveBeenCalled();
    });
  });

  describe('removeAgentAvailability', () => {
    it('deletes the availability slot and returns deleted:true', async () => {
      const { service, prisma } = makeService();
      const result = await service.removeAgentAvailability('avail-1');
      expect(prisma.agentAvailability.delete).toHaveBeenCalledWith({ where: { id: 'avail-1' } });
      expect(result).toEqual({ deleted: true });
    });
  });

  // ─── iCal Export ───────────────────────────────────────────────────────────

  describe('exportTourICal', () => {
    it('returns a valid iCal string beginning with BEGIN:VCALENDAR', async () => {
      const { service } = makeService();
      const result = await service.exportTourICal('u-1');
      expect(result).toMatch(/^BEGIN:VCALENDAR/);
      expect(result).toMatch(/END:VCALENDAR/);
    });

    it('includes VEVENT blocks for pending/confirmed tours', async () => {
      const { service, prisma } = makeService();
      prisma.tourRequest.findMany.mockResolvedValue([
        {
          id: 'tour-1',
          requestedAt: new Date('2025-06-01T10:00:00Z'),
          notes: 'Test tour',
          status: 'CONFIRMED',
          property: { title: 'Test Property', address: '123 Main St' },
        },
      ]);

      const result = await service.exportTourICal('u-1');
      expect(result).toContain('BEGIN:VEVENT');
      expect(result).toContain('tour-1@propchain');
      expect(result).toContain('Test Property');
    });
  });
});
