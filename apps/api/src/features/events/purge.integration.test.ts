import { randomUUID } from 'node:crypto';
import { Pool } from 'pg';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { applyMigrations } from '../../database/migrate.ts';
import { purgeExpiredEvents } from './purge.ts';

let admin: Pool;
let pool: Pool;
let schema: string;

beforeEach(async () => {
  schema = `kpaso_event_purge_${randomUUID().replaceAll('-', '')}`;
  admin = new Pool({ connectionTimeoutMillis: 5_000 });
  await admin.query(`CREATE SCHEMA "${schema}"`);
  pool = new Pool({ connectionTimeoutMillis: 5_000, options: `-c search_path=${schema},public` });
  await applyMigrations(pool);
});

afterEach(async () => {
  await pool?.end();
  if (admin) {
    await admin.query(`DROP SCHEMA IF EXISTS "${schema}" CASCADE`);
    await admin.end();
  }
});

async function createEvent(age: string) {
  const id = randomUUID();
  await pool.query(`
    INSERT INTO events (
      id, title, description, category, location, locality_source_code, locality_name, created_at
    ) VALUES (
      $1, 'Corte de luz en la zona', 'Varias cuadras están sin suministro.', 'public_services',
      ST_SetSRID(ST_MakePoint(-60.7, -31.6), 4326), '820140', 'Laguna Paiva',
      statement_timestamp() - $2::interval
    )
  `, [id, age]);
  return id;
}

describe('event retention purge integration', () => {
  it('purges events at the 14-day cutoff and cascades all associated records', async () => {
    const recentId = await createEvent('13 days 23 hours 59 minutes 59 seconds');
    const expiredId = await createEvent('14 days 1 second');
    await pool.query('UPDATE events SET created_at = statement_timestamp() - interval \'14 days\' WHERE id = $1', [expiredId]);
    await pool.query("INSERT INTO event_votes (event_id, browser_hash, value) VALUES ($1, $2, 'up')", [expiredId, Buffer.alloc(32, 1)]);
    await pool.query("INSERT INTO event_reports (event_id, browser_hash, reason) VALUES ($1, $2, 'duplicate')", [expiredId, Buffer.alloc(32, 2)]);
    await pool.query(`INSERT INTO event_moderation_audit (
        event_id, actor_issuer, actor_subject, actor_role, from_hidden, to_hidden, reason_code
      ) VALUES ($1, 'issuer', 'subject', 'moderator', false, true, 'inappropriate')`, [expiredId]);
    await pool.query(`
      INSERT INTO event_moderation_analysis (event_id, local_signals)
      VALUES ($1, ARRAY['personal_data']::text[])
    `, [expiredId]);

    await pool.query("INSERT INTO event_severity_audit(event_id,actor_issuer,actor_subject,actor_role,from_severity,to_severity,reason_code) VALUES($1,'issuer','subject','moderator','high','caution','classification_error')",[expiredId]);
    await pool.query('INSERT INTO publication_requests(key,request_hash,response,event_id) VALUES($1,$2,$3,$4)', [randomUUID(), 'a'.repeat(64), JSON.stringify({ event: { id: expiredId } }), expiredId]);
    await expect(purgeExpiredEvents(pool)).resolves.toBe(1);
    await expect(pool.query('SELECT event_id FROM event_severity_audit WHERE event_id=$1',[expiredId])).resolves.toMatchObject({ rowCount: 0 });
    await expect(pool.query('SELECT key FROM publication_requests WHERE event_id=$1', [expiredId])).resolves.toMatchObject({ rowCount: 0 });
    await expect(pool.query('SELECT id FROM events WHERE id = $1', [recentId])).resolves.toMatchObject({ rowCount: 1 });
    await expect(pool.query('SELECT id FROM events WHERE id = $1', [expiredId])).resolves.toMatchObject({ rowCount: 0 });
    await expect(pool.query('SELECT event_id FROM event_votes WHERE event_id = $1', [expiredId])).resolves.toMatchObject({ rowCount: 0 });
    await expect(pool.query('SELECT event_id FROM event_reports WHERE event_id = $1', [expiredId])).resolves.toMatchObject({ rowCount: 0 });
    await expect(pool.query('SELECT event_id FROM event_moderation_audit WHERE event_id = $1', [expiredId]))
      .resolves.toMatchObject({ rowCount: 0 });
    await expect(pool.query('SELECT event_id FROM event_moderation_analysis WHERE event_id = $1', [expiredId]))
      .resolves.toMatchObject({ rowCount: 0 });
    await expect(purgeExpiredEvents(pool)).resolves.toBe(0);
  });

  it('removes more than one batch in a complete pass', async () => {
    await pool.query(`
      INSERT INTO events (
        id, title, description, category, location, locality_source_code, locality_name, created_at
      )
      SELECT gen_random_uuid(), 'Aviso de prueba', 'Evento interno de prueba.', 'other',
        ST_SetSRID(ST_MakePoint(-60.7, -31.6), 4326), '820140', 'Laguna Paiva',
        statement_timestamp() - interval '15 days'
      FROM generate_series(1, 501)
    `);

    await expect(purgeExpiredEvents(pool)).resolves.toBe(501);
    await expect(pool.query('SELECT count(*)::integer AS count FROM events')).resolves.toMatchObject({
      rows: [{ count: 0 }],
    });
  });
});
