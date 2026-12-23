import { randomUUID } from 'node:crypto';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Pool } from 'pg';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { applyMigrations } from './migrate.ts';

let admin: Pool;
let pool: Pool;
let schema: string;
let directory: string;

beforeEach(async () => {
  schema = `kpaso_test_${randomUUID().replaceAll('-', '')}`;
  directory = await mkdtemp(join(tmpdir(), 'kpaso-migrations-'));
  admin = new Pool({ connectionTimeoutMillis: 5_000 });
  await admin.query(`CREATE SCHEMA "${schema}"`);
  pool = new Pool({
    connectionTimeoutMillis: 5_000,
    options: `-c search_path=${schema},public`,
  });
});

afterEach(async () => {
  await pool?.end();
  if (admin) {
    await admin.query(`DROP SCHEMA IF EXISTS "${schema}" CASCADE`);
    await admin.end();
  }
  if (directory) await rm(directory, { recursive: true });
});

describe('SQL migrations against PostGIS', () => {
  it('stores only typed moderation analysis and deletes it with the event', async () => {
    await applyMigrations(pool);
    const eventId = randomUUID();
    await pool.query(`
      INSERT INTO events (id, title, description, category, location, locality_source_code, locality_name)
      VALUES ($1, 'Corte de luz en el barrio', NULL, 'public_services',
        ST_SetSRID(ST_MakePoint(-60.7, -31.6), 4326), '820140', 'Laguna Paiva')
    `, [eventId]);

    await pool.query(`
      INSERT INTO event_moderation_analysis (event_id, consent_at, consent_policy_version, local_signals)
      VALUES ($1, statement_timestamp(), '2026-10-25-v1', ARRAY['personal_data']::text[])
    `, [eventId]);
    await expect(pool.query(`
      INSERT INTO event_moderation_analysis (event_id, local_signals)
      VALUES ($1, ARRAY['duplicate']::text[])
    `, [randomUUID()])).rejects.toMatchObject({ code: '23503' });
    await expect(pool.query(`
      UPDATE event_moderation_analysis SET gemini_signals = ARRAY['misleading']::text[] WHERE event_id = $1
    `, [eventId])).rejects.toMatchObject({ code: '23514' });
    await pool.query('DELETE FROM events WHERE id = $1', [eventId]);

    await expect(pool.query('SELECT event_id FROM event_moderation_analysis WHERE event_id = $1', [eventId]))
      .resolves.toMatchObject({ rowCount: 0 });
  });

  it('creates constrained moderation allowlist, session, and short-lived login storage', async () => {
    await applyMigrations(pool);

    await pool.query(`
      INSERT INTO moderator_allowlist (issuer, subject, role, active, approved_at)
      VALUES ('https://identity.test/realms/kpaso', 'fixture-subject', 'moderator', true, now())
    `);
    await expect(pool.query(`
      INSERT INTO admin_sessions (token_hash, issuer, subject, absolute_expires_at)
      VALUES ($1, 'https://identity.test/realms/kpaso', 'fixture-subject', now() + interval '7 hours')
    `, [Buffer.alloc(32)])).resolves.toMatchObject({ rowCount: 1 });
    await expect(pool.query(`
      INSERT INTO admin_sessions (token_hash, issuer, subject, absolute_expires_at)
      VALUES ($1, 'https://identity.test/realms/kpaso', 'fixture-subject', now() + interval '9 hours')
    `, [Buffer.alloc(32, 1)])).rejects.toMatchObject({ code: '23514' });
    await expect(pool.query(`
      INSERT INTO admin_login_transactions (state_hash, browser_binding_hash, nonce, code_verifier, expires_at)
      VALUES ($1, $2, 'fixture-nonce', 'fixture-verifier', now() + interval '6 minutes')
    `, [Buffer.alloc(32), Buffer.alloc(32, 1)])).rejects.toMatchObject({ code: '23514' });
    await expect(pool.query(`
      INSERT INTO moderator_allowlist (issuer, subject, role, active)
      VALUES ('https://identity.test/realms/kpaso', 'unverified-subject', 'moderator', true)
    `)).rejects.toMatchObject({ code: '23502' });

    await pool.query(`
      UPDATE moderator_allowlist SET active = false
      WHERE issuer = 'https://identity.test/realms/kpaso' AND subject = 'fixture-subject'
    `);
    await expect(pool.query('SELECT token_hash FROM admin_sessions')).resolves.toMatchObject({ rowCount: 0 });

    const columns = await pool.query<{ table_name: string; column_name: string }>(`
      SELECT table_name, column_name FROM information_schema.columns
      WHERE table_schema = current_schema() AND table_name IN ('admin_sessions', 'admin_login_transactions')
    `);
    expect(columns.rows.some(({ column_name }) => column_name === 'access_token')).toBe(false);
    expect(columns.rows.some(({ column_name }) => column_name === 'refresh_token')).toBe(false);
  });

  it('applies a migration once and retains its version', async () => {
    await writeFile(join(directory, '001_create_sample.sql'), 'CREATE TABLE sample (id integer PRIMARY KEY);');

    expect(await applyMigrations(pool, directory)).toEqual(['001_create_sample.sql']);
    expect(await applyMigrations(pool, directory)).toEqual([]);
    const result = await pool.query('SELECT name FROM schema_migrations');
    expect(result.rows).toEqual([{ name: '001_create_sample.sql' }]);
    const extension = await pool.query<{ version: string }>('SELECT postgis_version() AS version');
    expect(extension.rows[0]?.version).toMatch(/^3\./);
  });

  it('rolls back the entire batch when a migration fails', async () => {
    await writeFile(join(directory, '001_create_sample.sql'), 'CREATE TABLE sample (id integer PRIMARY KEY);');
    await writeFile(join(directory, '002_broken.sql'), 'THIS IS NOT SQL;');

    await expect(applyMigrations(pool, directory)).rejects.toThrow();

    const result = await pool.query<{ name: string | null }>('SELECT to_regclass($1)::text AS name', [`${schema}.sample`]);
    expect(result.rows[0]?.name).toBeNull();
    const metadata = await pool.query<{ name: string | null }>('SELECT to_regclass($1)::text AS name', [`${schema}.schema_migrations`]);
    expect(metadata.rows[0]?.name).toBeNull();
  });

  it('rejects an edited migration without modifying the database', async () => {
    const file = join(directory, '001_create_sample.sql');
    await writeFile(file, 'CREATE TABLE sample (id integer PRIMARY KEY);');
    await applyMigrations(pool, directory);
    await writeFile(file, 'DROP TABLE sample;');

    await expect(applyMigrations(pool, directory)).rejects.toThrow('Migration history mismatch');
    await expect(pool.query('SELECT id FROM sample')).resolves.toMatchObject({ rowCount: 0 });
  });

  it('serializes concurrent runners without applying a migration twice', async () => {
    await writeFile(join(directory, '001_create_sample.sql'), 'CREATE TABLE sample (id integer PRIMARY KEY);');

    const results = await Promise.all([applyMigrations(pool, directory), applyMigrations(pool, directory)]);

    expect(results.flat()).toEqual(['001_create_sample.sql']);
    const result = await pool.query<{ count: number }>('SELECT count(*)::integer AS count FROM schema_migrations');
    expect(result.rows[0]?.count).toBe(1);
  });

  it('rejects a new migration inserted before the applied history', async () => {
    await writeFile(join(directory, '002_create_sample.sql'), 'CREATE TABLE sample (id integer PRIMARY KEY);');
    await applyMigrations(pool, directory);
    await writeFile(join(directory, '001_earlier.sql'), 'CREATE TABLE earlier_sample (id integer);');

    await expect(applyMigrations(pool, directory)).rejects.toThrow('Migration history mismatch');
  });

  it('rejects a missing applied file and does not apply later files', async () => {
    const file = join(directory, '001_create_sample.sql');
    await writeFile(file, 'CREATE TABLE sample (id integer PRIMARY KEY);');
    await applyMigrations(pool, directory);
    await rm(file);
    await writeFile(join(directory, '002_later.sql'), 'CREATE TABLE later_sample (id integer);');

    await expect(applyMigrations(pool, directory)).rejects.toThrow('Migration history mismatch');
    const result = await pool.query<{ name: string | null }>('SELECT to_regclass($1)::text AS name', [`${schema}.later_sample`]);
    expect(result.rows[0]?.name).toBeNull();
  });
});
