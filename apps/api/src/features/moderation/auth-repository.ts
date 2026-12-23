import { timingSafeEqual } from 'node:crypto';
import type { Pool } from 'pg';

export type ModeratorRole = 'moderator' | 'admin';

export type LoginTransaction = {
  stateHash: Buffer;
  nonce: string;
  codeVerifier: string;
};

function isModeratorRole(value: string | undefined): value is ModeratorRole {
  return value === 'moderator' || value === 'admin';
}

export class ModeratorAuthRepository {
  private readonly pool: Pool;

  constructor(pool: Pool) {
    this.pool = pool;
  }

  async createEmailChallenge(browserHash: Buffer, codeHash: Buffer, issuer: string, subject: string) {
    const client = await this.pool.connect();
    try {
      await client.query('BEGIN');
      await client.query('DELETE FROM admin_email_challenges WHERE expires_at <= now()');
      await client.query("DELETE FROM admin_sessions WHERE absolute_expires_at <= now() OR last_seen_at <= now()-interval '30 minutes'");
      const identity = await client.query('SELECT 1 FROM moderator_allowlist WHERE issuer=$1 AND subject=$2 AND active=true FOR UPDATE', [issuer, subject]);
      if (!identity.rowCount) { await client.query('ROLLBACK'); return 'unauthorized' as const; }
      const previous = await client.query("SELECT 1 FROM admin_email_challenges WHERE issuer=$1 AND subject=$2 AND created_at > now()-interval '60 seconds'", [issuer, subject]);
      if (previous.rowCount) { await client.query('ROLLBACK'); return 'limited' as const; }
      await client.query('DELETE FROM admin_email_challenges WHERE issuer=$1 AND subject=$2', [issuer, subject]);
      await client.query('INSERT INTO admin_email_challenges(browser_hash,code_hash,issuer,subject) VALUES($1,$2,$3,$4)', [browserHash, codeHash, issuer, subject]);
      await client.query('COMMIT');
      return 'created' as const;
    } catch (error) {
      await client.query('ROLLBACK');
      throw error;
    } finally { client.release(); }
  }

  async completeEmailChallenge(browserHash: Buffer, codeHash: Buffer, sessionHash: Buffer, refreshHash: Buffer): Promise<ModeratorRole | undefined> {
    const client = await this.pool.connect();
    try {
      await client.query('BEGIN');
      const owner = await client.query<{ issuer: string; subject: string }>('SELECT issuer,subject FROM admin_email_challenges WHERE browser_hash=$1', [browserHash]);
      if (!owner.rows[0]) { await client.query('ROLLBACK'); return undefined; }
      const identity = await client.query<{ role: string }>('SELECT role FROM moderator_allowlist WHERE issuer=$1 AND subject=$2 AND active=true FOR UPDATE', [owner.rows[0].issuer, owner.rows[0].subject]);
      const challenge = await client.query<{ issuer: string; subject: string; code_hash: Buffer; valid: boolean }>(`
        UPDATE admin_email_challenges SET attempts=attempts+1 WHERE browser_hash=$1 AND attempts<5 AND expires_at>now()
        RETURNING issuer,subject,code_hash,true AS valid
      `, [browserHash]);
      const row = challenge.rows[0];
      if (!row || row.code_hash.length !== codeHash.length || !timingSafeEqual(row.code_hash, codeHash)) {
        await client.query('COMMIT');
        return undefined;
      }
      const role = identity.rows[0]?.role;
      await client.query('DELETE FROM admin_email_challenges WHERE browser_hash=$1', [browserHash]);
      if (!isModeratorRole(role)) { await client.query('COMMIT'); return undefined; }
      await client.query("INSERT INTO admin_sessions(token_hash,issuer,subject,absolute_expires_at) VALUES($1,$2,$3,now()+interval '8 hours')", [sessionHash, row.issuer, row.subject]);
      await client.query('INSERT INTO admin_refresh_tokens(token_hash,session_hash) VALUES($1,$2)', [refreshHash, sessionHash]);
      await client.query('COMMIT');
      return role;
    } catch (error) {
      await client.query('ROLLBACK');
      throw error;
    } finally { client.release(); }
  }

