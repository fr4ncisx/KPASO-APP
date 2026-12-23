import { createHash, randomUUID } from 'node:crypto';
import { Pool } from 'pg';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { applyMigrations } from '../../database/migrate.ts';
import { buildServer } from '../../server.ts';

let admin: Pool;
let pool: Pool;
let server: ReturnType<typeof buildServer>;
let schema: string;

beforeEach(async () => {
  schema = `kpaso_votes_${randomUUID().replaceAll('-', '')}`;
  admin = new Pool({ connectionTimeoutMillis: 5_000 });
  await admin.query(`CREATE SCHEMA "${schema}"`);
  pool = new Pool({ connectionTimeoutMillis: 5_000, options: `-c search_path=${schema},public` });
  await applyMigrations(pool);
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

async function createEvent(createdAt?: string, hidden = false) {
  const id = randomUUID();
  await pool.query(`
    INSERT INTO events (
      id, title, description, category, location, locality_source_code, locality_name, created_at, is_hidden
    ) VALUES (
      $1, 'Corte de luz en la zona', 'Varias cuadras están sin suministro.', 'public_services',
      ST_SetSRID(ST_MakePoint(0, 0), 4326), '820140', 'Laguna Paiva',
      COALESCE($2::timestamptz, now()), $3
    )
  `, [id, createdAt ?? null, hidden]);
  return id;
}

function cookieFrom(response: { headers: { 'set-cookie'?: string | string[] | undefined } }) {
  const value = Array.isArray(response.headers['set-cookie'])
    ? response.headers['set-cookie'][0]
    : response.headers['set-cookie'];
  return value?.split(';')[0];
}

async function vote(eventId: string, value: unknown, cookie?: string, remoteAddress = '198.51.100.10', origin = 'https://kpaso.test') {
  return await server.inject({
    method: 'PUT',
    url: `/api/v1/events/${eventId}/vote`,
    headers: {
      origin,
      'content-type': 'application/json',
      ...(cookie ? { cookie } : {}),
    },
    payload: typeof value === 'string' ? value : JSON.stringify(value),
    remoteAddress,
  });
}

describe('event voting', () => {
  it('stores only a browser-token hash and emits a change after commit', async () => {
    const eventId = await createEvent();
    let notification: Promise<string> | undefined;
    server.eventBus.once('event.vote_summary_changed', (changedEventId: string) => {
      notification = pool.query<{ value: string }>(
        'SELECT value FROM event_votes WHERE event_id = $1',
        [changedEventId],
      ).then((result) => result.rows[0]?.value ?? '');
    });
    const response = await vote(eventId, { value: 'up' });
    const cookie = cookieFrom(response);
    const token = cookie?.split('=')[1];
    const stored = await pool.query<{ browser_hash: Buffer; value: string }>(
      'SELECT browser_hash, value FROM event_votes WHERE event_id = $1',
      [eventId],
    );

    expect(response.statusCode).toBe(200);
    expect(response.json()).toEqual({ value: 'up', summary: { up: 1, down: 0 } });
    expect(response.headers['set-cookie']).toContain('Path=/api/v1');
    expect(response.headers['set-cookie']).toContain('HttpOnly');
    expect(response.headers['set-cookie']).toContain('Secure');
    expect(response.headers['set-cookie']).toContain('SameSite=Lax');
    expect(response.headers['set-cookie']).toContain('Max-Age=1209600');
    expect(response.headers['set-cookie']).not.toContain('Domain=');
    expect(token).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(stored.rows).toHaveLength(1);
    expect(stored.rows[0]?.browser_hash).toEqual(createHash('sha256').update(token ?? '').digest());
    expect(stored.rows[0]?.value).toBe('up');
    await expect(notification).resolves.toBe('up');
  });

  it('repeats a selection without changing counts or emitting another signal', async () => {
    const eventId = await createEvent();
    let signalCount = 0;
    server.eventBus.on('event.vote_summary_changed', () => { signalCount += 1; });
    const first = await vote(eventId, { value: 'up' });
    const cookie = cookieFrom(first);
    const repeated = await vote(eventId, { value: 'up' }, cookie);

    expect(first.statusCode).toBe(200);
    expect(repeated.statusCode).toBe(200);
    expect(repeated.json()).toEqual({ value: 'up', summary: { up: 1, down: 0 } });
    expect(repeated.headers['set-cookie']).toBeUndefined();
    expect(signalCount).toBe(1);
    await expect(pool.query('SELECT event_id FROM event_votes WHERE event_id = $1', [eventId]))
      .resolves.toMatchObject({ rowCount: 1 });
  });

  it('replaces the previous selection and returns committed counts', async () => {
    const eventId = await createEvent();
    const first = await vote(eventId, { value: 'up' });
    const changed = await vote(eventId, { value: 'down' }, cookieFrom(first));

    expect(changed.statusCode).toBe(200);
    expect(changed.json()).toEqual({ value: 'down', summary: { up: 0, down: 1 } });
    await expect(pool.query<{ value: string }>('SELECT value FROM event_votes WHERE event_id = $1', [eventId]))
      .resolves.toMatchObject({ rows: [{ value: 'down' }], rowCount: 1 });
  });

  it('does not extend event retention and deletes votes with their event', async () => {
    const eventId = await createEvent();
    const original = await pool.query<{ created_at: Date }>('SELECT created_at FROM events WHERE id = $1', [eventId]);
    const first = await vote(eventId, { value: 'up' });
    await vote(eventId, { value: 'down' }, cookieFrom(first));
    const afterVote = await pool.query<{ created_at: Date }>('SELECT created_at FROM events WHERE id = $1', [eventId]);

    expect(afterVote.rows[0]?.created_at).toEqual(original.rows[0]?.created_at);
    await pool.query('DELETE FROM events WHERE id = $1', [eventId]);
    await expect(pool.query('SELECT event_id FROM event_votes WHERE event_id = $1', [eventId]))
      .resolves.toMatchObject({ rowCount: 0 });
  });

  it('counts first selections and applies the shared IP change ceiling across browsers', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    const eventId = await createEvent();
    const cookies: string[] = [];
    for (let index = 0; index < 30; index += 1) {
      const response = await vote(eventId, { value: 'up' }, undefined, '198.51.100.11');
      expect(response.statusCode).toBe(200);
      cookies.push(cookieFrom(response) ?? '');
    }

    const eventIds = await Promise.all(Array.from({ length: 9 }, () => createEvent()));
    let accepted = 0;
    for (let index = 0; index < 271; index += 1) {
      if (index % 80 === 0) vi.setSystemTime(Date.now() + 60001);
      const browser = Math.min(Math.floor(index / 9), 29);
      const response = await vote(eventIds[index % 9] ?? eventId, { value: index === 270 ? 'down' : 'up' }, cookies[browser], '198.51.100.11');
      if (index < 270) {
        expect(response.statusCode).toBe(200);
        accepted += 1;
      } else {
        expect(response.statusCode).toBe(429);
        expect(response.headers['retry-after']).toBeDefined();
      }
    }

    vi.useRealTimers();
    expect(accepted).toBe(270);
    const rows = await pool.query('SELECT event_id FROM event_votes WHERE event_id = ANY($1::uuid[])', [eventIds]);
    expect(rows.rowCount).toBeGreaterThan(0);
    expect(await pool.query('SELECT count(*) FROM event_votes')).toMatchObject({ rows: [{ count: '300' }] });
  });

  it('returns confirmed community counts when the fifth browser votes', async () => {
    const eventId = await createEvent();
    const values = ['up', 'down', 'up', 'up', 'down'] as const;
    let summary: unknown;
    for (const value of values) {
      const response = await vote(eventId, { value }, undefined, '198.51.100.12');
      expect(response.statusCode).toBe(200);
      summary = response.json().summary;
    }

    expect(summary).toEqual({ up: 3, down: 2 });
  });

  it('allows idempotent retries after the change quota is exhausted', async () => {
    const eventId = await createEvent();
    const first = await vote(eventId, { value: 'up' });
    const cookie = cookieFrom(first);
    for (let index = 0; index < 9; index += 1) {
      const response = await vote(eventId, { value: index % 2 === 0 ? 'down' : 'up' }, cookie);
      expect(response.statusCode).toBe(200);
    }

    const current = await pool.query<{ value: string }>('SELECT value FROM event_votes WHERE event_id = $1', [eventId]);
    const retry = await vote(eventId, { value: current.rows[0]?.value }, cookie);
    const blockedChange = await vote(eventId, { value: current.rows[0]?.value === 'up' ? 'down' : 'up' }, cookie);

    expect(retry.statusCode).toBe(200);
    expect(blockedChange.statusCode).toBe(429);
    expect(blockedChange.json().error.code).toBe('RATE_LIMITED');
    expect(await pool.query('SELECT value FROM event_votes WHERE event_id = $1', [eventId]))
      .toMatchObject({ rows: [{ value: current.rows[0]?.value }], rowCount: 1 });
  });

  it('applies the browser HTTP attempt ceiling to idempotent requests', async () => {
    const eventId = await createEvent();
    const first = await vote(eventId, { value: 'up' });
    const cookie = cookieFrom(first);
    for (let index = 0; index < 29; index += 1) {
      const response = await vote(eventId, { value: 'up' }, cookie);
      expect(response.statusCode).toBe(200);
    }

    const limited = await vote(eventId, { value: 'up' }, cookie);

    expect(limited.statusCode).toBe(429);
    expect(limited.json().error.code).toBe('RATE_LIMITED');
    expect(limited.headers['retry-after']).toBeDefined();
    await expect(pool.query('SELECT event_id FROM event_votes WHERE event_id = $1', [eventId]))
      .resolves.toMatchObject({ rowCount: 1 });
  });

  it('shares the HTTP attempt ceiling across browser tokens on one IP', async () => {
    const eventId = await createEvent();
    const cookies: string[] = [];
    for (let index = 0; index < 5; index += 1) {
      const response = await vote(eventId, { value: 'up' }, undefined, '198.51.100.13');
      expect(response.statusCode).toBe(200);
      cookies.push(cookieFrom(response) ?? '');
    }
    for (let index = 0; index < 115; index += 1) {
      const response = await vote(eventId, { value: 'up' }, cookies[index % 5], '198.51.100.13');
      expect(response.statusCode).toBe(200);
    }

    const limited = await vote(eventId, { value: 'up' }, cookies[0], '198.51.100.13');

    expect(limited.statusCode).toBe(429);
    expect(limited.json().error.code).toBe('RATE_LIMITED');
    expect(await pool.query('SELECT count(*) FROM event_votes WHERE event_id = $1', [eventId]))
      .toMatchObject({ rows: [{ count: '5' }] });
  });

  it('serializes concurrent changes into one current vote', async () => {
    const eventId = await createEvent();
    const first = await vote(eventId, { value: 'up' });
    const cookie = cookieFrom(first);
    const responses = await Promise.all([
      vote(eventId, { value: 'up' }, cookie),
      vote(eventId, { value: 'down' }, cookie),
    ]);
    const result = await pool.query<{ value: string }>(
      'SELECT value FROM event_votes WHERE event_id = $1',
      [eventId],
    );

    expect(responses.map(({ statusCode }) => statusCode)).toEqual([200, 200]);
    expect(result.rowCount).toBe(1);
    expect(['up', 'down']).toContain(result.rows[0]?.value);
    const counts = await pool.query<{ total: string }>(
      'SELECT count(*) AS total FROM event_votes WHERE event_id = $1',
      [eventId],
    );
    expect(counts.rows[0]?.total).toBe('1');
  });

  it.each([
    ['hidden', undefined, true],
    ['future', "now() + interval '1 second'", false],
    ['expired', "now() - interval '144 hours 1 second'", false],
  ])('does not accept %s events', async (name, createdAtExpression, hidden) => {
    const eventId = randomUUID();
    await pool.query(`
      INSERT INTO events (id, title, description, category, location, locality_source_code, locality_name, created_at, is_hidden)
      VALUES (
        $1, 'Corte de luz en la zona', 'Varias cuadras están sin suministro.', 'public_services',
        ST_SetSRID(ST_MakePoint(0, 0), 4326), '820140', 'Laguna Paiva',
        ${createdAtExpression ?? 'now()'}, $2
      )
    `, [eventId, hidden]);

    const response = await vote(eventId, { value: 'up' });

    expect(response.statusCode, name).toBe(404);
    expect(response.json().error.code).toBe('EVENT_NOT_VISIBLE');
    await expect(pool.query('SELECT event_id FROM event_votes WHERE event_id = $1', [eventId]))
      .resolves.toMatchObject({ rowCount: 0 });
  });

  it('rejects an invalid origin, body shape, value, and oversized payload', async () => {
    const eventId = await createEvent();
    const invalidOrigin = await vote(eventId, { value: 'up' }, undefined, '198.51.100.10', 'https://attacker.test');
    const invalidId = await vote('not-a-uuid', { value: 'up' });
    const extraProperty = await vote(eventId, { value: 'up', browserId: 'forged' });
    const invalidValue = await vote(eventId, { value: 'maybe' });
    const oversized = await vote(eventId, `{"value":"up","padding":"${'x'.repeat(128)}"}`);

    expect(invalidOrigin.statusCode).toBe(403);
    expect(invalidOrigin.json().error.code).toBe('INVALID_ORIGIN');
    expect(invalidId.statusCode).toBe(400);
    expect(extraProperty.statusCode).toBe(400);
    expect(invalidValue.statusCode).toBe(400);
    expect(oversized.statusCode).toBe(413);
    await expect(pool.query('SELECT event_id FROM event_votes')).resolves.toMatchObject({ rowCount: 0 });
  });
});
