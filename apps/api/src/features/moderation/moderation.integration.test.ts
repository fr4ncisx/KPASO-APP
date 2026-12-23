import { createAccessToken } from './access-token.ts';
import { randomBytes, randomUUID } from 'node:crypto';
import { Pool } from 'pg';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { applyMigrations } from '../../database/migrate.ts';
import { importCoverageDataset, loadCoverageDataset } from '../coverage-data/import.ts';
import { buildServer } from '../../server.ts';
import { readModeratorAuthConfig } from './auth-config.ts';
import { ModeratorAuthRepository } from './auth-repository.ts';
import { hashSessionToken } from './session-token.ts';

let admin: Pool;
let pool: Pool;
let server: ReturnType<typeof buildServer>;
let schema: string;
let config: NonNullable<ReturnType<typeof readModeratorAuthConfig>>;
let location: { longitude: number; latitude: number };

const publicOrigin = 'https://kpaso.test';
const moderationOrigin = 'https://moderation.kpaso.test';

beforeEach(async () => {
  schema = `kpaso_moderation_${randomUUID().replaceAll('-', '')}`;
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
  config = readModeratorAuthConfig({
    OIDC_ISSUER: 'https://accounts.google.com',
    OIDC_CLIENT_ID: 'kpaso-moderation',
    OIDC_CLIENT_SECRET: 'synthetic-integration-secret',
    AUTH_SIGNING_KEY: 'synthetic-signing-key-with-at-least-32-bytes',
    MODERATION_ORIGIN: moderationOrigin,
    OIDC_REDIRECT_URI: `${moderationOrigin}/api/v1/admin/auth/callback`,
    OIDC_POST_LOGOUT_REDIRECT_URI: `${moderationOrigin}/`,
    NODE_ENV: 'production',
  })!;
  server = buildServer({ logger: false }, {
    moderatorAuth: { config, pool },
    publication: { pool, publicOrigin },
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

async function createEvent() {
  const id = randomUUID();
  await pool.query(`
    INSERT INTO events (id, title, description, category, location, locality_source_code, locality_name)
    VALUES ($1, 'Corte de luz en la zona', 'Varias cuadras están sin suministro.', 'public_services',
      ST_SetSRID(ST_MakePoint($2, $3), 4326), '820140', 'Laguna Paiva')
  `, [id, location.longitude, location.latitude]);
  return id;
}

async function createModerator(role: 'moderator' | 'admin' = 'moderator') {
  const issuer = config.issuer;
  const subject = `${role}-${randomUUID()}`;
  await pool.query(`
    INSERT INTO moderator_allowlist (issuer, subject, role, active, approved_at)
    VALUES ($1, $2, $3, true, statement_timestamp())
  `, [issuer, subject, role]);
  const token = randomBytes(32);
  await new ModeratorAuthRepository(pool).createSession(hashSessionToken(token), issuer, subject);
  return { cookie: `${config.sessionCookieName}=${await createAccessToken(hashSessionToken(token), config.signingKey, config.moderationOrigin)}`, issuer, subject };
}

async function moderate(eventId: string, body: unknown, cookie?: string, origin = moderationOrigin) {
  return await server.inject({
    method: 'POST',
    url: `/api/v1/admin/events/${eventId}/moderation`,
    headers: {
      host: new URL(moderationOrigin).host,
      origin,
      'content-type': 'application/json',
      ...(cookie ? { cookie } : {}),
    },
    payload: JSON.stringify(body),
  });
}

async function getReports(query = '', cookie?: string) {
  return await server.inject({
    url: `/api/v1/admin/queue${query}`,
    headers: { host: new URL(moderationOrigin).host, ...(cookie ? { cookie } : {}) },
  });
}

describe('moderation review queue', () => {
  it('rejects invalid severity, revoked permissions and expired events and rolls back a failed audit', async () => {
    const eventId = await createEvent();
    let moderator = await createModerator();
    await pool.query("UPDATE events SET severity='high',severity_source='ai' WHERE id=$1", [eventId]);
    const request = (severity = 'caution') => server.inject({
      method: 'POST', url: `/api/v1/admin/events/${eventId}/severity`,
      headers: { host: new URL(moderationOrigin).host, origin: moderationOrigin, cookie: moderator.cookie },
      payload: { severity, reasonCode: 'classification_error' },
    });
    expect((await request('safe')).statusCode).toBe(400);
    await pool.query('UPDATE moderator_allowlist SET active=false WHERE issuer=$1 AND subject=$2', [moderator.issuer,moderator.subject]);
    expect((await request()).statusCode).toBe(401);
    await pool.query('UPDATE moderator_allowlist SET active=true WHERE issuer=$1 AND subject=$2', [moderator.issuer,moderator.subject]);
    moderator = await createModerator();
    await pool.query("UPDATE events SET created_at=clock_timestamp()-interval '15 days' WHERE id=$1", [eventId]);
    expect((await request()).statusCode).toBe(404);
    await pool.query('UPDATE events SET created_at=clock_timestamp() WHERE id=$1', [eventId]);
    await pool.query("CREATE FUNCTION reject_severity_audit() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'synthetic audit failure'; END $$");
    await pool.query('CREATE TRIGGER reject_severity_audit BEFORE INSERT ON event_severity_audit FOR EACH ROW EXECUTE FUNCTION reject_severity_audit()');
    expect((await request()).statusCode).toBe(503);
    const event = await pool.query('SELECT severity,severity_source FROM events WHERE id=$1',[eventId]);
    expect(event.rows).toEqual([{ severity: 'high', severity_source: 'ai' }]);
    expect((await pool.query('SELECT id FROM event_severity_audit WHERE event_id=$1',[eventId])).rowCount).toBe(0);
  });

  it('corrects AI severity atomically, rejects public or unauthorized changes and does not duplicate audit entries', async () => {
    const eventId = await createEvent();
    await pool.query("UPDATE events SET severity='critical', severity_source='ai' WHERE id=$1", [eventId]);
    const moderator = await createModerator();
    const notifications: string[] = [];
    server.eventBus.on('event.moderation_changed', (id: string) => notifications.push(id));
    const publicQuery = await server.inject({ url: '/api/v1/events', headers: { host: 'kpaso.test' } });
    const cookieHeader = publicQuery.headers['set-cookie'];
    const publicCookie = (Array.isArray(cookieHeader) ? cookieHeader[0] : cookieHeader)?.split(';')[0] ?? '';
    await server.inject({ url: '/api/v1/events', headers: { host: 'kpaso.test', cookie: publicCookie } });
    const change = (cookie?: string, origin = moderationOrigin) => server.inject({
      method: 'POST', url: `/api/v1/admin/events/${eventId}/severity`,
      headers: { host: new URL(moderationOrigin).host, origin, ...(cookie ? { cookie } : {}) },
      payload: { severity: 'caution', reasonCode: 'classification_error' },
    });
    expect((await change()).statusCode).toBe(401);
    expect((await change(moderator.cookie, publicOrigin)).statusCode).toBe(403);
    const queued = await getReports('', moderator.cookie);
    expect(queued.json().items.some((item: { eventId: string }) => item.eventId === eventId)).toBe(true);
    const response = await change(moderator.cookie);
    expect(response.statusCode).toBe(200);
    expect(response.json()).toMatchObject({ eventId, severity: 'caution', severitySource: 'moderator', changed: true });
    expect((await change(moderator.cookie)).json()).toMatchObject({ changed: false });
    const repeated = await Promise.all(Array.from({ length: 4 }, () => change(moderator.cookie)));
    expect(repeated.every((entry) => entry.statusCode === 200 && entry.json().changed === false)).toBe(true);
    const audit = await pool.query('SELECT from_severity,to_severity,reason_code FROM event_severity_audit WHERE event_id=$1', [eventId]);
    expect(audit.rows).toEqual([{ from_severity: 'critical', to_severity: 'caution', reason_code: 'classification_error' }]);
    expect(notifications).toEqual([eventId]);
    const refreshed = await server.inject({ url: '/api/v1/events', headers: { host: 'kpaso.test', cookie: publicCookie } });
    expect(refreshed.json().items.find((item: { id: string }) => item.id === eventId)).toMatchObject({ severity: 'caution', severitySource: 'moderator' });
  });
  it('returns the specific flooding category in the authorized report queue', async () => {
    const eventId = await createEvent();
    await pool.query("UPDATE events SET category='flooding', title='Agua acumulada en la calle' WHERE id=$1", [eventId]);
    await pool.query("INSERT INTO event_reports(event_id,browser_hash,reason) VALUES($1,$2,'duplicate')", [eventId, randomBytes(32)]);
    const moderator = await createModerator();
    const response = await getReports('', moderator.cookie);
    expect(response.statusCode).toBe(200);
    expect(response.json().items[0]).toMatchObject({ eventId, category: 'flooding', title: 'Agua acumulada en la calle' });
    expect(response.json().items[0]).toMatchObject({ priority: 'review', localSignals: [], geminiSignals: [] });
    expect(response.json().items[0]).not.toHaveProperty('location');
  });
  it('queues local and Gemini signals without a community report or automatic visibility change', async () => {
    const eventId = await createEvent();
    await pool.query(`
      INSERT INTO event_moderation_analysis (event_id, status, local_signals, gemini_signals)
      VALUES ($1, 'completed', ARRAY['personal_data']::text[], ARRAY['threat']::text[])
    `, [eventId]);
    const moderator = await createModerator();

    const response = await getReports('', moderator.cookie);
    const state = await pool.query<{ is_hidden: boolean }>('SELECT is_hidden FROM events WHERE id = $1', [eventId]);
    const audit = await pool.query('SELECT id FROM event_moderation_audit WHERE event_id = $1', [eventId]);

    expect(response.statusCode).toBe(200);
    expect(response.json().items[0]).toMatchObject({
      eventId,
      priority: 'urgent',
      localSignals: ['personal_data'],
      geminiSignals: ['threat'],
      reports: { total: 0, reasons: { duplicate: 0, misleading: 0, inappropriate: 0, personal_data: 0 } },
    });
    expect(response.json().items[0]).not.toHaveProperty('score');
    expect(response.json().items[0]).not.toHaveProperty('prompt');
    expect(response.json().items[0]).not.toHaveProperty('modelResponse');
    expect(state.rows[0]?.is_hidden).toBe(false);
    expect(audit.rowCount).toBe(0);
  });
  it('excludes the synthetic map dataset from the review queue', async () => {
    const eventId = await createEvent();
    await pool.query("UPDATE events SET title = 'SIMULACIÓN · Aviso de prueba' WHERE id = $1", [eventId]);
    await pool.query("INSERT INTO event_reports(event_id,browser_hash,reason) VALUES($1,$2,'duplicate')", [eventId, randomBytes(32)]);
    await pool.query(`
      INSERT INTO event_moderation_analysis (event_id, status, local_signals)
      VALUES ($1, 'completed', ARRAY['personal_data']::text[])
    `, [eventId]);
    const moderator = await createModerator();

    const response = await getReports('', moderator.cookie);

    expect(response.statusCode).toBe(200);
    expect(response.json().items).toEqual([]);
  });
  it('requires an active allowlisted session and returns private report summaries', async () => {
    const eventId = await createEvent();
    const expiredEventId = await createEvent();
    await pool.query(`
      INSERT INTO event_reports (event_id, browser_hash, reason)
      VALUES ($1, $2, 'duplicate'), ($1, $3, 'personal_data'), ($4, $5, 'duplicate')
    `, [eventId, randomBytes(32), randomBytes(32), expiredEventId, randomBytes(32)]);
    await pool.query("UPDATE events SET created_at = now() - interval '15 days' WHERE id = $1", [expiredEventId]);
    const anonymous = await getReports();
    const moderator = await createModerator('moderator');
    const authorized = await getReports('', moderator.cookie);
    const adminUser = await createModerator('admin');
    const authorizedAdmin = await getReports('', adminUser.cookie);
    const inactive = await createModerator('admin');
    await pool.query('UPDATE moderator_allowlist SET active = false WHERE subject = $1', [inactive.subject]);
    const revoked = await getReports('', inactive.cookie);

    expect(anonymous.statusCode).toBe(401);
    expect(revoked.statusCode).toBe(401);
    expect(authorized.statusCode).toBe(200);
    expect(authorizedAdmin.statusCode).toBe(200);
    expect(authorized.json().items.map((item: { eventId: string }) => item.eventId)).toEqual([eventId]);
    expect(authorized.headers['cache-control']).toBe('no-store');
    expect(authorized.json()).toMatchObject({
      items: [{
        eventId,
        title: 'Corte de luz en la zona',
        locality: 'Laguna Paiva',
        hidden: false,
        publicExpired: false,
        priority: 'urgent',
        localSignals: [],
        geminiSignals: [],
        reports: {
          total: 2,
          reasons: { duplicate: 1, misleading: 0, inappropriate: 0, personal_data: 1 },
        },
      }],
      nextCursor: null,
    });
    expect(JSON.stringify(authorized.json())).not.toContain('browser_hash');
    expect(JSON.stringify(authorized.json())).not.toContain('location');
  });

  it('orders urgent signals before older reports and validates cursors', async () => {
    const older = await createEvent();
    const newer = await createEvent();
    await pool.query("UPDATE events SET created_at = now() - interval '6 days', is_hidden = true WHERE id = $1", [older]);
    await pool.query("UPDATE events SET created_at = now() - interval '3 days' WHERE id = $1", [newer]);
    await pool.query(`
      INSERT INTO event_reports (event_id, browser_hash, reason)
      VALUES ($1, $2, 'duplicate'), ($3, $4, 'personal_data')
    `, [older, randomBytes(32), newer, randomBytes(32)]);
    const moderator = await createModerator();
    const first = await getReports('?limit=1', moderator.cookie);
    const second = await getReports(`?limit=1&cursor=${first.json().nextCursor}`, moderator.cookie);
    const invalid = await getReports('?cursor=invalid', moderator.cookie);

    expect(first.json().items).toHaveLength(1);
    expect(first.json().items[0]).toMatchObject({ eventId: newer, hidden: false, publicExpired: false, priority: 'urgent' });
    expect(first.json().nextCursor).toEqual(expect.any(String));
    expect(second.json().items).toHaveLength(1);
    expect(second.json().items[0]).toMatchObject({ eventId: older, hidden: true, publicExpired: true, priority: 'review' });
    expect(second.json().nextCursor).toBeNull();
    expect(invalid.statusCode).toBe(400);
  });
});

describe('moderation decisions', () => {
  it('requires an active allowlisted session and the configured origin', async () => {
    const eventId = await createEvent();
    const anonymous = await moderate(eventId, { action: 'hide', reasonCode: 'personal_data' });
    const moderator = await createModerator();
    const crossOrigin = await moderate(eventId, { action: 'hide', reasonCode: 'personal_data' }, moderator.cookie, 'https://attacker.test');
    const inactive = await createModerator();
    await pool.query('UPDATE moderator_allowlist SET active = false WHERE subject = $1', [inactive.subject]);
    const revoked = await moderate(eventId, { action: 'hide', reasonCode: 'personal_data' }, inactive.cookie);

    expect(anonymous.statusCode).toBe(401);
    expect(crossOrigin.statusCode).toBe(403);
    expect(revoked.statusCode).toBe(401);
    await expect(pool.query<{ is_hidden: boolean }>('SELECT is_hidden FROM events WHERE id = $1', [eventId]))
      .resolves.toMatchObject({ rows: [{ is_hidden: false }] });
  });

  it('lets both allowed roles hide and restore, recording only the state transition metadata', async () => {
    const eventId = await createEvent();
    const moderator = await createModerator('moderator');
    const adminUser = await createModerator('admin');
    const notifications: Promise<boolean>[] = [];
    server.eventBus.on('event.moderation_changed', (changedEventId: string) => {
      notifications.push(pool.query<{ is_hidden: boolean }>(
        'SELECT is_hidden FROM events WHERE id = $1',
        [changedEventId],
      ).then((result) => result.rows[0]?.is_hidden ?? false));
    });
    const session = await server.inject({
      url: '/api/v1/admin/auth/session',
      headers: { host: new URL(moderationOrigin).host, cookie: moderator.cookie },
    });
    const hidden = await moderate(eventId, { action: 'hide', reasonCode: 'personal_data' }, moderator.cookie);
    const publicWhileHidden = await server.inject('/api/v1/events');
    const restored = await moderate(eventId, { action: 'restore', reasonCode: 'mistaken_hide' }, adminUser.cookie);
    const publicAfterRestore = await server.inject('/api/v1/events');
    const audit = await pool.query<{
      actor_issuer: string;
      actor_subject: string;
      actor_role: string;
      from_hidden: boolean;
      to_hidden: boolean;
      reason_code: string;
      acted_at: Date;
    }>(`
      SELECT actor_issuer, actor_subject, actor_role, from_hidden, to_hidden, reason_code, acted_at
      FROM event_moderation_audit WHERE event_id = $1 ORDER BY id
    `, [eventId]);

    expect(session.statusCode).toBe(200);
    expect(hidden.json()).toEqual({ eventId, action: 'hide', hidden: true, changed: true });
    expect(hidden.statusCode).toBe(200);
    expect(hidden.headers['cache-control']).toBe('no-store');
    expect(publicWhileHidden.json().items.map((item: { id: string }) => item.id)).not.toContain(eventId);
    expect(restored.statusCode).toBe(200);
    expect(restored.json()).toEqual({ eventId, action: 'restore', hidden: false, changed: true });
    expect(publicAfterRestore.json().items.map((item: { id: string }) => item.id)).toContain(eventId);
    await expect(Promise.all(notifications)).resolves.toEqual([true, false]);
    expect(audit.rows).toEqual([
      {
        actor_issuer: moderator.issuer,
        actor_subject: moderator.subject,
        actor_role: 'moderator',
        from_hidden: false,
        to_hidden: true,
        reason_code: 'personal_data',
        acted_at: expect.any(Date),
      },
      {
        actor_issuer: adminUser.issuer,
        actor_subject: adminUser.subject,
        actor_role: 'admin',
        from_hidden: true,
        to_hidden: false,
        reason_code: 'mistaken_hide',
        acted_at: expect.any(Date),
      },
    ]);
  });

  it('does not duplicate audit entries for repeated state requests', async () => {
    const eventId = await createEvent();
    const moderator = await createModerator();
    let signalCount = 0;
    server.eventBus.on('event.moderation_changed', () => { signalCount += 1; });
    const first = await moderate(eventId, { action: 'hide', reasonCode: 'duplicate' }, moderator.cookie);
    const retry = await moderate(eventId, { action: 'hide', reasonCode: 'duplicate' }, moderator.cookie);
    const audit = await pool.query('SELECT id FROM event_moderation_audit WHERE event_id = $1', [eventId]);

    expect(first.json().changed).toBe(true);
    expect(retry.statusCode).toBe(200);
    expect(retry.json()).toEqual({ eventId, action: 'hide', hidden: true, changed: false });
    expect(audit.rowCount).toBe(1);
    expect(signalCount).toBe(1);
  });

  it('serializes concurrent moderation requests into one state transition', async () => {
    const eventId = await createEvent();
    const moderator = await createModerator();
    const results = await Promise.all([
      moderate(eventId, { action: 'hide', reasonCode: 'misleading' }, moderator.cookie),
      moderate(eventId, { action: 'hide', reasonCode: 'misleading' }, moderator.cookie),
    ]);
    const audit = await pool.query('SELECT id FROM event_moderation_audit WHERE event_id = $1', [eventId]);

    expect(results.map((result) => result.statusCode)).toEqual([200, 200]);
    expect(results.map((result) => result.json().changed).sort()).toEqual([false, true]);
    expect(audit.rowCount).toBe(1);
  });

  it('rejects invalid action and reason pairs without changing the event', async () => {
    const eventId = await createEvent();
    const moderator = await createModerator();
    const invalid = await moderate(eventId, { action: 'hide', reasonCode: 'mistaken_hide' }, moderator.cookie);

    expect(invalid.statusCode).toBe(400);
    await expect(pool.query<{ is_hidden: boolean }>('SELECT is_hidden FROM events WHERE id = $1', [eventId]))
      .resolves.toMatchObject({ rows: [{ is_hidden: false }] });
  });

  it('rolls back the visibility change if audit persistence fails', async () => {
    const eventId = await createEvent();
    const moderator = await createModerator();
    let signalCount = 0;
    server.eventBus.on('event.moderation_changed', () => { signalCount += 1; });
    await pool.query(`
      CREATE FUNCTION reject_moderation_audit() RETURNS trigger LANGUAGE plpgsql AS $$
      BEGIN
        RAISE EXCEPTION 'synthetic audit failure';
      END;
      $$
    `);
    await pool.query(`
      CREATE TRIGGER reject_moderation_audit BEFORE INSERT ON event_moderation_audit
      FOR EACH ROW EXECUTE FUNCTION reject_moderation_audit()
    `);
    const result = await moderate(eventId, { action: 'hide', reasonCode: 'inappropriate' }, moderator.cookie);
    const event = await pool.query<{ is_hidden: boolean }>('SELECT is_hidden FROM events WHERE id = $1', [eventId]);

    expect(result.statusCode).toBe(503);
    expect(event.rows[0]?.is_hidden).toBe(false);
    expect(signalCount).toBe(0);
  });

  it('deletes audit rows with their event', async () => {
    const eventId = await createEvent();
    const moderator = await createModerator();
    await moderate(eventId, { action: 'hide', reasonCode: 'duplicate' }, moderator.cookie);

    await pool.query('DELETE FROM events WHERE id = $1', [eventId]);

    await expect(pool.query('SELECT id FROM event_moderation_audit WHERE event_id = $1', [eventId]))
      .resolves.toMatchObject({ rowCount: 0 });
  });

  it('rejects moderation after the event retention window', async () => {
    const eventId = await createEvent();
    const moderator = await createModerator();
    await pool.query("UPDATE events SET created_at = statement_timestamp() - interval '14 days' WHERE id = $1", [eventId]);

    const result = await moderate(eventId, { action: 'hide', reasonCode: 'duplicate' }, moderator.cookie);
    const event = await pool.query<{ is_hidden: boolean }>('SELECT is_hidden FROM events WHERE id = $1', [eventId]);
    const audit = await pool.query('SELECT id FROM event_moderation_audit WHERE event_id = $1', [eventId]);

    expect(result.statusCode).toBe(404);
    expect(event.rows[0]?.is_hidden).toBe(false);
    expect(audit.rowCount).toBe(0);
  });
});
