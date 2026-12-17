# Search Module

Provides property search, autocomplete suggestions, saved filters, and search analytics.

**Base route:** `/api/search` (JWT protected)

## Endpoints

| Method | Path | Description |
| --- | --- | --- |
| `POST` | `/properties` | Search properties with text/filters/geo/sort/pagination |
| `GET` | `/suggestions?q=...` | Simple query suggestions |
| `GET` | `/autocomplete?q=...&limit=...` | Live autocomplete suggestions (limit 1-20) |
| `GET` | `/filters/saved` | Current user's saved filters |
| `POST` | `/filters/save` | Save a filter for current user |
| `GET` | `/analytics` | Search analytics for current user |
| `GET` | `/analytics/popular` | Popular searches (aggregated) |

All endpoints require `Authorization: Bearer <accessToken>` (`JwtAuthGuard`).

## Search request (`POST /properties`)

`SearchQuery` shape (see `src/search/search.service.ts`):

```json
{
  "query": "lagos duplex",
  "filters": {
    "propertyType": "HOUSE",
    "status": "ACTIVE",
    "minPrice": 100000,
    "maxPrice": 500000
  },
  "geographic": {
    "type": "radius",
    "coordinates": [[6.5244, 3.3792]],
    "radius": 10
  },
  "sort": { "field": "createdAt", "order": "desc" },
  "pagination": { "page": 1, "limit": 20, "cursor": "<base64>" }
}
```

### Supported behavior (current implementation)

- **Text search (`query`)**: case-insensitive `contains` match across `title`, `description`, `address`, `city`, `state`.
- **Filters (`filters`)**: passed to `SearchFiltersService.applyFilters()` to build Prisma `where` clauses (field support depends on filter service rules; unknown/unsupported filters should be validated/ignored by that layer).
- **Geographic (`geographic`)**: delegated to `SearchGeographicService.applyGeographicFilter()`; supports `radius` and `polygon` coordinate payloads.
- **Sorting**: `sort.field` + `sort.order` (`asc|desc`), default `createdAt desc`.
- **Pagination**: `page`/`limit` accepted; cursor pagination uses a base64-encoded `createdAt` cursor (`nextCursor` returned when a full page is returned).
- **Facets**: response includes facets built for `propertyType`, `status`, `city`, `state`, `bedrooms`, `bathrooms` (via `SearchFacetsService`).

## Response shape (high level)

`SearchResult` includes:
- `items` (results)
- `total`
- `facets`
- `suggestions`
- `nextCursor` / `previousCursor` (when available)
- `analytics` (`queryId`, `took` ms)

## Privacy constraints

- Search endpoints are authenticated; user identity comes from JWT (`req.user.id`).
- Search history is recorded per user (only when `query` text is present).
- Saved filters and per-user analytics are scoped to the authenticated user.
- Popular searches (`/analytics/popular`) are aggregated; avoid exposing raw PII in query analytics payloads.
- Do not log full request bodies for search/analytics in production if they may contain user-identifying or sensitive filter data.

## Concrete examples

```bash
# Search properties
curl -X POST http://localhost:3000/api/search/properties \
  -H "Authorization: Bearer <TOKEN>" \
  -H "Content-Type: application/json" \
  -d '{"query":"lagos","filters":{"status":"ACTIVE"},"pagination":{"limit":10}}'

# Autocomplete
curl -H "Authorization: Bearer <TOKEN>" \
  "http://localhost:3000/api/search/autocomplete?q=lag&limit=5"
```
