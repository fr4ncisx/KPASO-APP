import { randomUUID } from 'node:crypto';
import { Pool } from 'pg';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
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
  schema = `kpaso_events_${randomUUID().replaceAll('-', '')}`;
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
    publication: {
      pool,
      publicOrigin: 'https://kpaso.test',
      turnstileSecret: 'fixture-secret',
      reviewPublication: async () => ({ kind: 'approved', localSignals: [], geminiSignals: [], severity: 'unknown' }),
    },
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
  vi.unstubAllGlobals();
});

function payload(overrides: Record<string, unknown> = {}) {
  return {
    title: 'Corte de luz en la zona',
    description: 'Varias cuadras están sin suministro desde hace unos minutos.',
    category: 'public_services',
    location,
    ...overrides,
  };
}

function cookieFrom(response: { headers: { 'set-cookie'?: string | string[] | undefined } }) {
  const setCookie = response.headers['set-cookie'];
  const value = Array.isArray(setCookie) ? setCookie[0] : setCookie;
  return value?.split(';')[0];
}

async function publish(body: unknown, browserCookie?: string, origin = 'https://kpaso.test') {
  return await server.inject({
    method: 'POST',
    url: '/api/v1/events',
    headers: { origin, 'content-type': 'application/json', ...(browserCookie ? { cookie: browserCookie } : {}) },
    payload: JSON.stringify(body),
  });
}

