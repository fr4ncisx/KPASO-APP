import { createHash } from 'node:crypto';
import { readdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Pool } from 'pg';

export async function applyMigrations(
  pool: Pool,
  directory = fileURLToPath(new URL('../../../../database/migrations/', import.meta.url)),
) {
  const names = (await readdir(directory)).filter((name) => name.endsWith('.sql')).sort();
  if (names.some((name) => !/^\d{3}_[a-z0-9_]+\.sql$/.test(name))) {
    throw new Error('Invalid migration filename');
  }
  const migrations = await Promise.all(names.map(async (name) => {
    const sql = await readFile(join(directory, name), 'utf8');
    return { name, sql, checksum: createHash('sha256').update(sql).digest('hex') };
  }));
  const client = await pool.connect();

  try {
    await client.query('BEGIN');
    await client.query('SELECT pg_advisory_xact_lock($1)', [782306]);
    await client.query(`
      CREATE TABLE IF NOT EXISTS schema_migrations (
        name text PRIMARY KEY,
        checksum text NOT NULL,
        applied_at timestamptz NOT NULL DEFAULT now()
      )
    `);
    const applied = await client.query<{ name: string; checksum: string }>(
      'SELECT name, checksum FROM schema_migrations ORDER BY name',
    );
    for (const [index, row] of applied.rows.entries()) {
      const migration = migrations[index];
      if (row.name !== migration?.name || row.checksum !== migration.checksum) {
        throw new Error('Migration history mismatch');
      }
    }
    const pending = migrations.slice(applied.rows.length);
    for (const migration of pending) {
      await client.query(migration.sql);
      await client.query('INSERT INTO schema_migrations (name, checksum) VALUES ($1, $2)', [
        migration.name, migration.checksum,
      ]);
    }
    await client.query('COMMIT');
    return pending.map((migration) => migration.name);
  } catch (error) {
    try {
      await client.query('ROLLBACK');
    } catch (rollbackError) {
      throw new AggregateError([error, rollbackError], 'Migration and rollback failed', { cause: rollbackError });
    }
    throw error;
  } finally {
    client.release();
  }
}

if (import.meta.main) {
  const pool = new Pool({ connectionTimeoutMillis: 5_000, max: 2 });
  try {
    const applied = await applyMigrations(pool);
    console.log(`Applied migrations: ${applied.length}`);
  } catch (error) {
    const code = error && typeof error === 'object' && 'code' in error
      && typeof error.code === 'string' && /^[A-Z0-9_]{1,32}$/.test(error.code)
      ? error.code : 'UNKNOWN';
    console.error(`Migration failed (${code}). Check the connection and migration history.`);
    process.exitCode = 1;
  } finally {
    await pool.end();
  }
}
