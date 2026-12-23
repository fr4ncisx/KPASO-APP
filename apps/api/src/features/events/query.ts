import { severityLevels, severitySchema, severitySourceSchema, type Severity, type SeveritySource } from './severity.ts';
import type { FastifyError, FastifyPluginAsync, FastifyReply, FastifyRequest } from 'fastify';
import type { Pool, PoolClient } from 'pg';
import type { createParticipationProtection } from '../participation/protection.ts';
import { eventCategories, impactScopes } from './publish.ts';
import { createQueryCache, getQueryCacheTtl } from './query-cache.ts';
import { parseZone, heatmapResolution } from './heatmap-zone.ts';
import { localityViews } from './locality-views.ts';

type QueryOptions = {
  pool: Pool;
  protection: ReturnType<typeof createParticipationProtection>;
};

type EventQuery = {
  category?: typeof eventCategories[number];
  localityId?: string;
  hours?: string;
  bbox?: string;
  limit?: string;
  cursor?: string;
  zone?: string;
};
type HeatmapQuery = Pick<EventQuery, 'category' | 'localityId' | 'hours' | 'bbox'> & { zoom?: string };

type QueryContext = { browserToken: string };
type Bounds = { west: number; south: number; east: number; north: number };
type Cursor = { createdAt: string; id: string };
type EventRow = {
  id: string;
  title: string;
  description: string | null;
  category: string;
  impact_scope: string;
  severity: Severity;
  severity_source: SeveritySource;
  created_at: Date;
  cursor_created_at: string;
  expires_at: Date;
  locality_id: string;
  locality_name: string;
  neighborhood_name: string | null;
  cell: { type: 'Polygon'; coordinates: number[][][] };
  up: string;
  down: string;
  my_vote: 'up' | 'down' | null;
  cache_reference_time: Date;
  cache_min_created_at: Date;
};
type HeatmapRow = {
  severity: Severity;
  severity_counts: Record<Severity, number>;
  zone: string;
  categories: Record<string, number>;
  cell: { type: 'Polygon'; coordinates: number[][][] };
  count: string;
  cache_reference_time: Date;
  cache_min_created_at: Date;
};
type LocalityRow = { id: string; name: string; source_code: string; bounds: [number, number, number, number]; is_enabled: boolean; catalog_count: number };

