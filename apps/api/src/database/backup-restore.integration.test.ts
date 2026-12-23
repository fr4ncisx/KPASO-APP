import { randomUUID } from 'node:crypto';
import { spawn } from 'node:child_process';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Pool } from 'pg';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { applyMigrations } from './migrate.ts';
import { importCoverageDataset, loadCoverageDataset } from '../features/coverage-data/import.ts';
import { purgeExpiredEvents } from '../features/events/purge.ts';

let admin: Pool;
let pool: Pool;
let schema: string;
let restoreDatabase: string | undefined;
let backupDirectory: string | undefined;

function runDatabaseTool(args: string[], input?: Buffer) {
  return new Promise<Buffer>((resolve, reject) => {
    const child = spawn('docker', ['compose', '--env-file', '.env.example', 'exec', '-T', '-u', 'postgres', 'database', ...args], {
      stdio: ['pipe', 'pipe', 'pipe'],
    });
    const output: Buffer[] = [];
    const errors: Buffer[] = [];
    child.stdout.on('data', (chunk: Buffer) => output.push(chunk));
    child.stderr.on('data', (chunk: Buffer) => errors.push(chunk));
    child.on('error', reject);
    child.on('close', (code) => {
      if (code === 0) resolve(Buffer.concat(output));
      else reject(new Error(Buffer.concat(errors).toString('utf8') || `Database tool exited with code ${code}`));
    });
    child.stdin.end(input);
  });
}

beforeEach(async () => {
  schema = `kpaso_backup_${randomUUID().replaceAll('-', '')}`;
  admin = new Pool({ connectionTimeoutMillis: 5_000 });
  await admin.query(`CREATE SCHEMA "${schema}"`);
  pool = new Pool({ connectionTimeoutMillis: 5_000, options: `-c search_path=${schema},public` });
  await applyMigrations(pool);
  await importCoverageDataset(pool, await loadCoverageDataset());
});

afterEach(async () => {
  await pool?.end();
  if (restoreDatabase) {
    await runDatabaseTool(['dropdb', '--if-exists', '--force', restoreDatabase]);
    restoreDatabase = undefined;
  }
  if (admin) {
    await admin.query(`DROP SCHEMA IF EXISTS "${schema}" CASCADE`);
    await admin.end();
  }
  if (backupDirectory) {
    await rm(backupDirectory, { recursive: true, force: true });
    backupDirectory = undefined;
  }
});

