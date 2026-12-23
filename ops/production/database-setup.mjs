import { Pool } from 'pg';
import { loadSecretFiles } from '../../apps/api/dist/secret-files.js';
import { applyMigrations } from '../../apps/api/dist/database/migrate.js';
import { loadCoverageDataset, importCoverageDataset } from '../../apps/api/dist/features/coverage-data/import.js';
import { loadNeighborhoodDataset, importNeighborhoodDataset } from '../../apps/api/dist/features/neighborhood-data/import.js';

async function setup() {
  Object.assign(process.env, loadSecretFiles(process.env));
  const admin = new Pool({ user: 'postgres', password: process.env.POSTGRES_PASSWORD, max: 1, connectionTimeoutMillis: 5000 });
  try {
    await admin.query('CREATE EXTENSION IF NOT EXISTS postgis');
    for (const [role, password] of [['kpaso_migrator', process.env.MIGRATOR_PASSWORD], ['kpaso_runtime', process.env.RUNTIME_PASSWORD], ['kpaso_backup', process.env.BACKUP_PASSWORD]]) {
      if (!password || password.length < 32) throw new Error('Database role requires a strong configured secret');
      const exists = await admin.query('SELECT 1 FROM pg_roles WHERE rolname=$1', [role]);
      const statement = await admin.query("SELECT format($1::text,$2::text,$3::text) AS sql", [
        `${exists.rowCount ? 'ALTER' : 'CREATE'} ROLE %I LOGIN PASSWORD %L NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION`, role, password,
      ]);
      await admin.query(statement.rows[0].sql);
    }
    await admin.query('REVOKE CREATE ON SCHEMA public FROM PUBLIC');
    await admin.query('GRANT CONNECT,CREATE ON DATABASE kpaso TO kpaso_migrator');
    await admin.query('GRANT USAGE,CREATE ON SCHEMA public TO kpaso_migrator');
    await admin.query('GRANT CONNECT ON DATABASE kpaso TO kpaso_runtime');
    await admin.query('GRANT CONNECT ON DATABASE kpaso TO kpaso_backup');
  } finally { await admin.end(); }

  const migrator = new Pool({ user: 'kpaso_migrator', password: process.env.MIGRATOR_PASSWORD, max: 1, connectionTimeoutMillis: 5000 });
  try {
    await applyMigrations(migrator);
    await importCoverageDataset(migrator, await loadCoverageDataset());
    await importNeighborhoodDataset(migrator, await loadNeighborhoodDataset());
    await migrator.query('GRANT USAGE ON SCHEMA public TO kpaso_runtime');
    await migrator.query('GRANT USAGE ON SCHEMA public TO kpaso_backup');
    const backupTables = await migrator.query("SELECT tablename FROM pg_tables WHERE schemaname='public' AND tableowner=current_user");
    for (const { tablename } of backupTables.rows) {
      const grant = await migrator.query("SELECT format('GRANT SELECT ON TABLE public.%I TO kpaso_backup',$1::text) AS sql", [tablename]);
      await migrator.query(grant.rows[0].sql);
    }
    const tables = await migrator.query("SELECT tablename FROM pg_tables WHERE schemaname='public' AND tableowner=current_user AND tablename NOT IN ('schema_migrations','moderator_allowlist')");
    for (const { tablename } of tables.rows) {
      const grant = await migrator.query("SELECT format('GRANT SELECT,INSERT,UPDATE,DELETE ON TABLE public.%I TO kpaso_runtime',$1::text) AS sql", [tablename]);
      await migrator.query(grant.rows[0].sql);
    }
    await migrator.query('GRANT SELECT ON moderator_allowlist TO kpaso_runtime');
    await migrator.query('GRANT USAGE,SELECT ON ALL SEQUENCES IN SCHEMA public TO kpaso_runtime');
    await migrator.query('GRANT SELECT ON ALL SEQUENCES IN SCHEMA public TO kpaso_backup');
  } finally { await migrator.end(); }
  console.log('Database setup completed');
}

await setup().catch(() => { console.error("Database setup failed; check isolated configuration and permissions."); process.exitCode = 1; });