describe('event publication', () => {
  it('replays a committed publication and rejects reuse with a different normalized body', async () => {
    const key = randomUUID();
    const emitted: string[] = [];
    server.eventBus.on('event.created', (id: string) => emitted.push(id));
    const send = (body: unknown) => server.inject({ method: 'POST', url: '/api/v1/events',
      headers: { origin: 'https://kpaso.test', 'content-type': 'application/json', 'idempotency-key': key }, payload: JSON.stringify(body) });
    const first = await send(payload());
    const replay = await send(payload({ title: '  Corte de luz en la zona  ' }));
    expect(first.statusCode).toBe(201);
    expect(replay.statusCode).toBe(201);
    expect(replay.json()).toEqual(first.json());
    expect(emitted).toEqual([first.json().event.id]);
    expect((await pool.query('SELECT count(*)::int AS total FROM events')).rows[0].total).toBe(1);
    const conflict = await send(payload({ title: 'Otro aviso diferente' }));
    expect(conflict.statusCode).toBe(409);
    expect(conflict.json().error.code).toBe('IDEMPOTENCY_CONFLICT');
  });

  it('stores one event when matching publication keys arrive concurrently', async () => {
    const key = randomUUID();
    const send = () => server.inject({ method: 'POST', url: '/api/v1/events',
      headers: { origin: 'https://kpaso.test', 'content-type': 'application/json', 'idempotency-key': key }, payload: payload() });
    const responses = await Promise.all([send(), send()]);
    expect(responses.map((response) => response.statusCode)).toEqual([201, 201]);
    expect(responses[0]!.json()).toEqual(responses[1]!.json());
    expect((await pool.query('SELECT count(*)::int AS total FROM events')).rows[0].total).toBe(1);
  });

  it('does not persist or emit a rejected notice before AI approval', async () => {
    await server.close();
    const reviewPublication = vi.fn(async () => ({ kind: 'rejected' as const }));
    const publication = { pool, publicOrigin: 'https://kpaso.test', reviewPublication };
    server = buildServer({ logger: false }, { publication });
    await server.ready();
    const emitted: string[] = [];
    server.eventBus.on('event.created', (id: string) => emitted.push(id));

    const response = await publish(payload());
    const stored = await pool.query("SELECT id FROM events WHERE title = 'Corte de luz en la zona'");

    expect(response.statusCode).toBe(422);
    expect(response.json().error.code).toBe('MODERATION_REJECTED');
    expect(reviewPublication).toHaveBeenCalledOnce();
    expect(stored.rows).toEqual([]);
    expect(emitted).toEqual([]);
  });

  it('publishes flooding notices and preserves their category in filters and heatmap totals', async () => {
    const response = await publish(payload({ category: 'flooding', title: 'Agua acumulada en la calle' }));
    expect(response.statusCode).toBe(201);
    expect(response.json().event.category).toBe('flooding');
    const stored = await pool.query('SELECT category FROM events WHERE id=$1', [response.json().event.id]);
    expect(stored.rows[0].category).toBe('flooding');
    const list = await server.inject({ method: 'GET', url: '/api/v1/events?category=flooding' });
    expect(list.statusCode).toBe(200);
    expect(list.json().items.map((item: { category: string }) => item.category)).toEqual(['flooding']);
    const heatmap = await server.inject({ method: 'GET', url: `/api/v1/heatmap?bbox=${location.longitude-0.01},${location.latitude-0.01},${location.longitude+0.01},${location.latitude+0.01}&category=flooding` });
    expect(heatmap.statusCode).toBe(200);
    expect(heatmap.json().cells[0]).toMatchObject({ count: 1, categories: { flooding: 1, weather: 0 } });
    const unknown = await publish(payload({ category: 'unknown_category' }), cookieFrom(response));
    expect(unknown.statusCode).toBe(400);
  });
  it('persists declared impact scope without exposing a more precise location', async () => {
    const response = await publish(payload({ impactScope: 'point' }));
    expect(response.statusCode).toBe(201);
    expect(response.json().event.impactScope).toBe('point');
    expect(response.json().event).not.toHaveProperty('location');
    const stored = await pool.query('SELECT impact_scope FROM events WHERE id=$1', [response.json().event.id]);
    expect(stored.rows[0].impact_scope).toBe('point');
    const invalid = await publish(payload({ impactScope: 'exact_address' }), cookieFrom(response));
    expect(invalid.statusCode).toBe(400);
    const list = await server.inject({ method: 'GET', url: '/api/v1/events' });
    expect(list.json().items[0].impactScope).toBe('point');
  });

  it('publishes a title-only notice and leaves the legacy description empty', async () => {
    const response = await publish(payload({ description: undefined }));
    expect(response.statusCode).toBe(201);
    const stored = await pool.query<{ description: string | null }>(
      'SELECT description FROM events WHERE id = $1',
      [response.json().event.id],
    );
    const listed = await server.inject({ method: 'GET', url: '/api/v1/events' });

    expect(stored.rows[0]?.description).toBeNull();
    expect(listed.json().items.find((item: { id: string }) => item.id === response.json().event.id)?.description).toBe('');
  });

  it('fails closed when Gemini cannot review and does not store an event', async () => {
    await server.close();
    server = buildServer({ logger: false }, {
      publication: {
        pool,
        publicOrigin: 'https://kpaso.test',
        reviewPublication: async () => ({ kind: 'unavailable', retryAfterSeconds: 30 }),
      },
    });
    await server.ready();

    const response = await publish(payload());
    const stored = await pool.query("SELECT id FROM events WHERE title = 'Corte de luz en la zona'");

    expect(response.statusCode).toBe(503);
    expect(response.json().error.code).toBe('MODERATION_UNAVAILABLE');
    expect(response.headers['retry-after']).toBe('30');
    expect(stored.rows).toEqual([]);
  });

  it('rejects the removed per-notice consent field instead of letting clients skip the gate', async () => {
    const response = await publish(payload({ moderationAiConsent: false }));
    const stored = await pool.query("SELECT id FROM events WHERE title = 'Corte de luz en la zona'");

    expect(response.statusCode).toBe(400);
    expect(stored.rows).toEqual([]);
  });

  it('rolls back an event if its moderation analysis row cannot be stored', async () => {
    await pool.query(`
      CREATE FUNCTION reject_analysis_insert() RETURNS trigger LANGUAGE plpgsql AS $$
      BEGIN RAISE EXCEPTION 'synthetic analysis storage failure'; END;
      $$
    `);
    await pool.query(`CREATE TRIGGER reject_analysis_insert BEFORE INSERT ON event_moderation_analysis
      FOR EACH ROW EXECUTE FUNCTION reject_analysis_insert()`);

    const response = await publish(payload());
    const stored = await pool.query("SELECT id FROM events WHERE title = 'Corte de luz en la zona'");

    expect(response.statusCode).toBe(503);
    expect(stored.rows).toEqual([]);
  });

  it('emits a signal after a successful insert and not for a rejected publication', async () => {
    const signals: string[] = [];
    let persisted: Promise<string> | undefined;
    server.eventBus.on('event.created', (eventId: string) => {
      signals.push(eventId);
      persisted = pool.query<{ title: string }>('SELECT title FROM events WHERE id = $1', [eventId])
        .then((result) => result.rows[0]?.title ?? '');
    });

    const accepted = await publish(payload());
    const rejected = await publish(payload({ location: { longitude: 0, latitude: 0 } }));

    expect(accepted.statusCode).toBe(201);
    expect(rejected.statusCode).toBe(422);
    expect(signals).toEqual([accepted.json().event.id]);
    await expect(persisted).resolves.toBe('Corte de luz en la zona');
  });

  it('persists a covered event and returns no private coordinates', async () => {
    const response = await publish(payload());

    expect(response.statusCode).toBe(201);
    expect(response.json().event).toMatchObject({
      category: 'public_services',
      locality: { name: 'Laguna Paiva', accuracy: 'approximate' },
      neighborhood: null,
    });
    expect(response.json().event).not.toHaveProperty('location');
    expect(response.json().event).not.toHaveProperty('title');
    expect(response.json().event).not.toHaveProperty('description');

    const stored = await pool.query<{ title: string; locality_name: string; longitude: number; latitude: number }>(`
      SELECT title, locality_name, ST_X(location)::float8 AS longitude, ST_Y(location)::float8 AS latitude
      FROM events
    `);
    expect(stored.rows).toEqual([{
      title: 'Corte de luz en la zona',
      locality_name: 'Laguna Paiva',
      longitude: location.longitude,
      latitude: location.latitude,
    }]);
    const analysis = await pool.query<{ status: string; local_signals: string[]; gemini_signals: string[] }>(`
      SELECT status, local_signals, gemini_signals FROM event_moderation_analysis WHERE event_id = $1
    `, [response.json().event.id]);
    expect(analysis.rows[0]).toEqual({ status: 'completed', local_signals: [], gemini_signals: [] });
  });

  it('derives and persists an OSM neighborhood without returning its source geometry', async () => {
    await importNeighborhoodDataset(pool, await loadNeighborhoodDataset());
    const point = await pool.query<{ longitude: number; latitude: number }>(`
      SELECT ST_X(ST_PointOnSurface(geom))::float8 AS longitude,
        ST_Y(ST_PointOnSurface(geom))::float8 AS latitude
      FROM neighborhood_candidates WHERE osm_id = 374616267
    `);
    const response = await publish(payload({ location: point.rows[0] }));

    expect(response.statusCode).toBe(201);
    expect(response.json().event.neighborhood).toEqual({ name: 'BARRIO YACIRETA' });
    expect(response.json().event).not.toHaveProperty('location');
    await expect(pool.query<{ neighborhood_id: string | null }>(
      'SELECT neighborhood_id FROM events WHERE id = $1', [response.json().event.id],
    )).resolves.toMatchObject({ rows: [{ neighborhood_id: expect.any(String) }] });
  });

  it('rejects points outside approximate coverage without writing an event', async () => {
    const response = await publish(payload({ location: { longitude: 0, latitude: 0 } }));

    expect(response.statusCode).toBe(422);
    expect(response.json().error.code).toBe('OUTSIDE_COVERAGE');
    await expect(pool.query('SELECT id FROM events')).resolves.toMatchObject({ rowCount: 0 });
  });

  it('rejects client-supplied derived territory', async () => {
    const response = await publish(payload({ locality: 'Santa Fe' }));

    expect(response.statusCode).toBe(400);
    expect(response.json().error.code).toBe('VALIDATION_ERROR');
    await expect(pool.query('SELECT id FROM events')).resolves.toMatchObject({ rowCount: 0 });
  });

  it('rejects Unicode control characters in public text', async () => {
    const response = await publish(payload({ title: 'Corte\u0085 de luz' }));

    expect(response.statusCode).toBe(400);
    expect(response.json().error.fields).toContainEqual({ field: 'title', code: 'INVALID_CHARACTER' });
    await expect(pool.query('SELECT id FROM events')).resolves.toMatchObject({ rowCount: 0 });
  });

  it('requires the configured origin', async () => {
    const response = await publish(payload(), undefined, 'https://attacker.test');

    expect(response.statusCode).toBe(403);
    expect(response.json().error.code).toBe('INVALID_ORIGIN');
  });

  it('does not spend the shared attempt budget on a rejected origin', async () => {
    for (let attempt = 0; attempt < 60; attempt += 1) {
      const response = await publish(payload(), undefined, 'https://attacker.test');
      expect(response.statusCode).toBe(403);
    }

    const accepted = await publish(payload());

    expect(accepted.statusCode).toBe(201);
  });

  it('rejects requests without an origin', async () => {
    const response = await server.inject({ method: 'POST', url: '/api/v1/events', payload: payload() });

    expect(response.statusCode).toBe(403);
    expect(response.json().error.code).toBe('INVALID_ORIGIN');
  });

  it('requires a valid one-time Turnstile response from the third browser publication', async () => {
    const first = await publish(payload());
    const browserCookie = cookieFrom(first);
    await expect(publish(payload(), browserCookie)).resolves.toMatchObject({ statusCode: 201 });

    const verify = vi.fn<typeof fetch>(async (input, init) => {
      expect(String(input)).toBe('https://challenges.cloudflare.com/turnstile/v0/siteverify');
      expect(String(init?.body)).not.toContain('remoteip=');
      return new Response(JSON.stringify({
        success: true,
        hostname: 'kpaso.test',
        action: 'publish_event',
      }), { status: 200, headers: { 'content-type': 'application/json' } });
    });
    vi.stubGlobal('fetch', verify);
    const response = await publish(payload({ challengeToken: 'single-use-token' }), browserCookie);

    expect(response.statusCode).toBe(201);
    expect(verify).toHaveBeenCalledOnce();
    expect(server.operationalMetrics.snapshot().turnstile_success_total).toBe(1);
  });

  it('does not persist a challenge token replay rejected by Siteverify', async () => {
    const verify = vi.fn()
      .mockResolvedValueOnce(new Response(JSON.stringify({
        success: true,
        hostname: 'kpaso.test',
        action: 'publish_event',
      }), { status: 200, headers: { 'content-type': 'application/json' } }))
      .mockResolvedValueOnce(new Response(JSON.stringify({
        success: false,
        'error-codes': ['timeout-or-duplicate'],
      }), { status: 200, headers: { 'content-type': 'application/json' } }));
    vi.stubGlobal('fetch', verify);

    const first = await publish(payload());
    const firstBrowser = cookieFrom(first);
    await expect(publish(payload(), firstBrowser)).resolves.toMatchObject({ statusCode: 201 });
    await expect(publish(payload({ challengeToken: 'single-use-token' }), firstBrowser))
      .resolves.toMatchObject({ statusCode: 201 });

    const second = await publish(payload());
    const secondBrowser = cookieFrom(second);
    await expect(publish(payload(), secondBrowser)).resolves.toMatchObject({ statusCode: 201 });
    const replay = await publish(payload({ challengeToken: 'single-use-token' }), secondBrowser);

    expect(replay.statusCode).toBe(403);
    expect(replay.json().error.code).toBe('CHALLENGE_INVALID');
    expect(verify).toHaveBeenCalledTimes(2);
    expect(server.operationalMetrics.snapshot()).toMatchObject({
      turnstile_success_total: 1,
      turnstile_invalid_total: 1,
    });
    await expect(pool.query('SELECT id FROM events')).resolves.toMatchObject({ rowCount: 5 });
  });

  it('counts invalid submissions toward the browser attempt budget', async () => {
    let browserCookie: string | undefined;
    for (let attempt = 1; attempt <= 10; attempt += 1) {
      const response = await publish(payload({ title: 'bad' }), browserCookie);
      expect(response.statusCode).toBe(400);
      browserCookie ??= cookieFrom(response);
    }

    const limited = await publish(payload(), browserCookie);
    expect(limited.statusCode).toBe(429);
    expect(limited.headers['retry-after']).toBeDefined();
  });

  it('does not persist an event when the challenge is invalid or the verifier is unavailable', async () => {
    const first = await publish(payload());
    const browserCookie = cookieFrom(first);
    await expect(publish(payload(), browserCookie)).resolves.toMatchObject({ statusCode: 201 });
    const verify = vi.fn()
      .mockResolvedValueOnce(new Response(JSON.stringify({
        success: false,
        'error-codes': ['invalid-input-response'],
      }), { status: 200, headers: { 'content-type': 'application/json' } }))
      .mockRejectedValueOnce(new Error('Provider unavailable'));
    vi.stubGlobal('fetch', verify);

    const invalid = await publish(payload({ challengeToken: 'invalid-token' }), browserCookie);
    expect(invalid.statusCode).toBe(403);
    expect(invalid.json().error.code).toBe('CHALLENGE_INVALID');

    const unavailable = await publish(payload({ challengeToken: 'new-token' }), browserCookie);
    expect(unavailable.statusCode).toBe(503);
    expect(unavailable.json().error.code).toBe('TEMPORARILY_UNAVAILABLE');
    expect(unavailable.headers['retry-after']).toBe('30');
    expect(server.operationalMetrics.snapshot().turnstile_unavailable_total).toBe(1);
    await expect(pool.query('SELECT id FROM events')).resolves.toMatchObject({ rowCount: 2 });
  });

  it('returns a generic error after storage failure', async () => {
    await pool.query(`
      CREATE FUNCTION reject_event_insert() RETURNS trigger
      LANGUAGE plpgsql AS $$
      BEGIN
        RAISE EXCEPTION 'storage failure';
      END;
      $$
    `);
    await pool.query(`
      CREATE TRIGGER reject_event_insert
      BEFORE INSERT ON events
      FOR EACH ROW EXECUTE FUNCTION reject_event_insert()
    `);

    const response = await publish(payload());

    expect(response.statusCode).toBe(503);
    expect(response.json().error.code).toBe('TEMPORARILY_UNAVAILABLE');
    expect(response.body).not.toContain('INSERT INTO events');
    expect(response.body).not.toContain('relation');
    expect(response.body).not.toContain('storage failure');
  });
});