describe('logical backup and isolated restore', () => {
  it('excludes event data and runs retention cleanup before restored data is used', async () => {
    const marker = `KPASO_BACKUP_SENTINEL_${randomUUID()}`;
    const eventId = randomUUID();
    await pool.query(`
      INSERT INTO events (
        id, title, description, category, location, locality_source_code, locality_name
      ) VALUES (
        $1, 'Aviso de prueba', $2, 'other', ST_SetSRID(ST_MakePoint(-60.7, -31.6), 4326), '820140', 'Laguna Paiva'
      )
    `, [eventId, marker]);
    await pool.query("INSERT INTO event_votes (event_id, browser_hash, value) VALUES ($1, $2, 'up')", [eventId, Buffer.alloc(32, 1)]);
    await pool.query("INSERT INTO event_reports (event_id, browser_hash, reason) VALUES ($1, $2, 'duplicate')", [eventId, Buffer.alloc(32, 2)]);
    await pool.query(`
      INSERT INTO event_moderation_audit (
        event_id, actor_issuer, actor_subject, actor_role, from_hidden, to_hidden, reason_code
      ) VALUES ($1, 'issuer', 'subject', 'moderator', false, true, 'inappropriate')
    `, [eventId]);
    await pool.query(`
      INSERT INTO event_moderation_analysis (event_id, consent_at, consent_policy_version, local_signals)
      VALUES ($1, statement_timestamp(), '2026-10-25-v1', ARRAY['personal_data']::text[])
    `, [eventId]);

    await pool.query("INSERT INTO event_severity_audit(event_id,actor_issuer,actor_subject,actor_role,from_severity,to_severity,reason_code) VALUES($1,'issuer','subject','moderator','high','caution','classification_error')",[eventId]);
    await pool.query("INSERT INTO moderator_allowlist(issuer,subject,role,active,approved_at) VALUES('https://accounts.google.com','synthetic-backup-subject','moderator',true,now())");
    await pool.query("INSERT INTO admin_sessions(token_hash,issuer,subject,absolute_expires_at) VALUES($1,'https://accounts.google.com','synthetic-backup-subject',now()+interval '8 hours')", [Buffer.alloc(32, 1)]);
    await pool.query("INSERT INTO admin_refresh_tokens(token_hash,session_hash) VALUES($1,$2)", [Buffer.alloc(32, 2), Buffer.alloc(32, 1)]);
    await pool.query("INSERT INTO admin_email_challenges(browser_hash,code_hash,issuer,subject) VALUES($1,$2,'https://accounts.google.com','synthetic-backup-subject')", [Buffer.alloc(32, 3), Buffer.alloc(32, 4)]);
    await pool.query("INSERT INTO admin_login_transactions(state_hash,browser_binding_hash,nonce,code_verifier,expires_at) VALUES($1,$2,'synthetic-nonce',$3,now()+interval '5 minutes')", [Buffer.alloc(32, 5), Buffer.alloc(32, 6), 'a'.repeat(43)]);
    await pool.query('INSERT INTO publication_requests(key,request_hash,response,event_id) VALUES($1,$2,$3,$4)', [randomUUID(), 'a'.repeat(64), JSON.stringify({ event: { id: eventId, marker } }), eventId]);
    const excludedTables = ['events', 'event_votes', 'event_reports', 'event_moderation_audit', 'event_moderation_analysis', 'event_severity_audit', 'publication_requests',
      'admin_sessions', 'admin_login_transactions', 'admin_email_challenges', 'admin_refresh_tokens'];
    const dump = await runDatabaseTool([
      'pg_dump', '--format=plain', '--schema', schema,
      ...excludedTables.flatMap((table) => [`--exclude-table-data=${schema}.${table}`]),
      '--dbname=kpaso',
    ]);
    backupDirectory = await mkdtemp(join(tmpdir(), 'kpaso-backup-'));
    const backupPath = join(backupDirectory, 'schema.sql');
    await writeFile(backupPath, dump);
    const sql = await readFile(backupPath);
    expect(sql.includes(marker)).toBe(false);

    restoreDatabase = `kpaso_restore_${randomUUID().replaceAll('-', '')}`;
    await runDatabaseTool(['createdb', '--template=template0', restoreDatabase]);
    await runDatabaseTool([
      'psql', '--dbname', restoreDatabase, '--set=ON_ERROR_STOP=1', '--command=CREATE EXTENSION postgis',
    ]);
    await runDatabaseTool([
      'psql', '--dbname', restoreDatabase, '--set=ON_ERROR_STOP=1', '--command=CREATE EXTENSION pg_trgm',
    ]);
    await runDatabaseTool(['psql', '--dbname', restoreDatabase, '--set=ON_ERROR_STOP=1'], sql);

    const restoredPool = new Pool({
      connectionTimeoutMillis: 5_000,
      database: restoreDatabase,
      options: `-c search_path=${schema},public`,
    });
    try {
      for (const table of ['admin_sessions', 'admin_login_transactions', 'admin_email_challenges', 'admin_refresh_tokens']) {
        expect((await restoredPool.query(`SELECT count(*)::int AS total FROM ${table}`)).rows[0].total).toBe(0);
      }
      const restored = await restoredPool.query<{ event_count: number; analysis_count: number; severity_audit_count: number; coverage_count: number; locality_count: number }>(`
        SELECT
          (SELECT count(*)::integer FROM events) AS event_count,
          (SELECT count(*)::integer FROM event_moderation_analysis) AS analysis_count,
          (SELECT count(*)::integer FROM event_severity_audit) AS severity_audit_count,
          (SELECT count(*)::integer FROM coverage_candidates) AS coverage_count,
          (SELECT count(*)::integer FROM localities) AS locality_count
      `);
      expect(restored.rows[0]?.event_count).toBe(0);
      expect(restored.rows[0]?.analysis_count).toBe(0);
      expect(restored.rows[0]?.severity_audit_count).toBe(0);
      expect(restored.rows[0]?.coverage_count).toBeGreaterThan(0);
      expect(restored.rows[0]?.locality_count).toBe(9);

      await restoredPool.query(`
        INSERT INTO events (
          id, title, description, category, location, locality_source_code, locality_name, created_at
        ) VALUES (
          gen_random_uuid(), 'Aviso vencido', 'Aviso local para probar la purga.', 'other',
          ST_SetSRID(ST_MakePoint(-60.7, -31.6), 4326), '820140', 'Laguna Paiva',
          statement_timestamp() - interval '15 days'
        )
      `);
      await expect(purgeExpiredEvents(restoredPool)).resolves.toBe(1);
      await expect(restoredPool.query('SELECT count(*)::integer AS count FROM events'))
        .resolves.toMatchObject({ rows: [{ count: 0 }] });
    } finally {
      await restoredPool.end();
    }
  }, 60_000);
});
