/**
 * CacheStatsController tests (issue #1669)
 * Covers the admin cache endpoints' delegation to monitoring + cache service,
 * including the degraded health path.
 */

import { CacheStatsController } from './cache-stats.controller';
import { CacheMonitoringService } from './cache-monitoring.service';
import { CacheService } from './cache.service';
import { CacheOperationStatus } from './cache.types';

describe('CacheStatsController', () => {
  let controller: CacheStatsController;
  let monitoring: { getMetrics: jest.Mock; resetMetrics: jest.Mock };
  let cacheService: {
    isConnected: jest.Mock;
    getStats: jest.Mock;
    clear: jest.Mock;
  };

  beforeEach(() => {
    monitoring = {
      getMetrics: jest.fn().mockReturnValue({ hits: 5, misses: 2 }),
      resetMetrics: jest.fn(),
    };
    cacheService = {
      isConnected: jest.fn(),
      getStats: jest.fn().mockResolvedValue({ connected: true, redisInfo: {} }),
      clear: jest.fn().mockResolvedValue({ status: CacheOperationStatus.SUCCESS, success: true }),
    };
    controller = new CacheStatsController(
      monitoring as unknown as CacheMonitoringService,
      cacheService as unknown as CacheService,
    );
  });

  it('is defined', () => {
    expect(controller).toBeDefined();
  });

  it('GET /cache/stats returns the monitoring metrics payload', () => {
    expect(controller.getStats()).toEqual({ hits: 5, misses: 2 });
    expect(monitoring.getMetrics).toHaveBeenCalledTimes(1);
  });

  it('GET /cache/health reports ok with metrics and cache stats when connected', async () => {
    cacheService.isConnected.mockResolvedValue(true);
    const result = await controller.health();
    expect(result.status).toBe('ok');
    expect(result.connected).toBe(true);
    expect(result.metrics).toEqual({ hits: 5, misses: 2 });
    expect(result.cache).toEqual({ connected: true, redisInfo: {} });
  });

  it('GET /cache/health reports degraded when Redis is unreachable', async () => {
    cacheService.isConnected.mockResolvedValue(false);
    const result = await controller.health();
    expect(result.status).toBe('degraded');
    expect(result.connected).toBe(false);
  });

  it('DELETE /cache/clear clears the cache, resets metrics and confirms', async () => {
    const result = await controller.clearCache();
    expect(cacheService.clear).toHaveBeenCalledTimes(1);
    expect(monitoring.resetMetrics).toHaveBeenCalledTimes(1);
    expect(result).toEqual({ message: 'Cache cleared' });
  });
});
