import { randomUUID } from 'node:crypto';
import { Pool } from 'pg';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { applyMigrations } from '../../database/migrate.ts';
import { importCoverageDataset, loadCoverageDataset } from '../coverage-data/import.ts';
import { importNeighborhoodDataset, loadNeighborhoodDataset } from '../neighborhood-data/import.ts';
import { buildServer } from '../../server.ts';

let admin: Pool;
let pool: Pool;
let server: ReturnType<typeof buildServer>;
let schema: string;
let location: { longitude: number; latitude: number };

beforeEach(async () => {
  schema = `kpaso_event_query_${randomUUID().replaceAll('-', '')}`;
  admin = new Pool({ connectionTimeoutMillis: 5_000 });
  await admin.query(`CREATE SCHEMA "${schema}"`);
  pool = new Pool({ connectionTimeoutMillis: 5_000, options: `-c search_path=${schema},public` });
  await applyMigrations(pool);
  await importCoverageDataset(pool, await loadCoverageDataset());
  const point = await pool.query<{ longitude: number; latitude: number }>(`
    SELECT ST_X(point)::float8 AS longitude, ST_Y(point)::float8 AS latitude
    FROM (
      SELECT ST_PointOnSurface(geom) AS point FROM coverage_candidates WHERE source_code = '820140'
    ) AS candidate
  `);
  location = point.rows[0]!;
  server = buildServer({ logger: false }, {
    publication: { pool, publicOrigin: 'https://kpaso.test' },
  });
  await server.ready();
});

afterEach(async () => {
  await server?.close();
  await pool?.end();
  if (admin) {
    await admin.query(`DROP SCHEMA IF EXISTS "${schema}" CASCADE`);
    await admin.end();
  }
});

function cookieFrom(response: { headers: { 'set-cookie'?: string | string[] | undefined } }) {
  const value = Array.isArray(response.headers['set-cookie'])
    ? response.headers['set-cookie'][0]
    : response.headers['set-cookie'];
  return value?.split(';')[0];
}

async function createEvent(options: {
  id?: string;
  category?: string;
  createdAt?: string;
  hidden?: boolean;
} = {}) {
  const id = options.id ?? randomUUID();
  await pool.query(`
    INSERT INTO events (
      id, title, description, category, location, locality_source_code, locality_name, created_at, is_hidden
    ) VALUES (
      $1, 'Corte de luz en la zona', 'Varias cuadras están sin suministro.', $2,
      ST_SetSRID(ST_MakePoint($3, $4), 4326), '820140', 'Laguna Paiva',
      COALESCE($5::timestamptz, now()), $6
    )
  `, [id, options.category ?? 'public_services', location.longitude, location.latitude, options.createdAt ?? null, options.hidden ?? false]);
  return id;
}

async function list(query = '', cookie?: string, remoteAddress = '198.51.100.10') {
  return await server.inject({
    method: 'GET',
    url: `/api/v1/events${query ? `?${query}` : ''}`,
    headers: cookie ? { cookie } : {},
    remoteAddress,
  });
}

async function getLocalities(cookie?: string) {
  return await server.inject({
    method: 'GET',
    url: '/api/v1/localities',
    headers: cookie ? { cookie } : {},
    remoteAddress: '198.51.100.10',
  });
}

async function getHeatmap(query = '', cookie?: string) {
  return await server.inject({
    method: 'GET',
    url: `/api/v1/heatmap${query ? `?${query}` : ''}`,
    headers: cookie ? { cookie } : {},
    remoteAddress: '198.51.100.10',
  });
}

async function vote(eventId: string, cookie: string) {
  return await server.inject({
    method: 'PUT',
    url: `/api/v1/events/${eventId}/vote`,
    headers: { origin: 'https://kpaso.test', 'content-type': 'application/json', cookie },
    payload: JSON.stringify({ value: 'up' }),
  });
}