  async rotateRefreshToken(previousHash: Buffer, nextHash: Buffer): Promise<Buffer | undefined> {
    const client = await this.pool.connect();
    try {
      await client.query('BEGIN');
      const existing = await client.query<{ session_hash: Buffer }>('SELECT session_hash FROM admin_refresh_tokens WHERE token_hash=$1', [previousHash]);
      const sessionHash = existing.rows[0]?.session_hash;
      if (!sessionHash) { await client.query('ROLLBACK'); return undefined; }
      const session = await client.query<{ valid: boolean }>(`
        SELECT absolute_expires_at>now() AND last_seen_at>now()-interval '30 minutes' AS valid
        FROM admin_sessions WHERE token_hash=$1 FOR UPDATE
      `, [sessionHash]);
      const token = await client.query<{ consumed_at: Date | null }>('SELECT consumed_at FROM admin_refresh_tokens WHERE token_hash=$1 FOR UPDATE', [previousHash]);
      const allowed = await client.query(`SELECT 1 FROM admin_sessions s JOIN moderator_allowlist m ON m.issuer=s.issuer AND m.subject=s.subject WHERE s.token_hash=$1 AND m.active=true`, [sessionHash]);
      if (!session.rows[0]?.valid || !allowed.rowCount || !token.rows[0] || token.rows[0].consumed_at) {
        await client.query('DELETE FROM admin_sessions WHERE token_hash=$1', [sessionHash]);
        await client.query('COMMIT');
        return undefined;
      }
      await client.query('UPDATE admin_refresh_tokens SET consumed_at=now() WHERE token_hash=$1', [previousHash]);
      await client.query('INSERT INTO admin_refresh_tokens(token_hash,session_hash) VALUES($1,$2)', [nextHash, sessionHash]);
      await client.query('COMMIT');
      return sessionHash;
    } catch (error) {
      await client.query('ROLLBACK');
      throw error;
    } finally { client.release(); }
  }

  async hasEmailChallenge(browserHash: Buffer) {
    const result = await this.pool.query(`
      SELECT 1 FROM admin_email_challenges c JOIN moderator_allowlist m ON m.issuer=c.issuer AND m.subject=c.subject
      WHERE c.browser_hash=$1 AND c.expires_at>now() AND c.attempts<5 AND m.active=true
    `, [browserHash]);
    return result.rowCount === 1;
  }

  async createLoginTransaction(stateHash: Buffer, browserBindingHash: Buffer, nonce: string, codeVerifier: string) {
    await this.pool.query('DELETE FROM admin_login_transactions WHERE expires_at <= now()');
    await this.pool.query(`
      INSERT INTO admin_login_transactions (state_hash, browser_binding_hash, nonce, code_verifier, expires_at)
      VALUES ($1, $2, $3, $4, now() + interval '5 minutes')
    `, [stateHash, browserBindingHash, nonce, codeVerifier]);
  }

  async consumeLoginTransaction(browserBindingHash: Buffer): Promise<LoginTransaction | undefined> {
    const result = await this.pool.query<{
      state_hash: Buffer;
      nonce: string;
      code_verifier: string;
      valid: boolean;
    }>(`
      DELETE FROM admin_login_transactions
      WHERE browser_binding_hash = $1
      RETURNING state_hash, nonce, code_verifier, expires_at > now() AS valid
    `, [browserBindingHash]);
    const transaction = result.rows[0];
    if (!transaction?.valid) return undefined;
    return {
      stateHash: transaction.state_hash,
      nonce: transaction.nonce,
      codeVerifier: transaction.code_verifier,
    };
  }

  async createSession(tokenHash: Buffer, issuer: string, subject: string): Promise<ModeratorRole | undefined> {
    const client = await this.pool.connect();
    try {
      await client.query('BEGIN');
      const identity = await client.query<{ role: string }>(`
        SELECT role FROM moderator_allowlist
        WHERE issuer = $1 AND subject = $2 AND active = true
        FOR UPDATE
      `, [issuer, subject]);
      const role = identity.rows[0]?.role;
      if (!isModeratorRole(role)) {
        await client.query('ROLLBACK');
        return undefined;
      }
      await client.query(`
        INSERT INTO admin_sessions (token_hash, issuer, subject, absolute_expires_at)
        VALUES ($1, $2, $3, now() + interval '8 hours')
      `, [tokenHash, issuer, subject]);
      await client.query('COMMIT');
      return role;
    } catch (error) {
      await client.query('ROLLBACK');
      throw error;
    } finally {
      client.release();
    }
  }

  async getActiveSessionRole(tokenHash: Buffer): Promise<ModeratorRole | undefined> {
    const result = await this.pool.query<{ role: string }>(`
      UPDATE admin_sessions AS session
      SET last_seen_at = statement_timestamp()
      FROM moderator_allowlist AS moderator
      WHERE session.token_hash = $1
        AND moderator.issuer = session.issuer
        AND moderator.subject = session.subject
        AND moderator.active = true
        AND session.absolute_expires_at > statement_timestamp()
        AND session.last_seen_at > statement_timestamp() - interval '30 minutes'
      RETURNING moderator.role
    `, [tokenHash]);
    const role = result.rows[0]?.role;
    return isModeratorRole(role) ? role : undefined;
  }

  async revokeSession(tokenHash: Buffer) {
    await this.pool.query('DELETE FROM admin_sessions WHERE token_hash = $1', [tokenHash]);
  }
}
