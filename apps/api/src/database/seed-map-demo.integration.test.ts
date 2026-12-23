import { randomUUID } from 'node:crypto';
import { Pool } from 'pg';
import { afterEach, beforeEach, expect, it } from 'vitest';
import { applyMigrations } from './migrate.ts';
import { importCoverageDataset, loadCoverageDataset } from '../features/coverage-data/import.ts';
import { seedMapDemo } from './seed-map-demo.ts';

let admin: Pool;
let pool: Pool;
let schema: string;
beforeEach(async () => {
  schema = `kpaso_map_demo_${randomUUID().replaceAll('-', '')}`;
  admin = new Pool();
  await admin.query(`CREATE SCHEMA "${schema}"`);
  pool = new Pool({ options: `-c search_path=${schema},public` });
  await applyMigrations(pool);
  await importCoverageDataset(pool, await loadCoverageDataset());
});
afterEach(async () => {
  await pool?.end();
  if (admin) { await admin.query(`DROP SCHEMA IF EXISTS "${schema}" CASCADE`); await admin.end(); }
});

it('replaces only the marked simulation, covers nine localities and is repeatable', async () => {
  const realId = randomUUID();
  const demoId = randomUUID();
  await pool.query(`INSERT INTO events (id,title,description,category,location,locality_source_code,locality_name)
    VALUES ($1,'Aviso que debe conservarse','Contenido ajeno a la simulación.','other',ST_SetSRID(ST_MakePoint(-60.71,-31.65),4326),'820147','Santa Fe'),
    ($2,'SIMULACIÓN · Aviso anterior','KPASO-LOCAL-STRESS-200K-v1 | Registro simulado.','other',ST_SetSRID(ST_MakePoint(-60.71,-31.65),4326),'820147','Santa Fe')`, [realId, demoId]);
  await pool.query("INSERT INTO event_votes(event_id,browser_hash,value) VALUES($1,$2,'up')", [demoId, Buffer.alloc(32, 1)]);
  await seedMapDemo(pool, 1000);
  await seedMapDemo(pool, 1000);
  const result = await pool.query(`SELECT count(*)::integer AS total, count(DISTINCT locality_source_code)::integer AS localities,
    count(*) FILTER (WHERE NOT ST_Covers(c.geom,e.location))::integer AS outside
    FROM events e JOIN coverage_candidates c ON c.source_code=e.locality_source_code
    WHERE e.description LIKE 'KPASO-LOCAL-STRESS-500K-v2 |%'`);
  expect(result.rows[0]).toEqual({ total: 1000, localities: 9, outside: 0 });
  const flooding = await pool.query(`SELECT count(*)::integer AS count FROM events WHERE category='flooding'
    AND title='SIMULACIÓN · Agua acumulada en la calle' AND description LIKE 'KPASO-LOCAL-STRESS-500K-v2 |%'`);
  expect(flooding.rows[0].count).toBe(125);
  expect((await pool.query('SELECT id FROM events WHERE id IN ($1,$2)', [realId, demoId])).rowCount).toBe(2);
  expect((await pool.query('SELECT count(*)::integer AS count FROM events')).rows[0].count).toBe(1001);
  expect((await pool.query('SELECT count(*)::integer AS count FROM event_votes WHERE event_id=$1', [demoId])).rows[0].count).toBe(1);
  const uniqueCoverage = await pool.query(`SELECT count(*)::integer AS count FROM events e
    WHERE e.description LIKE 'KPASO-LOCAL-STRESS-500K-v2 |%' AND
    (SELECT count(*) FROM coverage_candidates c WHERE ST_Covers(c.geom,e.location)) = 1`);
  expect(uniqueCoverage.rows[0].count).toBe(1000);
  expect((await pool.query('SELECT description FROM events WHERE id=$1', [realId])).rows[0].description).toBe('Contenido ajeno a la simulación.');
}, 30000);