describe('public event listing', () => {
  it('keeps full cell counts when only its center intersects a tiny viewport', async () => {
    const first = await createEvent();
    const second = await createEvent({ category: 'traffic' });
    const point = await pool.query<{ longitude: number; latitude: number }>(`
      WITH cell AS (SELECT floor(ST_X(ST_Transform(location,32720))/250)*250 AS x,
        floor(ST_Y(ST_Transform(location,32720))/250)*250 AS y FROM events WHERE id=$1),
      updated AS (UPDATE events SET location=ST_Transform(ST_SetSRID(ST_MakePoint(
        cell.x + CASE WHEN id=$1 THEN 125 ELSE 240 END,
        cell.y + CASE WHEN id=$1 THEN 125 ELSE 240 END),32720),4326) FROM cell
        WHERE id=ANY($2::uuid[]) RETURNING events.id, events.location)
      SELECT ST_X(location) AS longitude, ST_Y(location) AS latitude FROM updated WHERE id=$1
    `, [first, [first, second]]);
    const center = point.rows[0]!;
    const result = await getHeatmap(`bbox=${center.longitude-0.00001},${center.latitude-0.00001},${center.longitude+0.00001},${center.latitude+0.00001}&hours=24`);
    expect(result.statusCode).toBe(200);
    expect(result.json().cells).toHaveLength(1);
    expect(result.json().cells[0].count).toBe(2);
    expect(result.json().cells[0].categories).toMatchObject({ public_services: 1, traffic: 1 });
  });
  it('explores aggregated zones with exact membership and category totals', async () => {
    const first = await createEvent();
    await createEvent({ category: 'traffic' });
    await createEvent({ hidden: true });
    const bounds = `bbox=${location.longitude - 0.05},${location.latitude - 0.05},${location.longitude + 0.05},${location.latitude + 0.05}`;
    const response = await getHeatmap(`${bounds}&zoom=8&hours=24`);
    expect(response.statusCode).toBe(200);
    const body = response.json();
    expect(body.resolutionMeters).toBeGreaterThan(250);
    expect(body.cells[0].count).toBe(2);
    expect(body.cells[0].categories).toMatchObject({ public_services: 1, traffic: 1 });
    const selected = await list(`zone=${body.cells[0].zone}&hours=24&limit=1`, cookieFrom(response));
    expect(selected.statusCode).toBe(200);
    expect(selected.json().items).toHaveLength(1);
    const next = await list(`zone=${body.cells[0].zone}&hours=24&cursor=${selected.json().nextCursor}`, cookieFrom(selected));
    expect(next.json().items).toHaveLength(1);
    expect([...selected.json().items, ...next.json().items].some((event: { id: string }) => event.id === first)).toBe(true);
    const invalid = await list('zone=125:1:1', cookieFrom(next));
    expect(invalid.statusCode).toBe(400);
  });

  it('keeps adjacent cells out of zone queries and preserves totals across world zooms', async () => {
    const target = await createEvent({ category: 'traffic' });
    const bounds = `bbox=${location.longitude - 0.01},${location.latitude - 0.01},${location.longitude + 0.01},${location.latitude + 0.01}`;
    const fine = await getHeatmap(`${bounds}&hours=24`);
    const zone = fine.json().cells[0].zone as string;
    const [size, x, y] = zone.split(':').map(Number);
    const adjacent = await createEvent({ category: 'traffic' });
    await pool.query(`UPDATE events SET location = ST_Transform(ST_SetSRID(ST_MakePoint(
      ($1::integer + 1) * $3::integer + 125, $2::integer * $3::integer + 125
    ), 32720), 4326) WHERE id = $4`, [x, y, size, adjacent]);
    await createEvent({ createdAt: new Date(Date.now() - 25 * 60 * 60 * 1000).toISOString() });
    server.eventBus.emit('event.created', randomUUID());
    const selected = await list(`zone=${zone}&hours=24&category=traffic`, cookieFrom(fine));
    expect(selected.json().items.map((event: { id: string }) => event.id)).toEqual([target]);
    const world = await getHeatmap('bbox=-180,-85,180,85&zoom=0&hours=24', cookieFrom(selected));
    expect(world.statusCode).toBe(200);
    expect(world.json().cells.reduce((sum: number, cell: { count: number }) => sum + cell.count, 0)).toBe(2);
    expect(world.json().cells[0].categories.traffic).toBe(2);
    expect(world.json().cells[0]).not.toHaveProperty('location');
  });

  it('returns only enabled locality names and stable UUIDs', async () => {
    const expected = await pool.query<{ id: string; name: string }>(`
      SELECT locality.id, locality.name,
        ARRAY[ST_XMin(coverage.geom),ST_YMin(coverage.geom),ST_XMax(coverage.geom),ST_YMax(coverage.geom)] AS bounds
      FROM localities locality JOIN coverage_candidates coverage ON coverage.source_code=locality.source_code
        AND coverage.dataset_id=locality.source_dataset_id AND coverage.version=locality.source_version
      WHERE locality.source_dataset_id = 'ign-municipio' AND locality.source_version = DATE '2026-10-19'
      ORDER BY locality.name, locality.id
    `);
    const response = await getLocalities();

    expect(response.statusCode).toBe(200);
    expect(response.headers['cache-control']).toContain('no-store');
    expect(response.headers['set-cookie']).toContain('Path=/api/v1');
    expect(response.json().items.map(({ id, name, bounds }: { id: string; name: string; bounds: number[] }) => ({ id, name, bounds }))).toEqual(expected.rows);
    expect(response.json().items.every((item: Record<string, unknown>) =>
      Object.keys(item).sort().join(',') === 'bounds,id,name,viewBounds')).toBe(true);
    for (const item of response.json().items) {
      expect(item.bounds).toHaveLength(4);
      expect(item.bounds.every(Number.isFinite)).toBe(true);
      expect(item.bounds[0]).toBeLessThan(item.bounds[2]);
      expect(item.bounds[1]).toBeLessThan(item.bounds[3]);
      expect(item.viewBounds).toHaveLength(4);
      expect(item.viewBounds.every(Number.isFinite)).toBe(true);
      expect(item.viewBounds[0]).toBeLessThan(item.viewBounds[2]);
      expect(item.viewBounds[1]).toBeLessThan(item.viewBounds[3]);
      expect(item.viewBounds[2] - item.viewBounds[0]).toBeLessThan(item.bounds[2] - item.bounds[0]);
      expect(item.viewBounds[3] - item.viewBounds[1]).toBeLessThan(item.bounds[3] - item.bounds[1]);
    }

    const cookie = cookieFrom(response);
    await pool.query("UPDATE localities SET is_enabled = false WHERE source_code = '820140'");
    const disabled = await getLocalities(cookie);

    expect(disabled.statusCode).toBe(200);
    expect(disabled.json().items).toHaveLength(8);
    expect(disabled.json().items.some((item: { name: string }) => item.name === 'Laguna Paiva')).toBe(false);
  });

  it('fails closed when the approved locality catalog is incomplete', async () => {
    await pool.query("DELETE FROM localities WHERE source_code = '820140'");
    const response = await getLocalities();

    expect(response.statusCode).toBe(503);
    expect(response.json().error.code).toBe('TEMPORARILY_UNAVAILABLE');
  });

  it('returns public content, a 250 m cell, vote counts, and the current browser vote', async () => {
    const eventId = await createEvent();
    const first = await list();
    const item = first.json().items[0];
    const cookie = cookieFrom(first);

    expect(first.statusCode).toBe(200);
    expect(first.headers['cache-control']).toContain('no-store');
    expect(first.headers.vary?.toLowerCase()).toContain('cookie');
    expect(first.headers['set-cookie']).toContain('Path=/api/v1');
    expect(first.headers['set-cookie']).toContain('HttpOnly');
    expect(first.headers['set-cookie']).toContain('Secure');
    expect(first.headers['set-cookie']).toContain('SameSite=Lax');
    expect(item).toMatchObject({
      id: eventId,
      title: 'Corte de luz en la zona',
      description: 'Varias cuadras están sin suministro.',
      category: 'public_services',
      locality: { name: 'Laguna Paiva', accuracy: 'approximate' },
      neighborhood: null,
      voteSummary: { up: 0, down: 0 },
      myVote: null,
    });
    expect(item.locality.id).toMatch(/^[0-9a-f-]{36}$/i);
    expect(item.cell.type).toBe('Polygon');
    expect(item.cell.coordinates[0]).toHaveLength(5);
    expect(new Date(item.expiresAt).getTime() - new Date(item.createdAt).getTime()).toBe(144 * 60 * 60 * 1000);
    expect(item).not.toHaveProperty('location');
    expect(item).not.toHaveProperty('localitySourceCode');

    const voteResponse = await vote(eventId, cookie ?? '');
    const refreshed = await list('', cookie);
    const otherBrowser = await list();

    expect(voteResponse.statusCode).toBe(200);
    expect(refreshed.json().items[0]).toMatchObject({
      voteSummary: { up: 1, down: 0 },
      myVote: 'up',
    });
    expect(otherBrowser.json().items[0]).toMatchObject({
      voteSummary: { up: 1, down: 0 },
      myVote: null,
    });
  });

  it('returns a neighborhood only while its source snapshot is complete', async () => {
    await importNeighborhoodDataset(pool, await loadNeighborhoodDataset());
    const source = await pool.query<{
      neighborhood_id: string;
      source_code: string;
      locality_name: string;
      longitude: number;
      latitude: number;
    }>(`
      SELECT candidate.id AS neighborhood_id, locality.source_code, locality.name AS locality_name,
        ST_X(ST_PointOnSurface(candidate.geom))::float8 AS longitude,
        ST_Y(ST_PointOnSurface(candidate.geom))::float8 AS latitude
      FROM neighborhood_candidates AS candidate
      JOIN localities AS locality ON locality.id = candidate.locality_id
      WHERE candidate.osm_id = 374616267
    `);
    const candidate = source.rows[0]!;
    const eventId = randomUUID();
    await pool.query(`
      INSERT INTO events (
        id, title, description, category, location, locality_source_code, locality_name, neighborhood_id
      ) VALUES ($1, 'Corte de luz en la zona', 'Varias cuadras están sin suministro.', 'public_services',
        ST_SetSRID(ST_MakePoint($2, $3), 4326), $4, $5, $6)
    `, [eventId, candidate.longitude, candidate.latitude, candidate.source_code, candidate.locality_name, candidate.neighborhood_id]);

    const response = await list();
    const item = response.json().items[0];

    expect(response.statusCode).toBe(200);
    expect(item).toMatchObject({ id: eventId, neighborhood: { name: 'BARRIO YACIRETA' } });
    expect(item).not.toHaveProperty('location');

    await pool.query("DELETE FROM neighborhood_candidates WHERE osm_id = 457769863");
    server.eventBus.emit('event.created', eventId);
    const incomplete = await list('', cookieFrom(response));

    expect(incomplete.statusCode).toBe(200);
    expect(incomplete.json().items[0]).toMatchObject({ id: eventId, neighborhood: null });
  });

  it('invalidates a cached event list after a committed public event signal', async () => {
    const eventId = await createEvent();
    const first = await list();
    const cookie = cookieFrom(first);
    await pool.query("UPDATE events SET title = 'Actualizado' WHERE id = $1", [eventId]);

    const cached = await list('', cookie);
    server.eventBus.emit('event.created', eventId);
    const refreshed = await list('', cookie);

    expect(first.json().items[0].title).toBe('Corte de luz en la zona');
    expect(cached.json().items[0].title).toBe('Corte de luz en la zona');
    expect(refreshed.json().items[0].title).toBe('Actualizado');
  });

  it('filters by category and locality, and paginates timestamp ties by id', async () => {
    const locality = await pool.query<{ id: string }>(
      "SELECT id FROM localities WHERE source_code = '820140'",
    );
    const createdAt = new Date(Date.now() - 60_000).toISOString();
    const firstId = '00000000-0000-4000-8000-000000000001';
    const secondId = '00000000-0000-4000-8000-000000000002';
    const thirdId = '00000000-0000-4000-8000-000000000003';
    await createEvent({ id: firstId, category: 'public_services', createdAt });
    await createEvent({ id: secondId, category: 'traffic', createdAt });
    await createEvent({ id: thirdId, category: 'public_services', createdAt });

    const firstPage = await list(`category=public_services&localityId=${locality.rows[0]?.id}&limit=1`);
    const secondPage = await list(`category=public_services&localityId=${locality.rows[0]?.id}&limit=1&cursor=${encodeURIComponent(firstPage.json().nextCursor)}`);

    expect(firstPage.statusCode).toBe(200);
    expect(firstPage.json().items.map((item: { id: string }) => item.id)).toEqual([thirdId]);
    expect(firstPage.json().nextCursor).toEqual(expect.any(String));
    expect(secondPage.statusCode).toBe(200);
    expect(secondPage.json()).toMatchObject({ items: [{ id: firstId }], nextCursor: null });
  });

  it('paginates timestamps that differ below the public millisecond precision', async () => {
    const baseTimestamp = new Date(Date.now() - 60_000).toISOString().replace(/\.\d{3}Z$/, '');
    const firstId = '00000000-0000-4000-8000-000000000011';
    const secondId = '00000000-0000-4000-8000-000000000012';
    await createEvent({ id: firstId, createdAt: `${baseTimestamp}.000400Z` });
    await createEvent({ id: secondId, createdAt: `${baseTimestamp}.000900Z` });

    const firstPage = await list('limit=1');
    const secondPage = await list(`limit=1&cursor=${encodeURIComponent(firstPage.json().nextCursor)}`, cookieFrom(firstPage));

    expect(firstPage.json().items.map((item: { id: string }) => item.id)).toEqual([secondId]);
    expect(secondPage.json().items.map((item: { id: string }) => item.id)).toEqual([firstId]);
    expect(secondPage.json().nextCursor).toBeNull();
  });

  it('excludes hidden, future, and expired events even before scheduled purging', async () => {
    const recent = new Date(Date.now() - 60_000).toISOString();
    const withinWindow = new Date(Date.now() - 143 * 60 * 60 * 1000).toISOString();
    const expired = new Date(Date.now() - 145 * 60 * 60 * 1000).toISOString();
    const future = new Date(Date.now() + 60_000).toISOString();
    const ids = [
      await createEvent({ createdAt: recent }),
      await createEvent({ createdAt: withinWindow }),
      await createEvent({ createdAt: expired }),
      await createEvent({ createdAt: future }),
      await createEvent({ createdAt: recent, hidden: true }),
    ];

    const all = await list();
    const lastDay = await list('hours=24', cookieFrom(all));

    expect(all.json().items.map((item: { id: string }) => item.id)).toEqual([ids[0], ids[1]]);
    expect(lastDay.json().items.map((item: { id: string }) => item.id)).toEqual([ids[0]]);
  });

  it('filters by the public cell viewport and rejects viewports over 100 km', async () => {
    await createEvent();
    const locality = await pool.query<{ id: string }>(
      "SELECT id FROM localities WHERE source_code = '820140'",
    );
    const west = location.longitude - 0.05;
    const south = location.latitude - 0.05;
    const east = location.longitude + 0.05;
    const north = location.latitude + 0.05;
    const inside = await list(`bbox=${west},${south},${east},${north}`);
    const tooLarge = await list('bbox=-60,-32,-59,-31', cookieFrom(inside));

    expect(inside.statusCode).toBe(200);
    expect(inside.json().items).toHaveLength(1);
    expect(tooLarge.statusCode).toBe(422);
    expect(tooLarge.json().error.code).toBe('VIEWPORT_TOO_LARGE');
    await expect(pool.query('SELECT id FROM localities WHERE id = $1 AND is_enabled', [locality.rows[0]?.id]))
      .resolves.toMatchObject({ rowCount: 1 });
  });

  it('rejects malformed and unknown query parameters and disabled locality filters', async () => {
    const locality = await pool.query<{ id: string }>(
      "SELECT id FROM localities WHERE source_code = '820140'",
    );
    await createEvent();
    const invalid = await list('hours=12abc');
    const unknown = await list('extra=value', cookieFrom(invalid));
    const repeated = await list('category=traffic&category=weather', cookieFrom(unknown));
    const invalidCursorValue = Buffer.from(JSON.stringify({
      createdAt: '2026-99-99T99:99:99.000000Z',
      id: '00000000-0000-4000-8000-000000000001',
    })).toString('base64url');
    const invalidCursor = await list(`cursor=${invalidCursorValue}`, cookieFrom(repeated));
    const missingLocality = await list('localityId=ffffffff-ffff-4fff-8fff-ffffffffffff', cookieFrom(repeated));
    await pool.query("UPDATE localities SET is_enabled = false WHERE source_code = '820140'");
    const disabledLocality = await list(`localityId=${locality.rows[0]?.id}`, cookieFrom(missingLocality));
    const hiddenTerritoryEvents = await list('', cookieFrom(disabledLocality));

    expect(invalid.statusCode).toBe(400);
    expect(unknown.statusCode).toBe(400);
    expect(repeated.statusCode).toBe(400);
    expect(invalidCursor.statusCode).toBe(400);
    expect(missingLocality.statusCode).toBe(422);
    expect(missingLocality.json().error.code).toBe('INVALID_LOCALITY');
    expect(disabledLocality.statusCode).toBe(422);
    expect(disabledLocality.json().error.code).toBe('INVALID_LOCALITY');
    expect(hiddenTerritoryEvents.json().items).toEqual([]);
  });

  it('rejects seeded malformed cursors, periods, category injections and out-of-range coordinates', async () => {
    let seed = 20261204;
    const next = () => { seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0; return seed; };
    let cookie: string | undefined;
    for (let i = 0; i < 40; i++) {
      const value = next();
      const parameters = [
        `cursor=${Buffer.from(JSON.stringify({ createdAt: value, id: 'invalid', extra: value })).toString('base64url')}`,
        `hours=${value}invalid`,
        `category=${encodeURIComponent(`traffic';SELECT ${value};--`)}`,
        `bbox=${-181-value%10},-91,181,91`,
      ];
      const response = await list(parameters[i % parameters.length]!, cookie);
      cookie ??= cookieFrom(response);
      expect(response.statusCode, parameters[i % parameters.length]).toBe(400);
      expect(response.body).not.toMatch(/stack|SELECT|password|postgres/i);
    }
    expect((await pool.query('SELECT count(*)::int AS total FROM events')).rows[0].total).toBe(0);
  });

  it('keeps a critical notice visible among informational notices and counts every severity exactly', async () => {
    const critical = await createEvent(); const first = await createEvent(); await createEvent();
    await pool.query("UPDATE events SET severity='critical',severity_source='ai' WHERE id=$1", [critical]);
    await pool.query("UPDATE events SET severity='informational',severity_source='ai' WHERE id=$1", [first]);
    const bounds = `${location.longitude-0.1},${location.latitude-0.1},${location.longitude+0.1},${location.latitude+0.1}`;
    const response = await getHeatmap(`bbox=${bounds}`);
    expect(response.statusCode).toBe(200);
    expect(response.json().cells[0]).toMatchObject({ count: 3, severity: 'critical', severityCounts: { unknown: 1, informational: 1, caution: 0, high: 0, critical: 1 } });
    const listed = await list('',cookieFrom(response));
    expect(listed.json().items.find((item: { id: string }) => item.id === critical)).toMatchObject({ severity: 'critical', severitySource: 'ai' });
  });

  it('aggregates only eligible events into public 250 m cells', async () => {
    await createEvent();
    await createEvent();
    await createEvent({ category: 'traffic' });
    await createEvent({ category: 'traffic', hidden: true });
    await createEvent({ createdAt: new Date(Date.now() + 60_000).toISOString() });
    await createEvent({ createdAt: new Date(Date.now() - 72 * 60 * 60 * 1000 - 120_000).toISOString() });
    await createEvent({ createdAt: new Date(Date.now() - 72 * 60 * 60 * 1000 + 120_000).toISOString() });

    const bounds = `${location.longitude - 0.1},${location.latitude - 0.1},${location.longitude + 0.1},${location.latitude + 0.1}`;
    const response = await getHeatmap(`bbox=${bounds}`);
    const filtered = await getHeatmap(`bbox=${bounds}&category=public_services`, cookieFrom(response));
    const locality = await pool.query<{ id: string }>(
      "SELECT id FROM localities WHERE source_code = '820140'",
    );
    const localityFiltered = await getHeatmap(`bbox=${bounds}&localityId=${locality.rows[0]?.id}`, cookieFrom(filtered));
    const listed = await list('hours=72', cookieFrom(localityFiltered));
    await pool.query("UPDATE localities SET is_enabled = false WHERE source_code = '820140'");
    const disabledFilter = await getHeatmap(`bbox=${bounds}&localityId=${locality.rows[0]?.id}`, cookieFrom(listed));
    const disabledEvents = await getHeatmap(`bbox=${bounds}`, cookieFrom(disabledFilter));

    expect(response.statusCode).toBe(200);
    expect(response.headers['cache-control']).toContain('no-store');
    expect(response.headers.vary?.toLowerCase()).toContain('cookie');
    expect(response.json().cells).toHaveLength(1);
    expect(response.json().cells[0]).toMatchObject({ cell: { type: 'Polygon' }, count: 4 });
    expect(Object.keys(response.json().cells[0]).sort()).toEqual(['categories', 'cell', 'count', 'severity', 'severityCounts', 'zone']);
    expect(Object.keys(response.json()).sort()).toEqual(['cells', 'resolutionMeters']);
    expect(filtered.statusCode).toBe(200);
    expect(filtered.json().cells[0].count).toBe(3);
    expect(localityFiltered.json().cells[0].count).toBe(4);
    expect(response.json().cells[0].cell).toEqual(listed.json().items[0].cell);
    expect(disabledFilter.statusCode).toBe(422);
    expect(disabledFilter.json().error.code).toBe('INVALID_LOCALITY');
    expect(disabledEvents.json().cells).toEqual([]);
  });

  it('keeps a single-event cell and excludes cells outside the viewport', async () => {
    await createEvent();

    const visible = await getHeatmap(`bbox=${location.longitude - 0.1},${location.latitude - 0.1},${location.longitude + 0.1},${location.latitude + 0.1}`);
    const outside = await getHeatmap(`bbox=${location.longitude + 0.2},${location.latitude + 0.2},${location.longitude + 0.3},${location.latitude + 0.3}`, cookieFrom(visible));

    expect(visible.statusCode).toBe(200);
    expect(visible.json().cells).toHaveLength(1);
    expect(visible.json().cells[0].count).toBe(1);
    expect(outside.statusCode).toBe(200);
    expect(outside.json().cells).toEqual([]);
  });

  it('invalidates a cached heatmap after a moderation signal', async () => {
    const eventId = await createEvent();
    const bounds = `bbox=${location.longitude - 0.1},${location.latitude - 0.1},${location.longitude + 0.1},${location.latitude + 0.1}`;
    const first = await getHeatmap(bounds);
    const cookie = cookieFrom(first);
    await pool.query('UPDATE events SET is_hidden = true WHERE id = $1', [eventId]);

    const cached = await getHeatmap(bounds, cookie);
    server.eventBus.emit('event.moderation_changed', eventId);
    const refreshed = await getHeatmap(bounds, cookie);

    expect(first.json().cells[0].count).toBe(1);
    expect(cached.json().cells[0].count).toBe(1);
    expect(refreshed.json().cells).toEqual([]);
  });

  it('requires a bounded viewport and rejects unsupported filters', async () => {
    const missingBounds = await getHeatmap();
    const oversized = await getHeatmap('bbox=-60,-33,-59,-32', cookieFrom(missingBounds));
    const tooManyHours = await getHeatmap('bbox=-60.8,-31.8,-60.7,-31.7&hours=73', cookieFrom(oversized));
    const unknown = await getHeatmap('bbox=-60.8,-31.8,-60.7,-31.7&cursor=anything', cookieFrom(tooManyHours));

    expect(missingBounds.statusCode).toBe(400);
    expect(oversized.statusCode).toBe(200);
    expect(oversized.json().cells).toEqual([]);
    expect(tooManyHours.statusCode).toBe(400);
    expect(unknown.statusCode).toBe(400);
  });

  it('shares the per-browser query budget with the event list and counts invalid requests', async () => {
    let cookie: string | undefined;
    for (let attempt = 0; attempt < 59; attempt += 1) {
      const response = await getHeatmap('', cookie);
      cookie ??= cookieFrom(response);
      expect(response.statusCode).toBe(400);
    }

    const invalidList = await list('unknown=value', cookie);
    const limitedHeatmap = await getHeatmap('bbox=-60.8,-31.8,-60.7,-31.7', cookieFrom(invalidList) ?? cookie);

    expect(invalidList.statusCode).toBe(400);
    expect(limitedHeatmap.statusCode).toBe(429);
    expect(limitedHeatmap.headers['retry-after']).toMatch(/^[1-9][0-9]*$/);
  });

  it('ignores spoofed forwarded addresses when the connecting proxy is untrusted', async () => {
    let cookie: string | undefined;
    for (let attempt = 0; attempt < 18000; attempt += 1) {
      if (attempt % 60 === 0) cookie = undefined;
      const forwardedAddress = `198.51.${Math.floor(attempt / 256)}.${attempt % 256}`;
      const response = await server.inject({
        method: 'GET',
        url: '/api/v1/events?hours=0',
        remoteAddress: '198.51.100.10',
        headers: { 'x-forwarded-for': forwardedAddress, ...(cookie ? { cookie } : {}) },
      });
      expect(response.statusCode).toBe(400);
      cookie = cookieFrom(response);
    }

    const limited = await server.inject({
      method: 'GET',
      url: '/api/v1/events?hours=0',
      remoteAddress: '198.51.100.10',
      headers: { 'x-forwarded-for': '203.0.113.1' },
    });
    expect(limited.statusCode).toBe(429);
  }, 30000);

  it('coarsens a viewport with more than 5000 populated cells without truncating counts', async () => {
    await pool.query(`
      WITH origin AS (
        SELECT ST_Transform(ST_SetSRID(ST_MakePoint($1::float8, $2::float8), 4326), 32720) AS point
      ), grid AS (
        SELECT series AS cell_index,
          floor(ST_X(origin.point) / 250)::integer + (series % 100) AS cell_x,
          floor(ST_Y(origin.point) / 250)::integer + (series / 100) AS cell_y
        FROM origin CROSS JOIN generate_series(0, 4999) AS series
      )
      INSERT INTO events (id, title, description, category, location, locality_source_code, locality_name)
      SELECT gen_random_uuid(), 'Aviso de prueba', 'Evento interno de prueba.', 'public_services',
        ST_Transform(ST_SetSRID(ST_MakePoint(cell_x * 250 + 125, cell_y * 250 + 125), 32720), 4326),
        '820140', 'Laguna Paiva'
      FROM grid
    `, [location.longitude, location.latitude]);

    const bounds = `bbox=${location.longitude - 0.3},${location.latitude - 0.3},${location.longitude + 0.3},${location.latitude + 0.3}`;
    const complete = await getHeatmap(bounds);
    await pool.query(`
      WITH origin AS (
        SELECT ST_Transform(ST_SetSRID(ST_MakePoint($1::float8, $2::float8), 4326), 32720) AS point
      )
      INSERT INTO events (id, title, description, category, location, locality_source_code, locality_name)
      SELECT gen_random_uuid(), 'Aviso de prueba', 'Evento interno de prueba.', 'public_services',
        ST_Transform(ST_SetSRID(ST_MakePoint(
          floor(ST_X(point) / 250)::integer * 250 + 125,
          (floor(ST_Y(point) / 250)::integer + 50) * 250 + 125
        ), 32720), 4326), '820140', 'Laguna Paiva'
      FROM origin
    `, [location.longitude, location.latitude]);
    server.eventBus.emit('event.created', randomUUID());
    const dense = await getHeatmap(bounds, cookieFrom(complete));

    expect(complete.statusCode).toBe(200);
    expect(complete.json().cells.reduce((sum: number, cell: { count: number }) => sum + cell.count, 0)).toBe(5000);
    expect(dense.statusCode).toBe(200);
    expect(dense.json().cells.length).toBeLessThanOrEqual(5000);
    expect(dense.json().cells.reduce((sum: number, cell: { count: number }) => sum + cell.count, 0)).toBe(5001);
  });
});

describe('query rate limiting behind an explicitly trusted proxy', () => {
  beforeEach(async () => {
    await server.close();
    server = buildServer({ logger: false, trustProxy: ['192.0.2.10'] }, {
      publication: { pool, publicOrigin: 'https://kpaso.test' },
    });
    await server.ready();
  });

  it('uses forwarded client IPs only when the connecting proxy is trusted', async () => {
    for (let attempt = 0; attempt < 301; attempt += 1) {
      const forwardedAddress = `198.51.${Math.floor(attempt / 256)}.${attempt % 256}`;
      const response = await server.inject({
        method: 'GET',
        url: '/api/v1/events?hours=0',
        remoteAddress: '192.0.2.10',
        headers: { 'x-forwarded-for': forwardedAddress },
      });
      expect(response.statusCode).toBe(400);
    }
  });
});