const uuidPattern = '^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$';
const localitySchema = {
  querystring: { type: 'object', additionalProperties: false },
  response: {
    200: {
      type: 'object',
      additionalProperties: false,
      required: ['items'],
      properties: {
        items: {
          type: 'array',
          items: {
            type: 'object',
            additionalProperties: false,
            required: ['id', 'name', 'bounds', 'viewBounds'],
            properties: {
              id: { type: 'string', format: 'uuid' },
              name: { type: 'string' },
              bounds: { type: 'array', minItems: 4, maxItems: 4, items: { type: 'number' } },
              viewBounds: { type: 'array', minItems: 4, maxItems: 4, items: { type: 'number' } },
            },
          },
        },
      },
    },
  },
} as const;
const cellSchema = {
  type: 'object',
  additionalProperties: false,
  required: ['type', 'coordinates'],
  properties: {
    type: { type: 'string', const: 'Polygon' },
    coordinates: {
      type: 'array',
      minItems: 1,
      maxItems: 1,
      items: {
        type: 'array',
        minItems: 5,
        items: {
          type: 'array',
          minItems: 2,
          maxItems: 2,
          items: { type: 'number' },
        },
      },
    },
  },
} as const;
const querySchema = {
  querystring: {
    type: 'object',
    additionalProperties: false,
    properties: {
      category: { type: 'string', enum: eventCategories },
      localityId: { type: 'string', format: 'uuid' },
      hours: { type: 'string', pattern: '^[1-9][0-9]{0,2}$' },
      bbox: { type: 'string', maxLength: 128 },
      limit: { type: 'string', pattern: '^[1-9][0-9]{0,2}$' },
      cursor: { type: 'string', minLength: 1, maxLength: 256 },
      zone: { type: 'string', maxLength: 64 },
    },
  },
  response: {
    200: {
      type: 'object',
      additionalProperties: false,
      required: ['items', 'nextCursor'],
      properties: {
        items: {
          type: 'array',
          items: {
            type: 'object',
            additionalProperties: false,
            required: [
              'id', 'title', 'description', 'category', 'impactScope', 'severity', 'severitySource', 'createdAt', 'expiresAt',
              'locality', 'neighborhood', 'cell', 'voteSummary', 'myVote',
            ],
            properties: {
              id: { type: 'string', format: 'uuid' },
              title: { type: 'string' },
              description: { type: 'string' },
              category: { type: 'string', enum: eventCategories },
              impactScope: { type: 'string', enum: impactScopes },
              severity: severitySchema,
              severitySource: severitySourceSchema,
              createdAt: { type: 'string', format: 'date-time' },
              expiresAt: { type: 'string', format: 'date-time' },
              locality: {
                type: 'object',
                additionalProperties: false,
                required: ['id', 'name', 'accuracy'],
                properties: {
                  id: { type: 'string', format: 'uuid' },
                  name: { type: 'string' },
                  accuracy: { type: 'string', const: 'approximate' },
                },
              },
              neighborhood: {
                anyOf: [
                  { type: 'object', additionalProperties: false, required: ['name'], properties: { name: { type: 'string' } } },
                  { type: 'null' },
                ],
              },
              cell: cellSchema,
              voteSummary: {
                type: 'object',
                additionalProperties: false,
                required: ['up', 'down'],
                properties: {
                  up: { type: 'integer', minimum: 0 },
                  down: { type: 'integer', minimum: 0 },
                },
              },
              myVote: { anyOf: [{ type: 'string', enum: ['up', 'down'] }, { type: 'null' }] },
            },
          },
        },
        nextCursor: { anyOf: [{ type: 'string' }, { type: 'null' }] },
      },
    },
  },
} as const;
const heatmapSchema = {
  querystring: {
    type: 'object', additionalProperties: false, required: ['bbox'],
    properties: {
      category: { type: 'string', enum: eventCategories },
      localityId: { type: 'string', format: 'uuid' },
      hours: { type: 'string', pattern: '^[1-9][0-9]{0,2}$' },
      bbox: { type: 'string', maxLength: 128 },
      zoom: { type: 'string', pattern: '^(?:[0-9]|1[0-9]|2[0-2])(?:[.][0-9]{1,8})?$' },
    },
  },
  response: {
    200: {
      type: 'object', additionalProperties: false, required: ['cells', 'resolutionMeters'],
      properties: {
        resolutionMeters: { type: 'integer', minimum: 250, maximum: 1024000 },
        cells: {
          type: 'array', maxItems: 5000,
          items: {
            type: 'object', additionalProperties: false, required: ['cell', 'count', 'zone', 'categories', 'severity', 'severityCounts'],
            properties: {
              cell: cellSchema,
              zone: { type: 'string' },
              severity: severitySchema,
              severityCounts: { type: 'object', additionalProperties: false, required: severityLevels, properties: Object.fromEntries(severityLevels.map((level) => [level, { type: 'integer', minimum: 0 }])) },
              count: { type: 'integer', minimum: 1 },
              categories: { type: 'object', additionalProperties: false, properties: Object.fromEntries(eventCategories.map((category) => [category, { type: 'integer', minimum: 0 }])) },
            },
          },
        },
      },
    },
  },
} as const;

function sendError(reply: FastifyReply, statusCode: number, code: string) {
  const messages: Record<string, string> = {
    VALIDATION_ERROR: 'The query is invalid.',
    INVALID_LOCALITY: 'The requested locality is not available.',
    VIEWPORT_TOO_LARGE: 'The requested area is too large.',
    RATE_LIMITED: 'Too many requests. Try again later.',
    TEMPORARILY_UNAVAILABLE: 'The event list is temporarily unavailable. Try again later.',
  };
  return reply.code(statusCode).send({ error: { code, message: messages[code] ?? 'The request could not be completed.' } });
}

function setRetryAfter(reply: FastifyReply, seconds: number) {
  return reply.header('retry-after', String(Math.max(1, Math.ceil(seconds))));
}

function sendRateLimit(reply: FastifyReply, retryAfter: number) {
  return sendError(setRetryAfter(reply, retryAfter), 429, 'RATE_LIMITED');
}

function parseBounds(value: string | undefined, maximumSpan = 180): Bounds | null | false {
  if (value === undefined) return null;
  const parts = value.split(',');
  if (parts.length !== 4 || parts.some((part) => !/^-?(?:\d+(?:\.\d*)?|\.\d+)(?:e[+-]?\d+)?$/i.test(part))) {
    return false;
  }

  const [west, south, east, north] = parts.map(Number);
  if ([west, south, east, north].some((part) => !Number.isFinite(part))
    || west! < -180 || east! > 180 || south! < -90 || north! > 90
    || west! >= east! || south! >= north! || east! - west! > maximumSpan) {
    return false;
  }
  return { west: west!, south: south!, east: east!, north: north! };
}

