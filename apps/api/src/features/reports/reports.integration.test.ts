import { createHash, randomUUID } from 'node:crypto';
import { Pool } from 'pg';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { applyMigrations } from '../../database/migrate.ts';
import { importCoverageDataset, loadCoverageDataset } from '../coverage-data/import.ts';
import { buildServer } from '../../server.ts';

let admin: Pool;
let pool: Pool;
let server: ReturnType<typeof buildServer>;
let schema: string;
let location: { longitude: number; latitude: number };

beforeEach(async () => {
  schema = `kpaso_reports_${randomUUID().replaceAll('-', '')}`;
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

async function createEvent(createdAt?: Date, hidden = false) {
  const id = randomUUID();
  await pool.query(`
    INSERT INTO events (
      id, title, description, category, location, locality_source_code, locality_name, created_at, is_hidden
    ) VALUES (
      $1, 'Corte de luz en la zona', 'Varias cuadras están sin suministro.', 'public_services',
      ST_SetSRID(ST_MakePoint($2, $3), 4326), '820140', 'Laguna Paiva',
      COALESCE($4::timestamptz, now()), $5
    )
  `, [id, location.longitude, location.latitude, createdAt?.toISOString() ?? null, hidden]);
  return id;
}

async function report(
  eventId: string,
  body: unknown,
  options: { cookie?: string; remoteAddress?: string; origin?: string; contentType?: string } = {},
) {
  return await server.inject({
    method: 'POST',
    url: `/api/v1/events/${eventId}/reports`,
    headers: {
      origin: options.origin ?? 'https://kpaso.test',
      'content-type': options.contentType ?? 'application/json',
      ...(options.cookie ? { cookie: options.cookie } : {}),
    },
    payload: typeof body === 'string' ? body : JSON.stringify(body),
    remoteAddress: options.remoteAddress ?? '198.51.100.30',
  });
}

async function vote(eventId: string, cookie?: string) {
  return await server.inject({
    method: 'PUT',
    url: `/api/v1/events/${eventId}/vote`,
    headers: {
      origin: 'https://kpaso.test',
      'content-type': 'application/json',
      ...(cookie ? { cookie } : {}),
    },
    payload: JSON.stringify({ value: 'up' }),
    remoteAddress: '198.51.100.30',
  });
}

describe('private event reports', () => {
  it('stores only an allowlisted reason and hash while keeping the report private', async () => {
    const eventId = await createEvent();
    const response = await report(eventId, { reason: 'personal_data' });
    const cookie = cookieFrom(response);
    const token = cookie?.split('=')[1] ?? '';
    const stored = await pool.query<{ event_id: string; browser_hash: Buffer; reason: string }>(
      'SELECT event_id, browser_hash, reason FROM event_reports WHERE event_id = $1',
      [eventId],
    );
    const listed = await server.inject({
      method: 'GET',
      url: '/api/v1/events',
      headers: cookie ? { cookie } : {},
      remoteAddress: '198.51.100.30',
    });
    const item = listed.json().items.find((value: { id: string }) => value.id === eventId);
    const event = await pool.query<{ is_hidden: boolean }>('SELECT is_hidden FROM events WHERE id = $1', [eventId]);

    expect(response.statusCode).toBe(202);
    expect(response.headers['cache-control']).toContain('no-store');
    expect(response.headers['set-cookie']).toContain('HttpOnly');
    expect(response.headers['set-cookie']).toContain('Secure');
    expect(response.headers['set-cookie']).toContain('SameSite=Lax');
    expect(response.json()).toEqual({ status: 'received' });
    expect(token).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(stored.rows).toHaveLength(1);
    expect(stored.rows[0]?.browser_hash).toEqual(createHash('sha256').update(token).digest());
    expect(stored.rows[0]?.reason).toBe('personal_data');
    expect(event.rows[0]?.is_hidden).toBe(false);
    expect(await pool.query('SELECT event_id FROM event_votes WHERE event_id = $1', [eventId]))
      .toMatchObject({ rowCount: 0 });
    expect(Object.keys(item).sort()).toEqual([
      'category', 'cell', 'createdAt', 'description', 'expiresAt', 'id', 'impactScope', 'locality', 'myVote', 'neighborhood', 'severity', 'severitySource', 'title', 'voteSummary',
    ]);
  });

  it('deduplicates changed reasons and keeps an idempotent retry available after the browser quota', async () => {
    const eventIds = await Promise.all(Array.from({ length: 4 }, () => createEvent()));
    const first = await report(eventIds[0]!, { reason: 'duplicate' });
    const cookie = cookieFrom(first) ?? '';
    expect(cookie).not.toBe('');
    expect((await report(eventIds[1]!, { reason: 'misleading' }, { cookie })).statusCode).toBe(202);
    expect((await report(eventIds[2]!, { reason: 'inappropriate' }, { cookie })).statusCode).toBe(202);

    const limited = await report(eventIds[3]!, { reason: 'personal_data' }, { cookie });
    const retry = await report(eventIds[0]!, { reason: 'personal_data' }, { cookie });
    const rows = await pool.query<{ event_id: string; reason: string }>(
      'SELECT event_id, reason FROM event_reports WHERE event_id = ANY($1::uuid[]) ORDER BY event_id',
      [eventIds],
    );

    expect(limited.statusCode).toBe(429);
    expect(limited.headers['retry-after']).toBeDefined();
    expect(retry.statusCode).toBe(202);
    expect(retry.json()).toEqual({ status: 'received' });
    expect(rows.rowCount).toBe(3);
    expect(rows.rows.find((row) => row.event_id === eventIds[0])?.reason).toBe('duplicate');
  });

  it('applies the shared report limit across multiple browsers at one IP', async () => {
    const eventIds = await Promise.all(Array.from({ length: 61 }, () => createEvent()));
    const cookies: string[] = [];

    for (let browser = 0; browser < 20; browser += 1) {
      const response = await report(eventIds[browser]!, { reason: 'duplicate' }, { remoteAddress: '198.51.100.31' });
      expect(response.statusCode).toBe(202);
      cookies.push(cookieFrom(response) ?? '');
    }

    for (let browser = 0; browser < 20; browser += 1) {
      for (let reportNumber = 0; reportNumber < 2; reportNumber += 1) {
        const eventIndex = 20 + browser * 2 + reportNumber;
        const response = await report(eventIds[eventIndex]!, { reason: 'misleading' }, {
          cookie: cookies[browser] ?? '',
          remoteAddress: '198.51.100.31',
        });
        expect(response.statusCode).toBe(202);
      }
    }

    const limited = await report(eventIds[60]!, { reason: 'inappropriate' }, { remoteAddress: '198.51.100.31' });
    const count = await pool.query('SELECT count(*) FROM event_reports');

    expect(limited.statusCode).toBe(429);
    expect(limited.headers['retry-after']).toBeDefined();
    expect(count.rows[0]?.count).toBe('60');
  });

  it('deduplicates concurrent first reports and consumes one creation reservation', async () => {
    const eventIds = await Promise.all(Array.from({ length: 4 }, () => createEvent()));
    const invalid = await report(eventIds[0]!, { reason: 'unknown' });
    const cookie = cookieFrom(invalid) ?? '';
    expect(cookie).not.toBe('');
    const concurrent = await Promise.all([
      report(eventIds[0]!, { reason: 'duplicate' }, { cookie }),
      report(eventIds[0]!, { reason: 'personal_data' }, { cookie }),
    ]);

    expect(invalid.statusCode).toBe(400);
    expect(concurrent.map(({ statusCode }) => statusCode)).toEqual([202, 202]);
    expect(await pool.query('SELECT event_id FROM event_reports WHERE event_id = $1', [eventIds[0]]))
      .toMatchObject({ rowCount: 1 });

    expect((await report(eventIds[1]!, { reason: 'duplicate' }, { cookie })).statusCode).toBe(202);
    expect((await report(eventIds[2]!, { reason: 'duplicate' }, { cookie })).statusCode).toBe(202);
    expect((await report(eventIds[3]!, { reason: 'duplicate' }, { cookie })).statusCode).toBe(429);
  });

  it('rejects invalid origin, input, hidden, future, and expired events', async () => {
    const current = await createEvent();
    const hidden = await createEvent(undefined, true);
    const future = await createEvent(new Date(Date.now() + 60_000));
    const expired = await createEvent(new Date(Date.now() - 144 * 60 * 60_000 - 1000));

    const invalidOrigin = await report(current, { reason: 'duplicate' }, { origin: 'https://attacker.test' });
    const invalidJson = await report(current, '{');
    const unsupportedType = await report(current, { reason: 'duplicate' }, { contentType: 'text/plain' });
    const invalidReason = await report(current, { reason: 'other' });
    const extraProperty = await report(current, { reason: 'duplicate', browserId: 'forged' });
    const invalidId = await report('not-a-uuid', { reason: 'duplicate' });
    const oversized = await report(current, JSON.stringify({ reason: 'duplicate', extra: 'x'.repeat(300) }));
    const hiddenReport = await report(hidden, { reason: 'duplicate' });
    const futureReport = await report(future, { reason: 'duplicate' });
    const expiredReport = await report(expired, { reason: 'duplicate' });

    expect(invalidOrigin.statusCode).toBe(403);
    expect(invalidOrigin.json().error.code).toBe('INVALID_ORIGIN');
    expect(invalidJson.statusCode).toBe(400);
    expect(invalidJson.json().error.code).toBe('INVALID_JSON');
    expect(unsupportedType.statusCode).toBe(415);
    expect(invalidReason.statusCode).toBe(400);
    expect(extraProperty.statusCode).toBe(400);
    expect(invalidId.statusCode).toBe(400);
    expect(oversized.statusCode).toBe(413);
    expect([hiddenReport, futureReport, expiredReport].map(({ statusCode }) => statusCode)).toEqual([404, 404, 404]);
    expect(await pool.query('SELECT event_id FROM event_reports')).toMatchObject({ rowCount: 0 });
  });

  it('deletes reports with their parent event', async () => {
    const eventId = await createEvent();
    const response = await report(eventId, { reason: 'duplicate' });
    expect(response.statusCode).toBe(202);

    await pool.query('DELETE FROM events WHERE id = $1', [eventId]);

    await expect(pool.query('SELECT event_id FROM event_reports WHERE event_id = $1', [eventId]))
      .resolves.toMatchObject({ rowCount: 0 });
  });

  it('shares the HTTP attempt ceiling with idempotent votes', async () => {
    const voteEvent = await createEvent();
    const reportEvent = await createEvent();
    const firstVote = await vote(voteEvent);
    const cookie = cookieFrom(firstVote) ?? '';
    expect(cookie).not.toBe('');
    expect(firstVote.statusCode).toBe(200);

    for (let attempt = 0; attempt < 28; attempt += 1) {
      expect((await vote(voteEvent, cookie)).statusCode).toBe(200);
    }

    expect((await report(reportEvent, { reason: 'duplicate' }, { cookie })).statusCode).toBe(202);
    const limited = await report(reportEvent, { reason: 'misleading' }, { cookie });

    expect(limited.statusCode).toBe(429);
    expect(limited.json().error.code).toBe('RATE_LIMITED');
    expect(await pool.query('SELECT event_id FROM event_reports WHERE event_id = $1', [reportEvent]))
      .toMatchObject({ rowCount: 1 });
  });
});
