import { randomUUID } from 'node:crypto';
import { Pool } from 'pg';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { applyMigrations } from '../../database/migrate.ts';
import { ModeratorAuthRepository } from './auth-repository.ts';

let admin: Pool;
let pool: Pool;
let repository: ModeratorAuthRepository;
let schema: string;

beforeEach(async () => {
  schema = `kpaso_auth_${randomUUID().replaceAll('-', '')}`;
  admin = new Pool({ connectionTimeoutMillis: 5_000 });
  await admin.query(`CREATE SCHEMA "${schema}"`);
  pool = new Pool({ connectionTimeoutMillis: 5_000, options: `-c search_path=${schema},public` });
  await applyMigrations(pool);
  repository = new ModeratorAuthRepository(pool);
});

afterEach(async () => {
  await pool?.end();
  if (admin) {
    await admin.query(`DROP SCHEMA IF EXISTS "${schema}" CASCADE`);
    await admin.end();
  }
});

describe('moderator authentication repository', () => {
  it('requires a browser-bound one-time email code before creating a session and revokes refresh replay', async () => {
    const issuer = 'https://accounts.google.com';
    const subject = 'synthetic-google-subject';
    await pool.query("INSERT INTO moderator_allowlist(issuer,subject,role,active,approved_at) VALUES($1,$2,'moderator',true,now())", [issuer, subject]);
    const binding = Buffer.alloc(32, 10), code = Buffer.alloc(32, 11);
    const session = Buffer.alloc(32, 12), first = Buffer.alloc(32, 13), second = Buffer.alloc(32, 14);
    expect(await repository.createEmailChallenge(binding, code, issuer, subject)).toBe('created');
    expect(await repository.createEmailChallenge(Buffer.alloc(32, 15), code, issuer, subject)).toBe('limited');
    expect(await repository.completeEmailChallenge(Buffer.alloc(32, 15), code, session, first)).toBeUndefined();
    expect(await repository.completeEmailChallenge(binding, Buffer.alloc(32, 16), session, first)).toBeUndefined();
    expect((await pool.query('SELECT count(*)::int AS count FROM admin_sessions')).rows[0].count).toBe(0);
    expect(await repository.completeEmailChallenge(binding, code, session, first)).toBe('moderator');
    expect(await repository.completeEmailChallenge(binding, code, Buffer.alloc(32, 17), Buffer.alloc(32, 18))).toBeUndefined();
    expect(await repository.rotateRefreshToken(first, second)).toEqual(session);
    expect(await repository.rotateRefreshToken(first, Buffer.alloc(32, 19))).toBeUndefined();
    expect(await repository.getActiveSessionRole(session)).toBeUndefined();
    expect(await repository.rotateRefreshToken(second, Buffer.alloc(32, 20))).toBeUndefined();
  });

  it('expires email codes, caps guesses and never creates a session for a revoked identity', async () => {
    const issuer = 'https://accounts.google.com', subject = 'synthetic-google-subject';
    await pool.query("INSERT INTO moderator_allowlist(issuer,subject,role,active,approved_at) VALUES($1,$2,'admin',true,now())", [issuer, subject]);
    const binding = Buffer.alloc(32, 21), code = Buffer.alloc(32, 22), session = Buffer.alloc(32, 23), refresh = Buffer.alloc(32, 24);
    await repository.createEmailChallenge(binding, code, issuer, subject);
    for (let i=0; i<5; i++) expect(await repository.completeEmailChallenge(binding, Buffer.alloc(32, 25), session, refresh)).toBeUndefined();
    expect(await repository.completeEmailChallenge(binding, code, session, refresh)).toBeUndefined();
    await pool.query("UPDATE admin_email_challenges SET created_at=now()-interval '61 seconds', expires_at=now()-interval '1 second'");
    expect(await repository.completeEmailChallenge(binding, code, session, refresh)).toBeUndefined();
    await repository.createEmailChallenge(binding, code, issuer, subject);
    await pool.query('UPDATE moderator_allowlist SET active=false');
    expect(await repository.completeEmailChallenge(binding, code, session, refresh)).toBeUndefined();
    expect((await pool.query('SELECT count(*)::int AS count FROM admin_sessions')).rows[0].count).toBe(0);
  });

  it('serializes simultaneous code use and refresh rotation without keeping a replayed family active', async () => {
    const issuer = 'https://accounts.google.com', subject = 'synthetic-concurrent-subject';
    await pool.query("INSERT INTO moderator_allowlist(issuer,subject,role,active,approved_at) VALUES($1,$2,'moderator',true,now())", [issuer, subject]);
    const binding = Buffer.alloc(32, 31), code = Buffer.alloc(32, 32), session = Buffer.alloc(32, 33), refresh = Buffer.alloc(32, 34);
    await repository.createEmailChallenge(binding, code, issuer, subject);
    const attempts = await Promise.all([repository.completeEmailChallenge(binding, code, session, refresh), repository.completeEmailChallenge(binding, code, session, refresh)]);
    expect(attempts.filter(Boolean)).toEqual(['moderator']);
    const rotations = await Promise.all([repository.rotateRefreshToken(refresh, Buffer.alloc(32, 35)), repository.rotateRefreshToken(refresh, Buffer.alloc(32, 36))]);
    expect(rotations.filter(Boolean)).toHaveLength(1);
    expect(await repository.getActiveSessionRole(session)).toBeUndefined();
  });

  it('consumes each browser-bound login transaction once and expires old transactions', async () => {
    const stateHash = Buffer.alloc(32, 1);
    const browserBindingHash = Buffer.alloc(32, 2);
    await repository.createLoginTransaction(stateHash, browserBindingHash, 'fixture-nonce', 'a'.repeat(43));

    await expect(repository.consumeLoginTransaction(browserBindingHash)).resolves.toMatchObject({
      stateHash,
      nonce: 'fixture-nonce',
      codeVerifier: 'a'.repeat(43),
    });
    await expect(repository.consumeLoginTransaction(browserBindingHash)).resolves.toBeUndefined();

    const expiredBinding = Buffer.alloc(32, 3);
    await repository.createLoginTransaction(Buffer.alloc(32, 4), expiredBinding, 'expired-nonce', 'b'.repeat(43));
    await pool.query(`
      UPDATE admin_login_transactions
      SET created_at = now() - interval '5 minutes 1 second', expires_at = now() - interval '1 second'
    `);
    await expect(repository.consumeLoginTransaction(expiredBinding)).resolves.toBeUndefined();
  });

  it('creates sessions only for active allowlisted identities and enforces idle and absolute expiry', async () => {
    const issuer = 'https://identity.test/realms/kpaso';
    await pool.query(`
      INSERT INTO moderator_allowlist (issuer, subject, role, active, approved_at)
      VALUES ($1, 'active-fixture', 'admin', true, now()), ($1, 'inactive-fixture', 'moderator', false, now())
    `, [issuer]);

    const activeHash = Buffer.alloc(32, 5);
    const inactiveHash = Buffer.alloc(32, 6);
    expect(await repository.createSession(activeHash, issuer, 'active-fixture')).toBe('admin');
    expect(await repository.createSession(inactiveHash, issuer, 'inactive-fixture')).toBeUndefined();
    await expect(repository.getActiveSessionRole(activeHash)).resolves.toBe('admin');
    await pool.query(`
      UPDATE admin_sessions
      SET created_at = now() - interval '7 hours',
          last_seen_at = now() - interval '31 minutes',
          absolute_expires_at = now() + interval '1 hour'
      WHERE token_hash = $1
    `, [activeHash]);
    await expect(repository.getActiveSessionRole(activeHash)).resolves.toBeUndefined();
    await pool.query(`
      UPDATE admin_sessions
      SET created_at = now() - interval '8 hours 1 second',
          last_seen_at = now() - interval '1 second',
          absolute_expires_at = now() - interval '1 second'
      WHERE token_hash = $1
    `, [activeHash]);
    await expect(repository.getActiveSessionRole(activeHash)).resolves.toBeUndefined();
  });

  it('rechecks the allowlist and revokes a session when access is deactivated', async () => {
    const issuer = 'https://identity.test/realms/kpaso';
    await pool.query(`
      INSERT INTO moderator_allowlist (issuer, subject, role, active, approved_at)
      VALUES ($1, 'revoked-fixture', 'moderator', true, now())
    `, [issuer]);
    const tokenHash = Buffer.alloc(32, 7);
    await repository.createSession(tokenHash, issuer, 'revoked-fixture');
    await pool.query(`UPDATE moderator_allowlist SET active = false WHERE subject = 'revoked-fixture'`);

    await expect(repository.getActiveSessionRole(tokenHash)).resolves.toBeUndefined();
    await expect(pool.query('SELECT token_hash FROM admin_sessions WHERE token_hash = $1', [tokenHash])).resolves.toMatchObject({ rowCount: 0 });
  });
});