function parseCursor(value: string | undefined): Cursor | null | false {
  if (value === undefined) return null;
  if (!/^[A-Za-z0-9_-]+$/.test(value)) return false;

  try {
    const decoded = Buffer.from(value, 'base64url');
    if (decoded.toString('base64url') !== value) return false;
    const parsed: unknown = JSON.parse(decoded.toString('utf8'));
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return false;
    const cursor = parsed as Record<string, unknown>;
    if (Object.keys(cursor).sort().join(',') !== 'createdAt,id'
      || typeof cursor.createdAt !== 'string' || typeof cursor.id !== 'string'
      || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{6}Z$/.test(cursor.createdAt)
      || !new RegExp(uuidPattern, 'i').test(cursor.id)
      || cursor.id !== cursor.id.toLowerCase()) return false;
    const timestamp = cursor.createdAt.slice(0, 19);
    if (new Date(`${timestamp}.000Z`).toISOString().slice(0, 19) !== timestamp) return false;
    return { createdAt: cursor.createdAt, id: cursor.id };
  } catch {
    return false;
  }
}

function encodeCursor(row: EventRow) {
  return Buffer.from(JSON.stringify({ createdAt: row.cursor_created_at, id: row.id })).toString('base64url');
}

async function validViewport(client: PoolClient, bounds: Bounds) {
  const result = await client.query<{ width_valid: boolean; height_valid: boolean }>(`
    SELECT
      ST_Distance(
        ST_SetSRID(ST_MakePoint($1::float8, ($2::float8 + $4::float8) / 2), 4326)::geography,
        ST_SetSRID(ST_MakePoint($3::float8, ($2::float8 + $4::float8) / 2), 4326)::geography
      ) <= 100000 AS width_valid,
      ST_Distance(
        ST_SetSRID(ST_MakePoint(($1::float8 + $3::float8) / 2, $2::float8), 4326)::geography,
        ST_SetSRID(ST_MakePoint(($1::float8 + $3::float8) / 2, $4::float8), 4326)::geography
      ) <= 100000 AS height_valid
  `, [bounds.west, bounds.south, bounds.east, bounds.north]);
  return result.rows[0]?.width_valid === true && result.rows[0]?.height_valid === true;
}

async function localityCatalogKey(client: PoolClient) {
  const result = await client.query<{ count: number; cache_key: string }>(`
    SELECT count(*)::integer AS count,
      string_agg(id::text || ':' || is_enabled::text, ',' ORDER BY id) AS cache_key
    FROM localities
    WHERE source_dataset_id = 'ign-municipio' AND source_version = DATE '2026-10-19'
  `);
  return result.rows[0]?.count === 9 ? result.rows[0].cache_key : null;
}

