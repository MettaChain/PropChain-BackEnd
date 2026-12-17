import 'reflect-metadata';
import { InternalServerErrorException, NotFoundException } from '@nestjs/common';
import { GUARDS_METADATA } from '@nestjs/common/constants';
import { Test, TestingModule } from '@nestjs/testing';
import { validate } from 'class-validator';
import { plainToInstance } from 'class-transformer';
import { Response } from 'express';
import { PropertiesController } from './properties.controller';
import { PropertiesService } from './properties.service';
import { PropertyReportService } from './report/property-report.service';
import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard';
import { RolesGuard } from '../auth/guards/roles.guard';
import { ROLES_KEY } from '../auth/decorators/roles.decorator';
import { PropertiesRouteRateLimitGuard } from './guards/properties-route-rate-limit.guard';
import { PropertiesMetricsInterceptor } from './interceptors/properties-metrics.interceptor';
import { PropertiesTraceInterceptor } from './interceptors/properties-trace.interceptor';
import { ListingsMetricsInterceptor } from './interceptors/listings-metrics.interceptor';
import { PropertyInjectionGuardPipe } from './pipes/injection-guard.pipe';
import { AuthUserPayload } from '../auth/types/auth-user.type';
import { PropertyStatus, UserRole, UserTier } from '../types/prisma.types';
import { SearchPropertiesDto } from './dto/search-properties.dto';
import {
  PropertiesPaginationQueryDto,
  PROPERTIES_DEFAULT_PAGE_SIZE,
} from './dto/pagination-query.dto';
import {
  BulkPropertyDeleteDto,
  BulkPropertyExportDto,
  BulkPropertyStatusUpdateDto,
} from './dto/bulk-operations.dto';
import { TransitionPropertyStatusDto } from './dto/transition-status.dto';
import { AssignAgentDto } from './dto/agent-assignment.dto';
import { CreateAmenityDto } from './dto/amenity.dto';

