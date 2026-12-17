import { Test, TestingModule } from '@nestjs/testing';
import { SearchService } from './search.service';
import { PrismaService } from '../database/prisma.service';
import { SearchGeographicService } from './search-geographic.service';
import { SearchFiltersService } from './search-filters.service';
import { SearchAutocompleteService } from './search-autocomplete.service';
import { SearchAnalyticsService } from './search-analytics.service';
import { SearchHistoryService } from './search-history.service';
import { SearchFacetsService } from './search-facets.service';

describe('SearchService', () => {
  let service: SearchService;
  let prisma: { property: { findMany: jest.Mock } };
  let geographicService: jest.Mocked<Partial<SearchGeographicService>>;
  let filtersService: jest.Mocked<Partial<SearchFiltersService>>;
  let autocompleteService: jest.Mocked<Partial<SearchAutocompleteService>>;
  let analyticsService: jest.Mocked<Partial<SearchAnalyticsService>>;
  let historyService: jest.Mocked<Partial<SearchHistoryService>>;
  let facetsService: jest.Mocked<Partial<SearchFacetsService>>;

  beforeEach(async () => {
    prisma = { property: { findMany: jest.fn().mockResolvedValue([]) } };
    geographicService = {
      applyGeographicFilter: jest.fn().mockResolvedValue({}),
    };
    filtersService = {
      applyFilters: jest.fn().mockResolvedValue({}),
      getSavedFilters: jest.fn().mockResolvedValue([]),
      saveFilter: jest.fn().mockResolvedValue({ id: '1' }),
    };
    autocompleteService = {
      getSuggestions: jest.fn().mockResolvedValue(['suggestion1']),
    };
    analyticsService = {
      recordSearch: jest.fn().mockResolvedValue('query-id-1'),
      recordSearchError: jest.fn().mockResolvedValue(undefined),
      getAnalytics: jest.fn().mockResolvedValue({ totalSearches: 0 }),
      getPopularSearches: jest.fn().mockResolvedValue(['popular']),
    };
    historyService = {
      record: jest.fn().mockResolvedValue(undefined),
    };
    facetsService = {
      buildFacets: jest.fn().mockResolvedValue({}),
    };

    const module: TestingModule = await Test.createTestingModule({
      providers: [
        SearchService,
        { provide: PrismaService, useValue: prisma },
        { provide: SearchGeographicService, useValue: geographicService },
        { provide: SearchFiltersService, useValue: filtersService },
        { provide: SearchAutocompleteService, useValue: autocompleteService },
        { provide: SearchAnalyticsService, useValue: analyticsService },
        { provide: SearchHistoryService, useValue: historyService },
        { provide: SearchFacetsService, useValue: facetsService },
      ],
    }).compile();

    service = module.get<SearchService>(SearchService);
  });

  it('should be defined', () => {
    expect(service).toBeDefined();
  });

  describe('searchProperties', () => {
    it('should return search results with facets and suggestions', async () => {
      const result = await service.searchProperties('user-1', {
        query: 'test',
      });

      expect(result).toBeDefined();
      expect(result.items).toEqual([]);
      expect(result.total).toBe(0);
      expect(analyticsService.recordSearch).toHaveBeenCalledWith('user-1', { query: 'test' });
      expect(autocompleteService.getSuggestions).toHaveBeenCalledWith('test');
    });

    it('should apply geographic filters when provided', async () => {
      await service.searchProperties('user-1', {
        geographic: { type: 'radius', coordinates: [[0, 0]], radius: 5000 },
      });

      expect(geographicService.applyGeographicFilter).toHaveBeenCalled();
    });

    it('should apply advanced filters when provided', async () => {
      await service.searchProperties('user-1', {
        filters: { minPrice: 100000, maxPrice: 500000 },
      });

      expect(filtersService.applyFilters).toHaveBeenCalled();
    });

    it('should record search history for text queries', async () => {
      await service.searchProperties('user-1', { query: 'house' });

      expect(historyService.record).toHaveBeenCalledWith('user-1', 'house');
    });

    it('should not record search history for empty queries', async () => {
      await service.searchProperties('user-1', {});

      expect(historyService.record).not.toHaveBeenCalled();
    });

    it('should record analytics error on failure', async () => {
      jest
        .spyOn(analyticsService, 'recordSearch')
        .mockRejectedValueOnce(new Error('analytics fail'));

      await expect(service.searchProperties('user-1', { query: 'test' })).rejects.toThrow(
        'analytics fail',
      );
    });
  });

  describe('getSuggestions', () => {
    it('should delegate to autocomplete service', async () => {
      const result = await service.getSuggestions('test');
      expect(result).toEqual(['suggestion1']);
      expect(autocompleteService.getSuggestions).toHaveBeenCalledWith('test');
    });
  });

  describe('getSavedFilters', () => {
    it('should delegate to filters service', async () => {
      const result = await service.getSavedFilters('user-1');
      expect(result).toEqual([]);
      expect(filtersService.getSavedFilters).toHaveBeenCalledWith('user-1');
    });
  });

  describe('saveFilter', () => {
    it('should delegate to filters service', async () => {
      const result = await service.saveFilter('user-1', { name: 'My Filter' });
      expect(result).toEqual({ id: '1' });
      expect(filtersService.saveFilter).toHaveBeenCalledWith('user-1', { name: 'My Filter' });
    });
  });

  describe('getSearchAnalytics', () => {
    it('should delegate to analytics service', async () => {
      const result = await service.getSearchAnalytics('user-1');
      expect(result).toEqual({ totalSearches: 0 });
      expect(analyticsService.getAnalytics).toHaveBeenCalledWith('user-1');
    });
  });

  describe('getPopularSearches', () => {
    it('should delegate to analytics service', async () => {
      const result = await service.getPopularSearches();
      expect(result).toEqual(['popular']);
      expect(analyticsService.getPopularSearches).toHaveBeenCalled();
    });

    it('extracts query text from aggregated popular-search rows', async () => {
      jest.spyOn(analyticsService, 'getPopularSearches').mockResolvedValueOnce([
        { query: '3 bedroom house', count: 145, trend: 'up' },
        { query: 'condo for sale', count: 76, trend: 'down' },
      ]);

      const result = await service.getPopularSearches();

      expect(result).toEqual(['3 bedroom house', 'condo for sale']);
    });

    it('keeps plain string entries untouched', async () => {
      jest
        .spyOn(analyticsService, 'getPopularSearches')
        .mockResolvedValueOnce(['plain-query' as never]);

      expect(await service.getPopularSearches()).toEqual(['plain-query']);
    });
  });

  // ── Query construction, facets, autocomplete and analytics metadata ───────
  describe('searchProperties query construction', () => {
    it('builds an insensitive text-search OR clause before applying filters', async () => {
      jest
        .spyOn(filtersService, 'applyFilters')
        .mockImplementation(async (whereClause) => whereClause);

      await service.searchProperties('user-1', { query: 'loft', filters: { city: 'Austin' } });

      expect(filtersService.applyFilters).toHaveBeenCalledWith(
        expect.objectContaining({
          OR: [
            { title: { contains: 'loft', mode: 'insensitive' } },
            { description: { contains: 'loft', mode: 'insensitive' } },
            { address: { contains: 'loft', mode: 'insensitive' } },
            { city: { contains: 'loft', mode: 'insensitive' } },
            { state: { contains: 'loft', mode: 'insensitive' } },
          ],
        }),
        { city: 'Austin' },
      );
    });

    it('forwards the geographic criteria unchanged to the geographic service', async () => {
      const geographic = {
        type: 'radius' as const,
        coordinates: [
          [30.04, -97.12],
          [30.05, -97.11],
        ],
        radius: 5000,
      };

      await service.searchProperties('user-1', { geographic });

      expect(geographicService.applyGeographicFilter).toHaveBeenCalledWith({}, geographic);
    });

    it('passes the text-search clause into the geographic filter when both are present', async () => {
      jest
        .spyOn(geographicService, 'applyGeographicFilter')
        .mockImplementation(async (whereClause) => whereClause);

      await service.searchProperties('user-1', {
        query: 'townhouse',
        geographic: {
          type: 'polygon',
          coordinates: [
            [0, 0],
            [1, 0],
            [1, 1],
          ],
        },
      });

      const passedWhere = (geographicService.applyGeographicFilter as jest.Mock).mock.calls[0][0];
      expect(passedWhere.OR).toHaveLength(5);
      expect(passedWhere.OR[0]).toEqual({ title: { contains: 'townhouse', mode: 'insensitive' } });
    });

    it('does not apply geographic or advanced filters when they are absent', async () => {
      await service.searchProperties('user-1', { query: 'house' });

      expect(geographicService.applyGeographicFilter).not.toHaveBeenCalled();
      expect(filtersService.applyFilters).not.toHaveBeenCalled();
    });

    it('builds facets for the configured fields and returns them', async () => {
      const facets = { city: [{ value: 'Austin', count: 2 }] };
      jest.spyOn(facetsService, 'buildFacets').mockResolvedValueOnce(facets as never);

      const result = await service.searchProperties('user-1', {});

      expect(facetsService.buildFacets).toHaveBeenCalledWith(
        [],
        ['propertyType', 'status', 'city', 'state', 'bedrooms', 'bathrooms'],
      );
      expect(result.facets).toEqual(facets);
    });

    it('requests autocomplete suggestions with an empty string when no query is supplied', async () => {
      jest
        .spyOn(autocompleteService, 'getSuggestions')
        .mockResolvedValueOnce(['fallback-suggestion'] as never);

      const result = await service.searchProperties('user-1', {});

      expect(autocompleteService.getSuggestions).toHaveBeenCalledWith('');
      expect(result.suggestions).toEqual(['fallback-suggestion']);
    });

    it('returns cursor metadata but no next cursor for an empty result set', async () => {
      const cursor = Buffer.from('2024-01-01T00:00:00.000Z').toString('base64');

      const result = await service.searchProperties('user-1', {
        pagination: { cursor, limit: 5 },
        sort: { field: 'price', order: 'asc' },
      });

      expect(result.items).toEqual([]);
      expect(result.total).toBe(0);
      expect(result.previousCursor).toBe(cursor);
      expect(result.nextCursor).toBeNull();
    });

    it('leaves both cursors null when no cursor is supplied', async () => {
      const result = await service.searchProperties('user-1', {});

      expect(result.previousCursor).toBeNull();
      expect(result.nextCursor).toBeNull();
    });

    it('reports the recorded queryId and a non-negative elapsed time', async () => {
      const result = await service.searchProperties('user-1', { query: 'test' });

      expect(result.analytics?.queryId).toBe('query-id-1');
      expect(result.analytics?.took).toBeGreaterThanOrEqual(0);
    });

    it('records the analytics error and rethrows when a downstream service fails', async () => {
      const failure = new Error('facets service unavailable');
      jest.spyOn(facetsService, 'buildFacets').mockImplementationOnce(() => {
        throw failure;
      });

      await expect(service.searchProperties('user-1', { query: 'test' })).rejects.toThrow(
        'facets service unavailable',
      );
      expect(analyticsService.recordSearchError).toHaveBeenCalledWith('query-id-1', failure);
    });

    it('records an analytics error when autocomplete fails', async () => {
      const failure = new Error('autocomplete unavailable');
      jest.spyOn(autocompleteService, 'getSuggestions').mockRejectedValueOnce(failure);

      await expect(service.searchProperties('user-1', {})).rejects.toThrow(failure);
      expect(analyticsService.recordSearchError).toHaveBeenCalledWith('query-id-1', failure);
    });
  });

  describe('analytics delegation edge cases', () => {
    it('requests analytics without a userId when none is supplied', async () => {
      await service.getSearchAnalytics();

      expect(analyticsService.getAnalytics).toHaveBeenCalledWith(undefined);
    });

    it('passes an empty query straight through to autocomplete', async () => {
      await service.getSuggestions('');

      expect(autocompleteService.getSuggestions).toHaveBeenCalledWith('');
    });
  });
});