export const eventQueryRoutes: FastifyPluginAsync<QueryOptions> = async (server, options) => {
  const contexts = new WeakMap<FastifyRequest, QueryContext>();
  const queryCache = createQueryCache();
  const invalidateEvents = () => queryCache.invalidate('events');
  const invalidatePublicQueries = () => {
    queryCache.invalidate('events');
    queryCache.invalidate('heatmap');
  };
  server.eventBus.on('event.created', invalidatePublicQueries);
  server.eventBus.on('event.vote_summary_changed', invalidateEvents);
  server.eventBus.on('event.moderation_changed', invalidatePublicQueries);
  server.addHook('onClose', async () => {
    server.eventBus.removeListener('event.created', invalidatePublicQueries);
    server.eventBus.removeListener('event.vote_summary_changed', invalidateEvents);
    server.eventBus.removeListener('event.moderation_changed', invalidatePublicQueries);
  });

  server.setErrorHandler((error: FastifyError, _request, reply) => {
    reply.header('cache-control', 'private, no-store').header('vary', 'Cookie');
    if (error.validation) return sendError(reply, 400, 'VALIDATION_ERROR');
    return sendError(setRetryAfter(reply, 30), 503, 'TEMPORARILY_UNAVAILABLE');
  });

  const prepareQuery = async (request: FastifyRequest, reply: FastifyReply) => {
    reply.header('cache-control', 'private, no-store').header('vary', 'Cookie');
    let browserToken = request.cookies[options.protection.cookieName];
    if (!options.protection.isBrowserToken(browserToken)) {
      browserToken = options.protection.createBrowserToken();
      reply.setCookie(options.protection.cookieName, browserToken, {
        path: '/api/v1',
        httpOnly: true,
        secure: options.protection.secureCookies,
        sameSite: 'lax',
        maxAge: 14 * 24 * 60 * 60,
      });
    }

    const ipAddress = request.ip;
    if (!ipAddress) return sendError(setRetryAfter(reply, 30), 503, 'TEMPORARILY_UNAVAILABLE');

    const attempt = options.protection.recordQueryAttempt({ browserToken, ipAddress });
    if (attempt.status === 'unavailable') {
      server.operationalMetrics.rateLimitCapacityRejected();
      return sendError(setRetryAfter(reply, 30), 503, 'TEMPORARILY_UNAVAILABLE');
    }
    if (attempt.status === 'limited') return sendRateLimit(reply, attempt.retryAfter);
    contexts.set(request, { browserToken });
  };

  server.get('/api/v1/localities', { schema: localitySchema, onRequest: prepareQuery }, async (_request, reply) => {
    let client: PoolClient | undefined;
    let transactionOpen = false;
    try {
      client = await options.pool.connect();
      await client.query('BEGIN READ ONLY');
      transactionOpen = true;
      await client.query("SET LOCAL statement_timeout = '2000ms'");
      const result = await client.query<LocalityRow>(`
        SELECT locality.id, locality.name, locality.source_code, locality.is_enabled, count(*) OVER ()::integer AS catalog_count,
          ARRAY[ST_XMin(coverage.geom),ST_YMin(coverage.geom),ST_XMax(coverage.geom),ST_YMax(coverage.geom)] AS bounds
        FROM localities locality
        JOIN coverage_candidates coverage ON coverage.source_code=locality.source_code
          AND coverage.dataset_id=locality.source_dataset_id AND coverage.version=locality.source_version
        WHERE locality.source_dataset_id = 'ign-municipio' AND locality.source_version = DATE '2026-10-19'
        ORDER BY locality.name, locality.id
      `);
      if (result.rows.length !== 9 || result.rows[0]?.catalog_count !== 9) {
        await client.query('ROLLBACK');
        transactionOpen = false;
        return sendError(setRetryAfter(reply, 30), 503, 'TEMPORARILY_UNAVAILABLE');
      }

      await client.query('COMMIT');
      transactionOpen = false;
      return reply.code(200).send({
        items: result.rows.filter((locality) => locality.is_enabled).map(({ id, name, source_code, bounds }) => ({
          id, name, bounds, viewBounds: localityViews[source_code] ?? bounds,
        })),
      });
    } catch (error) {
      server.operationalMetrics.databaseFailure();
      if (client && transactionOpen) {
        try {
          await client.query('ROLLBACK');
        } catch {
          server.log.error('Locality query rollback failed');
        }
      }
      server.log.error({ errorType: error instanceof Error ? error.name : typeof error }, 'Locality query failed');
      return sendError(setRetryAfter(reply, 30), 503, 'TEMPORARILY_UNAVAILABLE');
    } finally {
      client?.release();
    }
  });

  server.get<{ Querystring: EventQuery }>('/api/v1/events', {
    schema: querySchema,
    onRequest: prepareQuery,
  }, async (request, reply) => {
    const hours = request.query.hours === undefined ? 144 : Number(request.query.hours);
    const limit = request.query.limit === undefined ? 20 : Number(request.query.limit);
    const bounds = parseBounds(request.query.bbox);
    const cursor = parseCursor(request.query.cursor);
    const zone = request.query.zone === undefined ? null : parseZone(request.query.zone);
    if (hours < 1 || hours > 144 || limit < 1 || limit > 50 || bounds === false || cursor === false || (request.query.zone !== undefined && zone === null)) {
      return sendError(reply, 400, 'VALIDATION_ERROR');
    }

    let client: PoolClient | undefined;
    let transactionOpen = false;
    try {
      client = await options.pool.connect();
      await client.query('BEGIN READ ONLY');
      transactionOpen = true;
      await client.query("SET LOCAL statement_timeout = '2000ms'");

      const localityKey = await localityCatalogKey(client);
      if (!localityKey) {
        await client.query('ROLLBACK');
        transactionOpen = false;
        return sendError(setRetryAfter(reply, 30), 503, 'TEMPORARILY_UNAVAILABLE');
      }

      if (request.query.localityId) {
        const locality = await client.query(
          'SELECT id FROM localities WHERE id = $1 AND is_enabled = true',
          [request.query.localityId],
        );
        if (!locality.rowCount) {
          await client.query('ROLLBACK');
          transactionOpen = false;
          return sendError(reply, 422, 'INVALID_LOCALITY');
        }
      }

      if (bounds && !(await validViewport(client, bounds))) {
        await client.query('ROLLBACK');
        transactionOpen = false;
        return sendError(reply, 422, 'VIEWPORT_TOO_LARGE');
      }

      const context = contexts.get(request);
      if (!context) throw new Error('Query identity is unavailable');
      const browserHash = options.protection.hashBrowserToken(context.browserToken);
      const cacheKey = JSON.stringify({
        hours,
        category: request.query.category ?? null,
        localityId: request.query.localityId ?? null,
        bounds,
        cursor,
        limit,
        localityKey,
        browser: browserHash.toString('base64url'),
        zone,
      });
      const generation = queryCache.generation('events');
      const cached = queryCache.get<unknown>('events', cacheKey);
      if (cached !== undefined) {
        await client.query('COMMIT');
        transactionOpen = false;
        return reply.code(200).send(cached);
      }
      const queryStartedAt = performance.now();
      const result = await client.query<EventRow>(`
        WITH zone_coverage AS MATERIALIZED (
          SELECT COALESCE(array_agg(coverage.source_code) FILTER (WHERE ST_Covers(ST_MakeEnvelope(
            $13::float8 * $12::integer, $14::float8 * $12::integer,
            ($13::float8 + 1) * $12::integer, ($14::float8 + 1) * $12::integer,32720),
            ST_Expand(ST_Envelope(ST_Transform(coverage.geom,32720)),250))),ARRAY[]::text[]) AS full_localities,
            ST_Envelope(ST_Collect(ST_Transform(ST_Expand(ST_Envelope(ST_Intersection(
            ST_Transform(coverage.geom,32720), ST_MakeEnvelope(
              $13::float8 * $12::integer, $14::float8 * $12::integer,
              ($13::float8 + 1) * $12::integer, ($14::float8 + 1) * $12::integer,32720)
          )),250),4326))) AS geometry
          FROM coverage_candidates coverage
          WHERE $12::integer IS NOT NULL AND coverage.dataset_id = 'ign-municipio'
            AND coverage.version = DATE '2026-10-19'
            AND EXISTS (SELECT 1 FROM localities locality WHERE locality.source_code = coverage.source_code
              AND locality.source_dataset_id = coverage.dataset_id AND locality.source_version = coverage.version AND locality.is_enabled = true)
        ), page_events AS MATERIALIZED (
          SELECT event.id, event.title, event.description, event.category, event.impact_scope, event.severity, event.severity_source, event.created_at,
            locality.id AS locality_id, locality.name AS locality_name,
            event.neighborhood_id, event.location AS private_location
          FROM events AS event
          JOIN localities AS locality
            ON locality.source_code = event.locality_source_code
            AND locality.source_dataset_id = 'ign-municipio'
            AND locality.source_version = DATE '2026-10-19'
            AND locality.is_enabled = true
          CROSS JOIN LATERAL (
            SELECT ST_Transform(ST_MakeEnvelope(
              floor(ST_X(ST_Transform(event.location, 32720)) / 250) * 250,
              floor(ST_Y(ST_Transform(event.location, 32720)) / 250) * 250,
              (floor(ST_X(ST_Transform(event.location, 32720)) / 250) + 1) * 250,
              (floor(ST_Y(ST_Transform(event.location, 32720)) / 250) + 1) * 250,
              32720
            ), 4326) AS geometry
          ) AS cell
          WHERE event.is_hidden = false
            AND event.created_at <= statement_timestamp()
            AND event.created_at >= statement_timestamp() - interval '144 hours'
            AND event.created_at >= statement_timestamp() - ($1::integer * interval '1 hour')
            AND ($2::text IS NULL OR event.category = $2)
            AND ($3::uuid IS NULL OR locality.id = $3::uuid)
            AND ($4::float8 IS NULL OR ST_Intersects(cell.geometry, ST_MakeEnvelope($4::float8, $5::float8, $6::float8, $7::float8, 4326)))
            AND ($12::integer IS NULL OR COALESCE(NOT ST_IsEmpty((SELECT geometry FROM zone_coverage)),false))
            AND ($12::integer IS NULL OR event.locality_source_code = ANY((SELECT full_localities FROM zone_coverage)::text[]) OR (
              event.location && (SELECT geometry FROM zone_coverage)
              AND floor(ST_X(ST_Transform(event.location, 32720)) / $12::integer) = $13::integer
              AND floor(ST_Y(ST_Transform(event.location, 32720)) / $12::integer) = $14::integer
            ))
            AND ($8::timestamptz IS NULL OR (event.created_at, event.id) < ($8::timestamptz, $9::uuid))
          ORDER BY event.created_at DESC, event.id DESC LIMIT $11::integer
        ), visible_events AS (
          SELECT page.*, min(page.created_at) OVER () AS cache_min_created_at,
            statement_timestamp() AS cache_reference_time FROM page_events page
        )
        SELECT visible.id, visible.title, visible.description, visible.category, visible.impact_scope, visible.severity, visible.severity_source,
          visible.created_at,
          visible.cache_reference_time, visible.cache_min_created_at,
          to_char(visible.created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS cursor_created_at,
          visible.created_at + interval '144 hours' AS expires_at,
          visible.locality_id, visible.locality_name, neighborhood.name AS neighborhood_name,
          ST_AsGeoJSON(public_cell.geometry)::jsonb AS cell,
          vote_summary.up, vote_summary.down, own_vote.value AS my_vote
        FROM visible_events AS visible
        CROSS JOIN LATERAL (SELECT ST_Transform(ST_MakeEnvelope(
          floor(ST_X(ST_Transform(visible.private_location,32720))/250)*250,
          floor(ST_Y(ST_Transform(visible.private_location,32720))/250)*250,
          (floor(ST_X(ST_Transform(visible.private_location,32720))/250)+1)*250,
          (floor(ST_Y(ST_Transform(visible.private_location,32720))/250)+1)*250,32720),4326) AS geometry) public_cell
        LEFT JOIN neighborhood_candidates AS neighborhood
          ON neighborhood.id = visible.neighborhood_id
          AND EXISTS (
            SELECT 1 FROM neighborhood_datasets AS dataset
            WHERE dataset.dataset_id = neighborhood.dataset_id AND dataset.version = neighborhood.version
              AND dataset.expected_feature_count = (
                SELECT count(*) FROM neighborhood_candidates AS source_feature
                WHERE source_feature.dataset_id = dataset.dataset_id AND source_feature.version = dataset.version
              )
          )
        LEFT JOIN LATERAL (
          SELECT count(*) FILTER (WHERE vote.value = 'up')::text AS up,
            count(*) FILTER (WHERE vote.value = 'down')::text AS down
          FROM event_votes AS vote WHERE vote.event_id = visible.id
        ) AS vote_summary ON true
        LEFT JOIN event_votes AS own_vote
          ON own_vote.event_id = visible.id AND own_vote.browser_hash = $10
        ORDER BY visible.created_at DESC, visible.id DESC
      `, [
        hours,
        request.query.category ?? null,
        request.query.localityId ?? null,
        bounds?.west ?? null,
        bounds?.south ?? null,
        bounds?.east ?? null,
        bounds?.north ?? null,
        cursor?.createdAt ?? null,
        cursor?.id ?? null,
        browserHash,
        limit + 1,
        zone?.size ?? null,
        zone?.x ?? null,
        zone?.y ?? null,
      ]);

      await client.query('COMMIT');
      transactionOpen = false;
      const hasMore = result.rows.length > limit;
      const rows = result.rows.slice(0, limit);
      const items = rows.map((row) => {
        const up = Number(row.up);
        const down = Number(row.down);
        if (!Number.isSafeInteger(up) || !Number.isSafeInteger(down)) throw new Error('Vote count is outside the supported range');
        return {
          id: row.id,
          title: row.title,
          description: row.description ?? '',
          category: row.category,
          impactScope: row.impact_scope,
          severity: row.severity,
          severitySource: row.severity_source,
          createdAt: row.created_at.toISOString(),
          expiresAt: row.expires_at.toISOString(),
          locality: { id: row.locality_id, name: row.locality_name, accuracy: 'approximate' as const },
          neighborhood: row.neighborhood_name ? { name: row.neighborhood_name } : null,
          cell: row.cell,
          voteSummary: { up, down },
          myVote: row.my_vote,
        };
      });

      const body = {
        items,
        nextCursor: hasMore && rows.length ? encodeCursor(rows[rows.length - 1]!) : null,
      };
      const firstRow = result.rows[0];
      const ttlMs = firstRow
        ? getQueryCacheTtl(firstRow.cache_reference_time, firstRow.cache_min_created_at, hours, performance.now() - queryStartedAt)
        : 15_000;
      queryCache.set('events', cacheKey, body, ttlMs, generation);
      return reply.code(200).send(body);
    } catch (error) {
      server.operationalMetrics.databaseFailure();
      if (client && transactionOpen) {
        try {
          await client.query('ROLLBACK');
        } catch {
          server.log.error('Event query rollback failed');
        }
      }
      server.log.error({ errorType: error instanceof Error ? error.name : typeof error }, 'Event query failed');
      return sendError(setRetryAfter(reply, 30), 503, 'TEMPORARILY_UNAVAILABLE');
    } finally {
      client?.release();
    }
  });

  server.get<{ Querystring: HeatmapQuery }>('/api/v1/heatmap', {
    schema: heatmapSchema,
    onRequest: prepareQuery,
  }, async (request, reply) => {
    const hours = request.query.hours === undefined ? 72 : Number(request.query.hours);
    const bounds = parseBounds(request.query.bbox, 360);
    const zoom = request.query.zoom === undefined ? undefined : Number(request.query.zoom);
    if (hours < 1 || hours > 72 || bounds === false || bounds === null || (zoom !== undefined && (!Number.isFinite(zoom) || zoom < 0 || zoom > 22))) {
      return sendError(reply, 400, 'VALIDATION_ERROR');
    }

    let client: PoolClient | undefined;
    let transactionOpen = false;
    try {
      client = await options.pool.connect();
      await client.query('BEGIN READ ONLY');
      transactionOpen = true;
      await client.query("SET LOCAL statement_timeout = '2000ms'");

      const localityKey = await localityCatalogKey(client);
      if (!localityKey) {
        await client.query('ROLLBACK');
        transactionOpen = false;
        return sendError(setRetryAfter(reply, 30), 503, 'TEMPORARILY_UNAVAILABLE');
      }

      if (request.query.localityId) {
        const locality = await client.query(
          'SELECT id FROM localities WHERE id = $1 AND is_enabled = true',
          [request.query.localityId],
        );
        if (!locality.rowCount) {
          await client.query('ROLLBACK');
          transactionOpen = false;
          return sendError(reply, 422, 'INVALID_LOCALITY');
        }
      }

      const footprint = await client.query<{ width: number | null; height: number | null }>(`
        SELECT ST_XMax(area) - ST_XMin(area) AS width, ST_YMax(area) - ST_YMin(area) AS height
        FROM (
          SELECT ST_Extent(ST_Transform(ST_Intersection(candidate.geom,
            ST_MakeEnvelope($1::float8, $2::float8, $3::float8, $4::float8, 4326)), 32720)) AS area
          FROM coverage_candidates AS candidate
          JOIN localities AS locality ON locality.source_code = candidate.source_code
            AND locality.source_dataset_id = candidate.dataset_id AND locality.source_version = candidate.version
            AND locality.is_enabled = true
          WHERE candidate.dataset_id = 'ign-municipio' AND candidate.version = DATE '2026-10-19'
            AND ST_Intersects(candidate.geom, ST_MakeEnvelope($1::float8, $2::float8, $3::float8, $4::float8, 4326))
        ) AS covered
      `, [bounds.west, bounds.south, bounds.east, bounds.north]);
      const area = footprint.rows[0];
      let resolutionMeters = heatmapResolution(zoom, area?.width ?? 0, area?.height ?? 0);
      if (area?.width === null || !area) {
        await client.query('COMMIT');
        transactionOpen = false;
        return reply.code(200).send({ cells: [], resolutionMeters });
      }

      const cacheKey = JSON.stringify({
        hours,
        category: request.query.category ?? null,
        localityId: request.query.localityId ?? null,
        bounds,
        localityKey,
        resolutionMeters,
      });
      const generation = queryCache.generation('heatmap');
      const cached = queryCache.get<unknown>('heatmap', cacheKey);
      if (cached !== undefined) {
        await client.query('COMMIT');
        transactionOpen = false;
        return reply.code(200).send(cached);
      }
      const queryStartedAt = performance.now();
      let result;
      await client.query('SET LOCAL jit = off');
      for (;;) {
        result = await client.query<HeatmapRow>(`
          WITH eligible_events AS (
            SELECT floor(ST_X(projected.location) / $8::integer)::integer AS cell_x,
              floor(ST_Y(projected.location) / $8::integer)::integer AS cell_y,
              event.category, event.severity, event.created_at, statement_timestamp() AS cache_reference_time
            FROM events AS event
            JOIN localities AS locality ON locality.source_code = event.locality_source_code
              AND locality.source_dataset_id = 'ign-municipio' AND locality.source_version = DATE '2026-10-19'
              AND locality.is_enabled = true
            CROSS JOIN LATERAL (SELECT ST_Transform(event.location, 32720) AS location) AS projected
            WHERE event.is_hidden = false AND event.created_at <= statement_timestamp()
              AND event.created_at >= statement_timestamp() - ($1::integer * interval '1 hour')
              AND ($2::text IS NULL OR event.category = $2::text)
              AND ($3::uuid IS NULL OR locality.id = $3::uuid)
              AND event.location && ST_Expand(ST_MakeEnvelope(
                $4::float8,$5::float8,$6::float8,$7::float8,4326),$8::float8 / 40000)
          ), aggregated_cells AS MATERIALIZED (
            SELECT cell_x, cell_y, count(*) AS event_count,
              (ARRAY['unknown', 'informational', 'caution', 'high', 'critical'])[max(array_position(ARRAY['unknown', 'informational', 'caution', 'high', 'critical'], severity))] AS severity,
              jsonb_build_object(
                'unknown', count(*) FILTER (WHERE severity = 'unknown'),
                'informational', count(*) FILTER (WHERE severity = 'informational'),
                'caution', count(*) FILTER (WHERE severity = 'caution'),
                'high', count(*) FILTER (WHERE severity = 'high'),
                'critical', count(*) FILTER (WHERE severity = 'critical')
              ) AS severity_counts,
              jsonb_build_object(
                'public_services', count(*) FILTER (WHERE category = 'public_services'),
                'traffic', count(*) FILTER (WHERE category = 'traffic'),
                'security', count(*) FILTER (WHERE category = 'security'),
                'weather', count(*) FILTER (WHERE category = 'weather'),
                'flooding', count(*) FILTER (WHERE category = 'flooding'),
                'infrastructure', count(*) FILTER (WHERE category = 'infrastructure'),
                'health', count(*) FILTER (WHERE category = 'health'),
                'other', count(*) FILTER (WHERE category = 'other')
              ) AS categories,
              min(created_at) AS cache_min_created_at, min(cache_reference_time) AS cache_reference_time
            FROM eligible_events GROUP BY cell_x, cell_y
          )
          SELECT ST_AsGeoJSON(public_cell.geometry)::jsonb AS cell,
            $8::text || ':' || cell_x::text || ':' || cell_y::text AS zone,
            event_count AS count, categories, severity, severity_counts, cache_reference_time, cache_min_created_at
          FROM aggregated_cells
          CROSS JOIN LATERAL (SELECT ST_Transform(ST_MakeEnvelope(
            cell_x * $8::integer, cell_y * $8::integer, (cell_x + 1) * $8::integer,
            (cell_y + 1) * $8::integer, 32720),4326) AS geometry) public_cell
          WHERE ST_Intersects(public_cell.geometry,ST_MakeEnvelope($4::float8,$5::float8,$6::float8,$7::float8,4326))
          ORDER BY event_count DESC, cell_x ASC, cell_y ASC LIMIT 5001
        `, [hours, request.query.category ?? null, request.query.localityId ?? null,
          bounds.west, bounds.south, bounds.east, bounds.north, resolutionMeters]);
        if (result.rows.length <= 5000) break;
        if (resolutionMeters >= 1_024_000) throw new Error('Heatmap resolution budget exceeded');
        resolutionMeters *= 2;
      }
      await client.query('COMMIT');
      transactionOpen = false;
      const cells = result.rows.map((row) => {
        const count = Number(row.count);
        if (!Number.isSafeInteger(count) || count < 1 || Object.values(row.categories).some((value) => !Number.isSafeInteger(value) || value < 0)) throw new Error('Event count is outside the supported range');
        return { cell: row.cell, count, zone: row.zone, categories: row.categories, severity: row.severity, severityCounts: row.severity_counts };
      });
      const body = { cells, resolutionMeters };
      const firstRow = result.rows[0];
      const ttlMs = firstRow
        ? getQueryCacheTtl(firstRow.cache_reference_time, firstRow.cache_min_created_at, hours, performance.now() - queryStartedAt)
        : 15_000;
      queryCache.set('heatmap', cacheKey, body, ttlMs, generation);
      return reply.code(200).send(body);
    } catch (error) {
      server.operationalMetrics.databaseFailure();
      if (client && transactionOpen) {
        try {
          await client.query('ROLLBACK');
        } catch {
          server.log.error('Heatmap query rollback failed');
        }
      }
      server.log.error({ errorType: error instanceof Error ? error.name : typeof error }, 'Heatmap query failed');
      return sendError(setRetryAfter(reply, 30), 503, 'TEMPORARILY_UNAVAILABLE');
    } finally {
      client?.release();
    }
  });
};