describe('PropertiesController', () => {
  let controller: PropertiesController;

  const propertiesService = {
    create: jest.fn(),
    findAll: jest.fn(),
    findAllPaginated: jest.fn(),
    searchProperties: jest.fn(),
    findOne: jest.fn(),
    update: jest.fn(),
    remove: jest.fn(),
    restore: jest.fn(),
    transitionStatus: jest.fn(),
    approveProperty: jest.fn(),
    rejectProperty: jest.fn(),
    bulkUpdatePropertyStatus: jest.fn(),
    bulkDeleteProperties: jest.fn(),
    bulkExportProperties: jest.fn(),
    assignAgent: jest.fn(),
    updateAgentAssignment: jest.fn(),
    removeAgentAssignment: jest.fn(),
    getAgents: jest.fn(),
    addAmenity: jest.fn(),
    getAmenities: jest.fn(),
    updateAmenity: jest.fn(),
    removeAmenity: jest.fn(),
  };
  const reportService = { generatePropertyReport: jest.fn() };

  const admin = {
    sub: 'admin-1',
    email: 'admin@example.com',
    role: UserRole.ADMIN,
    tier: UserTier.FREE,
    type: 'access',
  } as AuthUserPayload;
  const owner = {
    sub: 'owner-1',
    email: 'owner@example.com',
    role: UserRole.USER,
    tier: UserTier.FREE,
    type: 'access',
  } as AuthUserPayload;

  beforeEach(async () => {
    jest.resetAllMocks();

    const module: TestingModule = await Test.createTestingModule({
      controllers: [PropertiesController],
      providers: [
        { provide: PropertiesService, useValue: propertiesService },
        { provide: PropertyReportService, useValue: reportService },
        {
          provide: PropertiesMetricsInterceptor,
          useValue: {
            intercept: (_context: unknown, next: { handle: () => unknown }) => next.handle(),
          },
        },
        {
          provide: PropertiesTraceInterceptor,
          useValue: {
            intercept: (_context: unknown, next: { handle: () => unknown }) => next.handle(),
          },
        },
        {
          provide: ListingsMetricsInterceptor,
          useValue: {
            intercept: (_context: unknown, next: { handle: () => unknown }) => next.handle(),
          },
        },
        { provide: PropertyInjectionGuardPipe, useValue: { transform: (value: unknown) => value } },
      ],
    })
      .overrideGuard(JwtAuthGuard)
      .useValue({ canActivate: () => true })
      .overrideGuard(RolesGuard)
      .useValue({ canActivate: () => true })
      .overrideGuard(PropertiesRouteRateLimitGuard)
      .useValue({ canActivate: () => true })
      .compile();

    controller = module.get<PropertiesController>(PropertiesController);
  });

  it('should be defined', () => {
    expect(controller).toBeDefined();
  });

  describe('delegation', () => {
    it('create passes the body and the current user id to the service', async () => {
      const dto = { title: 'Loft' } as never;
      propertiesService.create.mockResolvedValue({ id: 'p1' });

      await expect(controller.create(dto, owner)).resolves.toEqual({ id: 'p1' });
      expect(propertiesService.create).toHaveBeenCalledWith(dto, 'owner-1');
    });

    it('search passes the query DTO through to the service', async () => {
      const dto = { city: 'Austin', page: 2 } as SearchPropertiesDto;
      propertiesService.searchProperties.mockResolvedValue({ items: [], total: 0 });

      await expect(controller.search(dto)).resolves.toEqual({ items: [], total: 0 });
      expect(propertiesService.searchProperties).toHaveBeenCalledWith(dto);
    });

    it('update passes the id, body and current user id to the service', async () => {
      const dto = { price: 300000 } as never;
      propertiesService.update.mockResolvedValue({ id: 'p1' });

      await expect(controller.update('p1', dto, admin)).resolves.toEqual({ id: 'p1' });
      expect(propertiesService.update).toHaveBeenCalledWith('p1', dto, 'admin-1');
    });

    it.each([
      ['remove', 'remove'],
      ['restore', 'restore'],
      ['approve', 'approveProperty'],
      ['reject', 'rejectProperty'],
    ])('%s forwards the id and the full user payload', async (handler, serviceMethod) => {
      (propertiesService as Record<string, jest.Mock>)[serviceMethod].mockResolvedValue({
        id: 'p1',
      });

      await expect(
        (controller as unknown as Record<string, (...args: unknown[]) => unknown>)[handler](
          'p1',
          admin,
        ),
      ).resolves.toEqual({ id: 'p1' });
      expect((propertiesService as Record<string, jest.Mock>)[serviceMethod]).toHaveBeenCalledWith(
        'p1',
        admin,
      );
    });

    it('transitionStatus forwards status, actor id and actor role', async () => {
      propertiesService.transitionStatus.mockResolvedValue({ id: 'p1' });

      await expect(
        controller.transitionStatus('p1', { status: PropertyStatus.PENDING }, owner),
      ).resolves.toEqual({ id: 'p1' });
      expect(propertiesService.transitionStatus).toHaveBeenCalledWith(
        'p1',
        PropertyStatus.PENDING,
        'owner-1',
        UserRole.USER,
      );
    });

    it('bulk endpoints forward only their documented body fields', async () => {
      propertiesService.bulkUpdatePropertyStatus.mockResolvedValue({ updatedCount: 2 });
      propertiesService.bulkDeleteProperties.mockResolvedValue({ deletedCount: 1 });
      propertiesService.bulkExportProperties.mockResolvedValue({ total: 0, data: [] });

      await controller.bulkUpdatePropertyStatus(
        { propertyIds: ['p1'], status: PropertyStatus.ACTIVE },
        admin,
      );
      await controller.bulkDeleteProperties({ propertyIds: ['p1'] }, admin);
      await controller.bulkExportProperties({ propertyIds: ['p1'], filter: 'loft' }, admin);

      expect(propertiesService.bulkUpdatePropertyStatus).toHaveBeenCalledWith(
        ['p1'],
        PropertyStatus.ACTIVE,
      );
      expect(propertiesService.bulkDeleteProperties).toHaveBeenCalledWith(['p1']);
      expect(propertiesService.bulkExportProperties).toHaveBeenCalledWith(['p1'], 'loft');
    });

    it('agent endpoints forward property, agent and actor details', async () => {
      propertiesService.assignAgent.mockResolvedValue({ id: 'pa1' });
      propertiesService.updateAgentAssignment.mockResolvedValue({ id: 'pa1' });
      propertiesService.removeAgentAssignment.mockResolvedValue({ id: 'pa1' });
      propertiesService.getAgents.mockResolvedValue([]);

      await controller.assignAgent('p1', { agentId: 'a1' } as AssignAgentDto, owner);
      await controller.updateAgentAssignment('p1', 'a1', {}, owner);
      await controller.removeAgentAssignment('p1', 'a1', owner);
      await expect(controller.getAgents('p1')).resolves.toEqual([]);

      expect(propertiesService.assignAgent).toHaveBeenCalledWith('p1', { agentId: 'a1' }, owner);
      expect(propertiesService.updateAgentAssignment).toHaveBeenCalledWith('p1', 'a1', {}, owner);
      expect(propertiesService.removeAgentAssignment).toHaveBeenCalledWith('p1', 'a1', owner);
      expect(propertiesService.getAgents).toHaveBeenCalledWith('p1');
    });

    it('amenity endpoints forward property and amenity identifiers', async () => {
      propertiesService.addAmenity.mockResolvedValue({ id: 'am1' });
      propertiesService.getAmenities.mockResolvedValue([]);
      propertiesService.updateAmenity.mockResolvedValue({ id: 'am1' });
      propertiesService.removeAmenity.mockResolvedValue({ id: 'am1' });

      await controller.addAmenity('p1', { name: 'Pool' } as CreateAmenityDto);
      await expect(controller.getAmenities('p1')).resolves.toEqual([]);
      await controller.updateAmenity('p1', 'am1', {});
      await controller.removeAmenity('p1', 'am1');

      expect(propertiesService.addAmenity).toHaveBeenCalledWith('p1', { name: 'Pool' });
      expect(propertiesService.getAmenities).toHaveBeenCalledWith('p1');
      expect(propertiesService.updateAmenity).toHaveBeenCalledWith('p1', 'am1', {});
      expect(propertiesService.removeAmenity).toHaveBeenCalledWith('p1', 'am1');
    });
  });

  describe('findAll response shaping', () => {
    it('returns the plain array when no paging parameter is supplied', async () => {
      const rows = [{ id: 'p1' }];
      propertiesService.findAll.mockResolvedValue(rows);

      await expect(controller.findAll()).resolves.toBe(rows);
      expect(propertiesService.findAll).toHaveBeenCalledTimes(1);
      expect(propertiesService.findAllPaginated).not.toHaveBeenCalled();
    });

    it('wraps rows and page metadata when page and limit are supplied', async () => {
      propertiesService.findAllPaginated.mockResolvedValue({
        items: [{ id: 'p1' }],
        total: 42,
      });

      const result = await controller.findAll({ page: 3, limit: 10 });

      expect(propertiesService.findAllPaginated).toHaveBeenCalledWith(3, 10);
      expect(result).toEqual({
        data: [{ id: 'p1' }],
        meta: { page: 3, limit: 10, total: 42, totalPages: 5, hasNext: true },
      });
    });

    it('defaults page to 1 and limit to the configured page size', async () => {
      propertiesService.findAllPaginated.mockResolvedValue({ items: [], total: 0 });

      const result = await controller.findAll({ limit: PROPERTIES_DEFAULT_PAGE_SIZE });

      expect(propertiesService.findAllPaginated).toHaveBeenCalledWith(
        1,
        PROPERTIES_DEFAULT_PAGE_SIZE,
      );
      expect(result.meta).toEqual({
        page: 1,
        limit: PROPERTIES_DEFAULT_PAGE_SIZE,
        total: 0,
        totalPages: 1,
        hasNext: false,
      });
    });
  });

  describe('findOne', () => {
    it('returns the property from the service', async () => {
      propertiesService.findOne.mockResolvedValue({ id: 'p1' });
      await expect(controller.findOne('p1')).resolves.toEqual({ id: 'p1' });
      expect(propertiesService.findOne).toHaveBeenCalledWith('p1');
    });

    it('turns a missing property into a 404 instead of an empty 200', async () => {
      propertiesService.findOne.mockResolvedValue(null);
      await expect(controller.findOne('missing')).rejects.toThrow(NotFoundException);
    });
  });

  describe('generateReport', () => {
    const response = () => ({ set: jest.fn(), send: jest.fn() }) as unknown as Response;

    it('streams the PDF buffer with download headers', async () => {
      const pdf = Buffer.from('%PDF-1.4');
      reportService.generatePropertyReport.mockResolvedValue(pdf);
      const res = response();

      await controller.generateReport('p1', res);

      expect(reportService.generatePropertyReport).toHaveBeenCalledWith('p1');
      expect(res.set).toHaveBeenCalledWith({
        'Content-Type': 'application/pdf',
        'Content-Disposition': 'attachment; filename="property-report-p1.pdf"',
        'Content-Length': pdf.length,
      });
      expect(res.send).toHaveBeenCalledWith(pdf);
    });

    it('rethrows known Nest HTTP exceptions unchanged', async () => {
      const notFound = new NotFoundException('no such property');
      reportService.generatePropertyReport.mockRejectedValue(notFound);

      await expect(controller.generateReport('p1', response())).rejects.toBe(notFound);
    });

    it('maps a Prisma not-found error to a 404', async () => {
      reportService.generatePropertyReport.mockRejectedValue(
        Object.assign(new Error('Record not found'), { code: 'P2025' }),
      );

      await expect(controller.generateReport('p1', response())).rejects.toThrow(NotFoundException);
    });

    it('maps any other error to a generic 500 without leaking details', async () => {
      reportService.generatePropertyReport.mockRejectedValue(new Error('secret internals'));

      await expect(controller.generateReport('p1', response())).rejects.toThrow(
        InternalServerErrorException,
      );
    });
  });

  describe('route guards and roles', () => {
    const proto = PropertiesController.prototype as unknown as Record<string, object>;

    it('protects create with the JWT and rate-limit guards', () => {
      expect(Reflect.getMetadata(GUARDS_METADATA, proto.create)).toEqual(
        expect.arrayContaining([JwtAuthGuard, PropertiesRouteRateLimitGuard]),
      );
    });

    it('leaves the public listing endpoints unguarded', () => {
      expect(Reflect.getMetadata(GUARDS_METADATA, proto.findAll)).toBeUndefined();
      expect(Reflect.getMetadata(GUARDS_METADATA, proto.search)).toBeUndefined();
      expect(Reflect.getMetadata(ROLES_KEY, proto.findAll)).toBeUndefined();
    });

    it('requires AGENT or ADMIN for update and ADMIN for delete/restore', () => {
      expect(Reflect.getMetadata(GUARDS_METADATA, proto.update)).toEqual(
        expect.arrayContaining([JwtAuthGuard, RolesGuard]),
      );
      expect(Reflect.getMetadata(ROLES_KEY, proto.update)).toEqual([
        UserRole.AGENT,
        UserRole.ADMIN,
      ]);
      expect(Reflect.getMetadata(ROLES_KEY, proto.remove)).toEqual([UserRole.ADMIN]);
      expect(Reflect.getMetadata(ROLES_KEY, proto.restore)).toEqual([UserRole.ADMIN]);
    });

    it('keeps bulk admin-only and rate-limited', () => {
      expect(Reflect.getMetadata(ROLES_KEY, proto.bulkDeleteProperties)).toEqual([UserRole.ADMIN]);
      expect(Reflect.getMetadata(GUARDS_METADATA, proto.bulkExportProperties)).toEqual(
        expect.arrayContaining([JwtAuthGuard, RolesGuard, PropertiesRouteRateLimitGuard]),
      );
    });
  });

  describe('request DTO validation', () => {
    it('accepts a valid property search query', async () => {
      const dto = plainToInstance(SearchPropertiesDto, {
        minPrice: 100000,
        city: 'Austin',
        page: '2',
        limit: '10',
        sortBy: 'price',
        sortOrder: 'asc',
      });
      expect(await validate(dto)).toEqual([]);
    });

    it.each([
      [{ page: 0 }, 'page'],
      [{ limit: 101 }, 'limit'],
      [{ sortBy: 'unknownColumn' }, 'sortBy'],
      [{ minNeighborhoodTrustScore: 101 }, 'minNeighborhoodTrustScore'],
      [{ bedrooms: 1.5 }, 'bedrooms'],
    ])('rejects the invalid search field in %p', async (input, field) => {
      const errors = await validate(plainToInstance(SearchPropertiesDto, input));
      expect(errors.map((error) => error.property)).toContain(field);
    });

    it('coerces pagination query strings to numbers', async () => {
      const dto = plainToInstance(PropertiesPaginationQueryDto, { page: '1', limit: '25' });
      expect(await validate(dto)).toEqual([]);
      expect(dto.page).toBe(1);
      expect(dto.limit).toBe(25);
    });

    it('rejects an out-of-range page size', async () => {
      const errors = await validate(plainToInstance(PropertiesPaginationQueryDto, { limit: 101 }));
      expect(errors.map((error) => error.property)).toContain('limit');
    });

    it('validates bulk operation ids and status', async () => {
      const uuid = '123e4567-e89b-42d3-a456-426614174000';
      const valid = plainToInstance(BulkPropertyStatusUpdateDto, {
        propertyIds: [uuid],
        status: PropertyStatus.ACTIVE,
      });
      expect(await validate(valid)).toEqual([]);

      const invalidId = plainToInstance(BulkPropertyDeleteDto, { propertyIds: ['not-a-uuid'] });
      expect((await validate(invalidId)).map((error) => error.property)).toContain('propertyIds');

      const empty = plainToInstance(BulkPropertyDeleteDto, { propertyIds: [] });
      expect((await validate(empty)).map((error) => error.property)).toContain('propertyIds');

      const invalidStatus = plainToInstance(BulkPropertyStatusUpdateDto, {
        propertyIds: [uuid],
        status: 'BOGUS',
      });
      expect((await validate(invalidStatus)).map((error) => error.property)).toContain('status');

      const validExport = plainToInstance(BulkPropertyExportDto, {
        propertyIds: [uuid],
        filter: 'loft',
      });
      expect(await validate(validExport)).toEqual([]);
    });

    it('validates status transitions and agent/amenity bodies', async () => {
      const validStatus = plainToInstance(TransitionPropertyStatusDto, {
        status: PropertyStatus.PENDING,
      });
      expect(await validate(validStatus)).toEqual([]);

      const badStatus = plainToInstance(TransitionPropertyStatusDto, { status: 'BOGUS' });
      expect((await validate(badStatus)).map((error) => error.property)).toContain('status');

      const badCommission = plainToInstance(AssignAgentDto, {
        agentId: 'a1',
        commissionRate: 1.5,
        contactEmail: 'not-an-email',
      });
      expect((await validate(badCommission)).map((error) => error.property)).toEqual(
        expect.arrayContaining(['commissionRate', 'contactEmail']),
      );

      const badAmenity = plainToInstance(CreateAmenityDto, { amenityType: 'OUTDOOR' });
      expect((await validate(badAmenity)).map((error) => error.property)).toContain('name');
    });
  });
});
