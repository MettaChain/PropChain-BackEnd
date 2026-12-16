import { Test, TestingModule } from '@nestjs/testing';
import { Response } from 'express';
import { HealthController } from './health.controller';
import { PrismaService } from '../database/prisma.service';
import { CacheService } from '../cache/cache.service';
import { SignedUrlService } from '../documents/signed-url/signed-url.service';

describe('HealthController', () => {
  let controller: HealthController;

  const prisma = {
    $queryRaw: jest.fn().mockResolvedValue([{ '?column?': 1 }]),
  };
  const cacheService = {
    isConnected: jest.fn().mockResolvedValue(true),
    getHealthStatus: jest.fn().mockResolvedValue({ connected: true, latencyMs: 5 }),
  };
  const signedUrlService = {
    isConfigured: jest.fn().mockReturnValue(true),
    activeProviderName: jest.fn().mockReturnValue('s3'),
  };

  const mockResponse = {
    status: jest.fn().mockReturnThis(),
    json: jest.fn().mockReturnThis(),
    setHeader: jest.fn().mockReturnThis(),
  };

  const originalEnv = process.env;
  const originalFetch = global.fetch;

  beforeEach(async () => {
    process.env = { ...originalEnv };
    delete process.env.SIGNED_URL_PROVIDER;
    delete process.env.BLOCKCHAIN_RPC_URL;

    prisma.$queryRaw.mockReset().mockResolvedValue([{ '?column?': 1 }]);
    cacheService.getHealthStatus.mockReset().mockResolvedValue({ connected: true, latencyMs: 5 });
    cacheService.isConnected.mockReset().mockResolvedValue(true);
    signedUrlService.isConfigured.mockReset().mockReturnValue(true);
    signedUrlService.activeProviderName.mockReset().mockReturnValue('s3');
    global.fetch = originalFetch;

    const module: TestingModule = await Test.createTestingModule({
      controllers: [HealthController],
      providers: [
        { provide: PrismaService, useValue: prisma },
        { provide: CacheService, useValue: cacheService },
        { provide: SignedUrlService, useValue: signedUrlService },
      ],
    }).compile();

    controller = module.get<HealthController>(HealthController);
    jest.clearAllMocks();
  });

  afterEach(() => {
    process.env = originalEnv;
    global.fetch = originalFetch;
  });

  it('should be defined', () => {
    expect(controller).toBeDefined();
  });

  it('should report ok for healthz', () => {
    expect(controller.liveness().status).toBe('ok');
  });

  it('should include an ISO timestamp in the liveness response', () => {
    const result = controller.liveness();
    expect(new Date(result.timestamp).toISOString()).toBe(result.timestamp);
  });

  describe('readiness', () => {
    it('should return 200 when database and redis checks pass', async () => {
      await controller.readiness(mockResponse as unknown as Response);
      expect(mockResponse.status).toHaveBeenCalledWith(200);
      expect(mockResponse.setHeader).not.toHaveBeenCalledWith('Retry-After', '30');
      const jsonResponse = mockResponse.json.mock.calls[0][0];
      expect(jsonResponse.checks.database.status).toBe('ok');
      expect(jsonResponse.checks.redis.status).toBe('ok');
      expect(jsonResponse.status).toBe('ok');
    });

    it('should return 503 when database fails', async () => {
      prisma.$queryRaw.mockRejectedValueOnce(new Error('DB connection failed'));
      await controller.readiness(mockResponse as unknown as Response);
      expect(mockResponse.status).toHaveBeenCalledWith(503);
      expect(mockResponse.setHeader).toHaveBeenCalledWith('Retry-After', '30');
      const jsonResponse = mockResponse.json.mock.calls[0][0];
      expect(jsonResponse.checks.database.status).toBe('error');
      expect(jsonResponse.checks.database.error).toBe('db_unreachable');
      expect(jsonResponse.status).toBe('degraded');
    });

    it('should return 503 when redis fails', async () => {
      cacheService.getHealthStatus.mockResolvedValueOnce({ connected: false, latencyMs: 5 });
      await controller.readiness(mockResponse as unknown as Response);
      expect(mockResponse.status).toHaveBeenCalledWith(503);
      expect(mockResponse.setHeader).toHaveBeenCalledWith('Retry-After', '30');
      const jsonResponse = mockResponse.json.mock.calls[0][0];
      expect(jsonResponse.checks.redis.status).toBe('error');
      expect(jsonResponse.checks.redis.error).toBe('redis_unreachable');
      expect(jsonResponse.status).toBe('degraded');
    });

    it('should return 503 when storage is configured but not functional', async () => {
      process.env.SIGNED_URL_PROVIDER = 's3';
      signedUrlService.isConfigured.mockReturnValue(false);
      await controller.readiness(mockResponse as unknown as Response);
      expect(mockResponse.status).toHaveBeenCalledWith(503);
      expect(mockResponse.setHeader).toHaveBeenCalledWith('Retry-After', '30');
      const jsonResponse = mockResponse.json.mock.calls[0][0];
      expect(jsonResponse.checks.storage.status).toBe('error');
      expect(jsonResponse.status).toBe('degraded');
    });

    it('should return 200 when storage is configured and functional', async () => {
      process.env.SIGNED_URL_PROVIDER = 's3';
      signedUrlService.isConfigured.mockReturnValue(true);
      await controller.readiness(mockResponse as unknown as Response);
      expect(mockResponse.status).toHaveBeenCalledWith(200);
      const jsonResponse = mockResponse.json.mock.calls[0][0];
      expect(jsonResponse.checks.storage.status).toBe('ok');
      expect(jsonResponse.status).toBe('ok');
    });

    it('should omit storage from readiness when no provider is selected', async () => {
      delete process.env.SIGNED_URL_PROVIDER;
      await controller.readiness(mockResponse as unknown as Response);
      expect(mockResponse.status).toHaveBeenCalledWith(200);
      const jsonResponse = mockResponse.json.mock.calls[0][0];
      expect(jsonResponse.checks.storage).toBeUndefined();
      expect(jsonResponse.status).toBe('ok');
    });

    it('should redact raw database driver error and connection strings', async () => {
      prisma.$queryRaw.mockRejectedValueOnce(
        new Error(
          'connect ECONNREFUSED postgresql://propchain_admin:p@ssw0rd123@db.prod.internal:5432/propchain',
        ),
      );
      await controller.readiness(mockResponse as unknown as Response);
      expect(mockResponse.status).toHaveBeenCalledWith(503);
      const jsonResponse = mockResponse.json.mock.calls[0][0];
      expect(jsonResponse.checks.database.status).toBe('error');
      expect(jsonResponse.checks.database.error).toBe('db_unreachable');
      expect(JSON.stringify(jsonResponse)).not.toContain('p@ssw0rd123');
      expect(JSON.stringify(jsonResponse)).not.toContain('db.prod.internal');
      expect(JSON.stringify(jsonResponse)).not.toContain('ECONNREFUSED');
      expect(jsonResponse.status).toBe('degraded');
    });

    it('should redact raw redis connection error', async () => {
      cacheService.getHealthStatus.mockRejectedValueOnce(
        new Error('Redis connection to redis://:secretpass@redis.internal:6379 failed'),
      );
      await controller.readiness(mockResponse as unknown as Response);
      expect(mockResponse.status).toHaveBeenCalledWith(503);
      const jsonResponse = mockResponse.json.mock.calls[0][0];
      expect(jsonResponse.checks.redis.status).toBe('error');
      expect(jsonResponse.checks.redis.error).toBe('redis_unreachable');
      expect(JSON.stringify(jsonResponse)).not.toContain('secretpass');
      expect(JSON.stringify(jsonResponse)).not.toContain('redis.internal');
      expect(jsonResponse.status).toBe('degraded');
    });

    it('should return 200 when blockchain RPC fails (optional check)', async () => {
      process.env.BLOCKCHAIN_RPC_URL = 'http://invalid-rpc';
      global.fetch = jest.fn().mockRejectedValueOnce(new Error('RPC failed')) as any;
      await controller.readiness(mockResponse as unknown as Response);
      expect(mockResponse.status).toHaveBeenCalledWith(200);
      const jsonResponse = mockResponse.json.mock.calls[0][0];
      expect(jsonResponse.checks.blockchainRpc.status).toBe('degraded');
      expect(jsonResponse.status).toBe('ok');
    });

    it('should report both database and redis failures together', async () => {
      prisma.$queryRaw.mockRejectedValueOnce(new Error('db down'));
      cacheService.getHealthStatus.mockResolvedValueOnce({ connected: false, latencyMs: 42 });

      await controller.readiness(mockResponse as unknown as Response);

      expect(mockResponse.status).toHaveBeenCalledWith(503);
      expect(mockResponse.setHeader).toHaveBeenCalledWith('Retry-After', '30');
      const body = mockResponse.json.mock.calls[0][0];
      expect(body.checks.database).toEqual({ status: 'error', error: 'db_unreachable' });
      expect(body.checks.redis).toEqual({
        status: 'error',
        error: 'redis_unreachable',
        latencyMs: 42,
      });
      expect(body.status).toBe('degraded');
    });

    it('should include an ISO timestamp and latency for healthy checks', async () => {
      await controller.readiness(mockResponse as unknown as Response);

      const body = mockResponse.json.mock.calls[0][0];
      expect(new Date(body.timestamp).toISOString()).toBe(body.timestamp);
      expect(body.checks.database.status).toBe('ok');
      expect(typeof body.checks.database.latencyMs).toBe('number');
      expect(body.checks.redis).toEqual({ status: 'ok', latencyMs: 5 });
      expect(mockResponse.setHeader).not.toHaveBeenCalled();
    });

    it('should return 503 with a redacted storage error when isConfigured throws', async () => {
      process.env.SIGNED_URL_PROVIDER = 's3';
      signedUrlService.isConfigured.mockImplementationOnce(() => {
        throw new Error('s3://key:secret@bucket credential failure');
      });

      await controller.readiness(mockResponse as unknown as Response);

      expect(mockResponse.status).toHaveBeenCalledWith(503);
      const body = mockResponse.json.mock.calls[0][0];
      expect(body.checks.storage).toEqual({ status: 'error', error: 'storage_unreachable' });
      expect(JSON.stringify(body)).not.toContain('secret');
      expect(JSON.stringify(body)).not.toContain('credential failure');
    });

    it('should mark the RPC check ok when the probe responds successfully', async () => {
      process.env.BLOCKCHAIN_RPC_URL = 'http://rpc.local';
      global.fetch = jest.fn().mockResolvedValue({ ok: true, status: 200 }) as any;

      await controller.readiness(mockResponse as unknown as Response);

      expect(mockResponse.status).toHaveBeenCalledWith(200);
      const body = mockResponse.json.mock.calls[0][0];
      expect(body.checks.blockchainRpc.status).toBe('ok');
      expect(typeof body.checks.blockchainRpc.latencyMs).toBe('number');
      const [url, init] = (global.fetch as jest.Mock).mock.calls[0];
      expect(url).toBe('http://rpc.local');
      expect(init.method).toBe('POST');
      expect(JSON.parse(init.body)).toEqual({
        jsonrpc: '2.0',
        method: 'eth_blockNumber',
        params: [],
        id: 1,
      });
    });

    it('should degrade but not fail readiness when the RPC returns a non-ok status', async () => {
      process.env.BLOCKCHAIN_RPC_URL = 'http://rpc.local';
      global.fetch = jest.fn().mockResolvedValue({ ok: false, status: 503 }) as any;

      await controller.readiness(mockResponse as unknown as Response);

      expect(mockResponse.status).toHaveBeenCalledWith(200);
      expect(mockResponse.setHeader).not.toHaveBeenCalled();
      const body = mockResponse.json.mock.calls[0][0];
      expect(body.checks.blockchainRpc).toEqual({ status: 'degraded', error: 'rpc_degraded' });
      expect(body.status).toBe('ok');
    });
  });

  describe('startupz', () => {
    const ALL_REQUIRED_TABLES = [
      'users',
      'properties',
      'transactions',
      'documents',
      'sessions',
      'api_keys',
      'export_jobs',
    ].map((table_name) => ({ table_name }));

    it('should report ok and schemaReady true when all required tables exist', async () => {
      prisma.$queryRaw
        .mockResolvedValueOnce([{ '?column?': 1 }]) // SELECT 1
        .mockResolvedValueOnce(ALL_REQUIRED_TABLES); // information_schema.tables

      const result = await controller.startup();
      expect(result.status).toBe('ok');
      expect(result.schemaReady).toBe(true);
      expect(result.migrationsApplied).toBe(true);
      expect(result.error).toBeUndefined();
    });

    it('should return schema_unready error when required tables are missing', async () => {
      prisma.$queryRaw
        .mockResolvedValueOnce([{ '?column?': 1 }]) // SELECT 1
        .mockResolvedValueOnce([
          { table_name: 'users' },
          { table_name: 'properties' },
          // missing transactions, documents, sessions, api_keys, export_jobs
        ]);

      const result = await controller.startup();
      expect(result.status).toBe('error');
      expect(result.schemaReady).toBe(false);
      expect(result.migrationsApplied).toBe(false);
      expect(result.error).toBe('schema_unready');
    });

    it('should return db_unreachable and redact database driver internals on connection failure', async () => {
      prisma.$queryRaw.mockRejectedValueOnce(
        new Error(
          'FATAL: password authentication failed for user "postgres" at postgresql://postgres:secret@db:5432',
        ),
      );

      const result = await controller.startup();
      expect(result.status).toBe('error');
      expect(result.schemaReady).toBe(false);
      expect(result.migrationsApplied).toBe(false);
      expect(result.error).toBe('db_unreachable');
      expect(JSON.stringify(result)).not.toContain('secret');
      expect(JSON.stringify(result)).not.toContain('FATAL');
    });

    it('should report ok when information_schema returns no rows', async () => {
      prisma.$queryRaw
        .mockResolvedValueOnce([{ '?column?': 1 }])
        .mockResolvedValueOnce([]);

      const result = await controller.startup();

      expect(result.status).toBe('ok');
      expect(result.schemaReady).toBe(true);
      expect(result.migrationsApplied).toBe(true);
      expect(result.error).toBeUndefined();
      expect(new Date(result.timestamp).toISOString()).toBe(result.timestamp);
    });

    it('should normalize table names and ignore null or unnamed schema rows', async () => {
      const upperCased = ALL_REQUIRED_TABLES.map((r) => ({ table_name: r.table_name.toUpperCase() }));
      prisma.$queryRaw
        .mockResolvedValueOnce([{ '?column?': 1 }])
        .mockResolvedValueOnce([...upperCased, { table_name: null }, {}, { table_name: 'other' }]);

      const result = await controller.startup();

      expect(result.status).toBe('ok');
      expect(result.schemaReady).toBe(true);
      expect(result.error).toBeUndefined();
    });

    it('should return schema_unready when exactly one required table is missing', async () => {
      prisma.$queryRaw
        .mockResolvedValueOnce([{ '?column?': 1 }])
        .mockResolvedValueOnce(
          ALL_REQUIRED_TABLES.filter((r) => r.table_name !== 'export_jobs'),
        );

      const result = await controller.startup();

      expect(result.status).toBe('error');
      expect(result.schemaReady).toBe(false);
      expect(result.migrationsApplied).toBe(false);
      expect(result.error).toBe('schema_unready');
    });

    it('should return db_unreachable when the schema query fails after connectivity succeeds', async () => {
      prisma.$queryRaw
        .mockResolvedValueOnce([{ '?column?': 1 }])
        .mockRejectedValueOnce(
          new Error('permission denied for information_schema at postgres://u:p@db.internal'),
        );

      const result = await controller.startup();

      expect(result.status).toBe('error');
      expect(result.schemaReady).toBe(false);
      expect(result.error).toBe('db_unreachable');
      expect(JSON.stringify(result)).not.toContain('db.internal');
      expect(JSON.stringify(result)).not.toContain('permission denied');
    });
  });
});
