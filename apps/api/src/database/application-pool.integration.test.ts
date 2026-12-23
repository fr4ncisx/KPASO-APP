import { randomUUID } from 'node:crypto';
import { Pool, type PoolClient } from 'pg';
import { afterEach, beforeEach, expect, it } from 'vitest';
import { applyMigrations } from './migrate.ts';
import { createApplicationPool } from './application-pool.ts';
import { buildServer } from '../server.ts';

let admin: Pool;
let pool: Pool;
let locker: PoolClient | undefined;
let server: ReturnType<typeof buildServer> | undefined;
let schema: string;

beforeEach(async () => {
  schema = `kpaso_deadline_${randomUUID().replaceAll('-', '')}`;
  admin = new Pool({ connectionTimeoutMillis: 5000 });
  await admin.query(`CREATE SCHEMA "${schema}"`);
  const migrationPool = new Pool({ options: `-c search_path=${schema},public` });
  try { await applyMigrations(migrationPool); } finally { await migrationPool.end(); }
  pool = createApplicationPool({ options: `-c search_path=${schema},public` });
});

afterEach(async () => {
  if (locker) { await locker.query('ROLLBACK'); locker.release(); locker = undefined; }
  await server?.close();
  server = undefined;
  await pool?.end();
  if (admin) { await admin.query(`DROP SCHEMA IF EXISTS "${schema}" CASCADE`); await admin.end(); }
});

it('rejects a blocked vote promptly without storing it or starving readiness', async () => {
  const id = randomUUID();
  await pool.query(`INSERT INTO events(id,title,category,location,locality_source_code,locality_name)
    VALUES($1,'SIMULACIÓN: voto bloqueado','traffic',ST_SetSRID(ST_MakePoint(-60.7,-31.633),4326),'820140','Laguna Paiva')`, [id]);
  locker = await admin.connect();
  await locker.query('BEGIN');
  await locker.query(`SELECT id FROM "${schema}".events WHERE id=$1 FOR UPDATE`, [id]);
  server = buildServer({ logger: false }, { publication: { pool, publicOrigin: 'http://127.0.0.1:5199' }, operations: { pool } });
  const started = performance.now();
  const response = await server.inject({ method: 'PUT', url: `/api/v1/events/${id}/vote`,
    headers: { origin: 'http://127.0.0.1:5199', 'content-type': 'application/json' }, payload: { value: 'up' } });
  expect(response.statusCode).toBe(503);
  expect(performance.now() - started).toBeLessThan(2500);
  expect((await server.inject('/api/ready')).statusCode).toBe(200);
  expect((await pool.query('SELECT count(*)::int AS total FROM event_votes')).rows[0].total).toBe(0);
});

it('cancels slow SQL and keeps the pool usable after the server-side timeout', async () => {
  expect((await pool.query('SHOW jit')).rows).toEqual([{ jit: 'off' }]);
  await expect(pool.query('SELECT pg_sleep(3)')).rejects.toMatchObject({ code: '57014' });
  expect((await pool.query('SELECT 1 AS ready')).rows).toEqual([{ ready: 1 }]);
});

it('discards an active transaction when the HTTP budget expires and rejects late database work', async () => {
  await pool.query('CREATE TABLE budget_fixture(id integer)');
  server = buildServer({ logger: false });
  let finish: () => void = () => {};
  const finished = new Promise<void>((resolve) => { finish = resolve; });
  let lateCheckoutRejected = false;
  server.get('/budget-fixture', async () => {
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      await client.query('INSERT INTO budget_fixture VALUES(1)');
      await client.query('SELECT pg_sleep(1.7)');
      await client.query('SELECT pg_sleep(1.7)');
      await client.query('COMMIT');
    } catch {
      try { await pool.query('SELECT 1'); } catch { lateCheckoutRejected = true; }
    } finally { client.release(); finish(); }
    return { late: true };
  });
  expect((await server.inject('/budget-fixture')).statusCode).toBe(503);
  await finished;
  expect(lateCheckoutRejected).toBe(true);
  expect((await pool.query('SELECT count(*)::int AS total FROM budget_fixture')).rows[0].total).toBe(0);
  expect((await pool.query('SELECT 1 AS ready')).rows).toEqual([{ ready: 1 }]);
});
