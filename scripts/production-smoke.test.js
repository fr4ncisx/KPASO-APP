import assert from 'node:assert/strict';
import { randomBytes, randomUUID } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { mkdtemp, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { createServer } from 'node:net';
import test from 'node:test';
import { fetchWithHost } from './load-test.mjs';

const full = process.argv.includes('--full');

test('production images isolate secrets, roles, ingress, backups and recovery', { timeout: full ? 10800000 : 300000 }, async () => {
  const directory = await mkdtemp(join(tmpdir(), 'kpaso-production-qa-'));
  const project = `kpaso-qa-${randomUUID().replaceAll('-', '')}`;
  const environment = { ...process.env };
  for (const name of ['PUBLIC_ORIGIN', 'MODERATION_ORIGIN', 'PUBLIC_HOST', 'MODERATION_HOST', 'VITE_TURNSTILE_SITE_KEY',
    'OIDC_ISSUER', 'OIDC_CLIENT_ID', 'OIDC_REDIRECT_URI', 'OIDC_POST_LOGOUT_REDIRECT_URI', 'LOAD_DURATION_SECONDS', 'LOAD_IP_MODE']) delete environment[name];
  const files = {
    POSTGRES_SECRET_FILE: 'postgres', MIGRATOR_SECRET_FILE: 'migrator', RUNTIME_SECRET_FILE: 'runtime', BACKUP_SECRET_FILE: 'backup',
    OIDC_SECRET_FILE: 'google', AUTH_SECRET_FILE: 'auth', METRICS_SECRET_FILE: 'metrics',
    TURNSTILE_SECRET_FILE: 'turnstile', GEMINI_SECRET_FILE: 'gemini', TUNNEL_SECRET_FILE: 'tunnel',
  };
  for (const [name, filename] of Object.entries(files)) {
    environment[name] = join(directory, filename);
    await writeFile(environment[name], randomBytes(32).toString('base64url'), { mode: 0o600 });
  }
  const override = join(directory, 'qa.yaml');
  const listener = createServer();
  await new Promise((resolve) => listener.listen(0, '127.0.0.1', resolve));
  const portNumber = listener.address().port;
  await new Promise((resolve) => listener.close(resolve));
  await writeFile(override, `services:\n  gateway:\n    ports:\n      - "127.0.0.1:${portNumber}:8080"\n    networks:\n      outbound: {}\n`);
  const args = ['compose', '--project-directory', resolve('.'), '--env-file', '.env.production.example', '-p', project,
    '-f', 'compose.production.yaml', '-f', override];
  const docker = (...command) => execFileSync('docker', [...args, ...command], { env: environment, encoding: 'utf8', timeout: 180000, stdio: ['ignore', 'pipe', 'pipe'] });
  try {
    docker('up', '-d', '--no-build', '--wait', '--wait-timeout', '100', 'gateway', 'backup');
    console.log('QA containers ready');
    const port = docker('port', 'gateway', '8080').trim();
    const probe = (host, path = '/') => fetchWithHost(`http://${port}${path}`, { headers: { host }, signal: AbortSignal.timeout(5000) });
    assert.equal((await probe('untrusted.invalid')).status, 421);
    assert.equal((await probe('kpaso.example.invalid', '/api/metrics')).status, 404);
    const page = await probe('kpaso.example.invalid');
    assert.equal(page.status, 200);
    assert.match(page.headers.get('content-security-policy'), /default-src 'self'/);
    assert.equal(page.headers.get('cache-control'), 'no-store');
    assert.match(await page.text(), /KPASÓ/);
    const localities = await probe('kpaso.example.invalid', '/api/v1/localities');
    assert.equal(localities.status, 200);
    assert.equal((await localities.json()).items.length, 9);
    console.log('QA ingress and catalog verified');
    const roles = JSON.parse(docker('exec', '-T', 'api', 'node', '--input-type=module', '-e',
      "import{Pool}from'pg';import{loadSecretFiles}from'./apps/api/dist/secret-files.js';Object.assign(process.env,loadSecretFiles(process.env));const p=new Pool();const r=await p.query(\"SELECT current_user AS name,has_schema_privilege(current_user,'public','CREATE') AS ddl,has_table_privilege(current_user,'moderator_allowlist','INSERT') AS allowlist,has_table_privilege(current_user,'events','INSERT') AS publish\");console.log(JSON.stringify(r.rows[0]));await p.end();"));
    assert.deepEqual(roles, { name: 'kpaso_runtime', ddl: false, allowlist: false, publish: true });
    console.log('QA database grants verified');
    const containers = docker('ps', '--format', 'json').trim().split('\n').map((line) => JSON.parse(line));
    assert.ok(containers.every((container) => container.Service === 'gateway' || !container.Publishers?.some((port) => port.PublishedPort > 0)));
    const latestDump = () => docker('exec', '-T', 'backup', 'sh', '-ec', 'ls -1 /backups/kpaso-*.dump | sort | tail -n 1').trim();
    const initialDump = latestDump();
    docker('exec', '-T', 'database', 'psql', '-U', 'postgres', '-d', 'kpaso', '-v', 'ON_ERROR_STOP=1', '-c',
      "WITH saved AS (INSERT INTO events(id,title,category,location,locality_source_code,locality_name) VALUES(gen_random_uuid(),'SIMULACIÓN: backup privado','flooding',ST_SetSRID(ST_MakePoint(-60.7,-31.6),4326),'820140','Laguna Paiva') RETURNING id) INSERT INTO publication_requests(key,request_hash,response,event_id) SELECT gen_random_uuid(),repeat('a',64),jsonb_build_object('event',jsonb_build_object('id',id)),id FROM saved");
    docker('restart', 'backup');
    let dump = initialDump;
    for (let attempt = 0; attempt < 50 && dump === initialDump; attempt += 1) {
      await new Promise((resolve) => setTimeout(resolve, 200));
      dump = latestDump();
    }
    assert.notEqual(dump, initialDump);
    assert.match(dump, /^\/backups\/kpaso-\d{8}T\d{6}Z\.dump$/);
    docker('exec', '-T', 'backup', 'sh', '-ec', 'cd /backups && sha256sum -c *.sha256');
    docker('exec', '-T', 'database', 'createdb', '-U', 'postgres', 'kpaso_restore_qa');
    docker('exec', '-T', 'database', 'psql', '-U', 'postgres', '-d', 'kpaso_restore_qa', '-v', 'ON_ERROR_STOP=1', '-c', 'CREATE EXTENSION IF NOT EXISTS postgis; CREATE EXTENSION IF NOT EXISTS pg_trgm');
    const restore = execFileSync('docker', [...args, 'exec', '-T', 'backup', 'cat', dump], { env: environment, maxBuffer: 32 * 1024 * 1024 });
    const listing = execFileSync('docker', [...args, 'exec', '-T', 'database', 'pg_restore', '--list'], { env: environment, input: restore, encoding: 'utf8' });
    const filtered = listing.split('\n').filter((line) => !/^\d+; \d+ \d+ SCHEMA - public /.test(line)).join('\n');
    execFileSync('docker', [...args, 'exec', '-T', 'database', 'sh', '-c', 'cat > /tmp/kpaso-restore.list'], { env: environment, input: filtered });
    execFileSync('docker', [...args, 'exec', '-T', 'database', 'pg_restore', '-U', 'postgres', '--no-owner', '--exit-on-error', '--use-list=/tmp/kpaso-restore.list', '-d', 'kpaso_restore_qa'], { env: environment, input: restore, stdio: ['pipe', 'pipe', 'pipe'], timeout: 30000 });
    assert.equal(docker('exec', '-T', 'database', 'psql', '-U', 'postgres', '-d', 'kpaso_restore_qa', '-Atc', 'SELECT count(*) FROM localities').trim(), '9');
    assert.equal(docker('exec', '-T', 'database', 'psql', '-U', 'postgres', '-d', 'kpaso_restore_qa', '-Atc', 'SELECT (SELECT count(*) FROM events)+(SELECT count(*) FROM publication_requests)').trim(), '0');
    console.log('Verified compiled images, private ingress, runtime grants, local backup and isolated restore; tunnel never started.');
    docker('stop', 'gateway', 'api', 'backup');
    for (const mode of ['shared', 'distributed']) {
      execFileSync('docker', [...args, '--profile', 'qa', 'run', '--rm', '--no-deps', '-e', `LOAD_DURATION_SECONDS=${full ? 4800 : 40}`, '-e', `LOAD_IP_MODE=${mode}`, '-e', `LOAD_DIAGNOSTICS=${process.env.LOAD_DIAGNOSTICS === '1' ? '1' : '0'}`, 'load'],
        { env: environment, timeout: full ? 5000000 : 120000, stdio: ['ignore', 'inherit', 'pipe'] });
    }
  } finally {
    try { docker('down', '--volumes', '--remove-orphans'); }
    finally { await rm(directory, { recursive: true }); }
  }
});
