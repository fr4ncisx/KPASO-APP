import type { Pool, PoolClient } from 'pg';
import type { Severity, SeverityReasonCode, SeveritySource } from '../events/severity.ts';
import type { ModeratorRole } from './auth-repository.ts';
import {
  type GeminiModerationSignal,
  type LocalModerationSignal,
  type ModerationPriority,
} from './triage.ts';

export type ModerationAction = 'hide' | 'restore';
export type ModerationReasonCode =
  | 'duplicate'
  | 'misleading'
  | 'inappropriate'
  | 'personal_data'
  | 'mistaken_hide'
  | 'new_evidence';

export type ReportReason = 'duplicate' | 'misleading' | 'inappropriate' | 'personal_data';
export type ModerationCursor = { createdAt: string; id: string; priority: ModerationPriority };
export type ModerationQueueItem = {
  severity: Severity;
  severitySource: SeveritySource;
  eventId: string;
  title: string;
  description: string;
  category: string;
  locality: string;
  createdAt: string;
  publicExpiresAt: string;
  hidden: boolean;
  publicExpired: boolean;
  priority: ModerationPriority;
  localSignals: LocalModerationSignal[];
  geminiSignals: GeminiModerationSignal[];
  reports: { total: number; reasons: Record<ReportReason, number> };
};

type ModerationResult =
  | { status: 'unauthorized' }
  | { status: 'not_found' }
  | { status: 'updated' | 'unchanged'; hidden: boolean };

function isModeratorRole(value: string | undefined): value is ModeratorRole {
  return value === 'moderator' || value === 'admin';
}

export class ModerationRepository {
  private readonly pool: Pool;

  constructor(pool: Pool) {
    this.pool = pool;
  }

  private async authorize(client: PoolClient, tokenHash: Buffer) {
    const identity = await client.query<{ issuer: string; subject: string }>(`
      SELECT issuer, subject FROM admin_sessions WHERE token_hash = $1
    `, [tokenHash]);
    const sessionIdentity = identity.rows[0];
    if (!sessionIdentity) {
      return null;
    }

    const allowlist = await client.query<{ role: string }>(`
      SELECT role FROM moderator_allowlist
      WHERE issuer = $1 AND subject = $2 AND active = true
      FOR UPDATE
    `, [sessionIdentity.issuer, sessionIdentity.subject]);
    if (!isModeratorRole(allowlist.rows[0]?.role)) {
      return null;
    }

    const session = await client.query<{ role: string }>(`
      UPDATE admin_sessions AS session
      SET last_seen_at = clock_timestamp()
      FROM moderator_allowlist AS moderator
      WHERE session.token_hash = $1
        AND moderator.issuer = session.issuer
        AND moderator.subject = session.subject
        AND moderator.active = true
        AND session.absolute_expires_at > clock_timestamp()
        AND session.last_seen_at > clock_timestamp() - interval '30 minutes'
      RETURNING moderator.role
    `, [tokenHash]);
    const role = session.rows[0]?.role;
    if (!isModeratorRole(role)) {
      return null;
    }

    return { ...sessionIdentity, role };
  }

  async listQueue(tokenHash: Buffer, limit: number, cursor: ModerationCursor | null): Promise<
    | { status: 'unauthorized' }
    | { status: 'ok'; items: ModerationQueueItem[]; nextCursor: ModerationCursor | null }
  > {
    const client = await this.pool.connect();
    let transactionOpen = false;
    const finish = async (command: 'COMMIT' | 'ROLLBACK') => {
      await client.query(command);
      transactionOpen = false;
    };

    try {
      await client.query('BEGIN');
      transactionOpen = true;

      if (!await this.authorize(client, tokenHash)) { await finish('ROLLBACK'); return { status: 'unauthorized' }; }

      const result = await client.query<{
        id: string;
        title: string;
        description: string | null;
        category: string;
        severity: Severity;
        severity_source: SeveritySource;
        locality_name: string;
        created_at: string;
        public_expires_at: string;
        is_hidden: boolean;
        public_expired: boolean;
        report_total: number;
        duplicate_count: number;
        misleading_count: number;
        inappropriate_count: number;
        personal_data_count: number;
        local_signals: LocalModerationSignal[];
        gemini_signals: GeminiModerationSignal[];
        priority: ModerationPriority;
      }>(`
        WITH candidate_ids AS (
          SELECT event_id FROM event_reports
          UNION
          SELECT event_id FROM event_moderation_analysis
          WHERE cardinality(local_signals) > 0 OR cardinality(gemini_signals) > 0
          UNION SELECT id AS event_id FROM events WHERE severity IN ('high', 'critical')
        ), queue AS (
          SELECT
            event.id,
            event.title,
            event.description,
            event.category, event.severity, event.severity_source,
            event.locality_name,
            to_char(event.created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS created_at,
            to_char((event.created_at + interval '144 hours') AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS public_expires_at,
            event.is_hidden,
            event.created_at < statement_timestamp() - interval '144 hours' AS public_expired,
            count(report.event_id)::int AS report_total,
            count(*) FILTER (WHERE report.reason = 'duplicate')::int AS duplicate_count,
            count(*) FILTER (WHERE report.reason = 'misleading')::int AS misleading_count,
            count(*) FILTER (WHERE report.reason = 'inappropriate')::int AS inappropriate_count,
            count(*) FILTER (WHERE report.reason = 'personal_data')::int AS personal_data_count,
            COALESCE(analysis.local_signals, '{}'::text[]) AS local_signals,
            COALESCE(analysis.gemini_signals, '{}'::text[]) AS gemini_signals
          FROM candidate_ids AS candidate
          JOIN events AS event ON event.id = candidate.event_id
          LEFT JOIN event_reports AS report ON report.event_id = event.id
          LEFT JOIN event_moderation_analysis AS analysis ON analysis.event_id = event.id
          WHERE event.created_at <= statement_timestamp()
            AND event.created_at > statement_timestamp() - interval '14 days'
            AND event.title NOT LIKE 'SIMULACIÓN · %'
          GROUP BY event.id, analysis.local_signals, analysis.gemini_signals
        ), prioritized AS (
          SELECT queue.*,
            CASE
              WHEN 'personal_data' = ANY(local_signals) OR personal_data_count > 0 OR 'threat' = ANY(gemini_signals) THEN 'urgent'
              WHEN inappropriate_count > 0 OR 'inappropriate' = ANY(gemini_signals) OR report_total >= 2 THEN 'elevated'
              ELSE 'review'
            END AS priority
          FROM queue
        )
        SELECT * FROM prioritized
        WHERE ($1::text IS NULL OR (
          CASE priority WHEN 'urgent' THEN 0 WHEN 'elevated' THEN 1 ELSE 2 END,
          created_at, id
        ) > (
          CASE $1::text WHEN 'urgent' THEN 0 WHEN 'elevated' THEN 1 ELSE 2 END,
          $2::text, $3::uuid
        ))
        ORDER BY CASE priority WHEN 'urgent' THEN 0 WHEN 'elevated' THEN 1 ELSE 2 END,
          created_at ASC, id ASC
        LIMIT $4
      `, [cursor?.priority ?? null, cursor?.createdAt ?? null, cursor?.id ?? null, limit + 1]);

      const hasMore = result.rows.length > limit;
      const rows = hasMore ? result.rows.slice(0, limit) : result.rows;
      const items = rows.map((row) => ({
        eventId: row.id,
        title: row.title,
        description: row.description ?? '',
        category: row.category,
        severity: row.severity,
        severitySource: row.severity_source,
        locality: row.locality_name,
        createdAt: row.created_at,
        publicExpiresAt: row.public_expires_at,
        hidden: row.is_hidden,
        publicExpired: row.public_expired,
        priority: row.priority,
        localSignals: row.local_signals,
        geminiSignals: row.gemini_signals,
        reports: {
          total: row.report_total,
          reasons: {
            duplicate: row.duplicate_count,
            misleading: row.misleading_count,
            inappropriate: row.inappropriate_count,
            personal_data: row.personal_data_count,
          },
        },
      }));
      const last = rows.at(-1);
      const nextCursor = hasMore && last ? { createdAt: last.created_at, id: last.id, priority: last.priority } : null;
      await finish('COMMIT');
      return { status: 'ok', items, nextCursor };
    } catch (error) {
      if (transactionOpen) {
        try {
          await finish('ROLLBACK');
        } catch (rollbackError) {
          throw new AggregateError([error, rollbackError], 'Report queue transaction and rollback failed', { cause: rollbackError });
        }
      }
      throw error;
    } finally {
      client.release();
    }
  }

  async changeVisibility(tokenHash: Buffer, eventId: string, action: ModerationAction, reasonCode: ModerationReasonCode): Promise<ModerationResult> {
    const client = await this.pool.connect();
    let transactionOpen = false;
    const finish = async (command: 'COMMIT' | 'ROLLBACK') => {
      await client.query(command);
      transactionOpen = false;
    };

    try {
      await client.query('BEGIN');
      transactionOpen = true;

      const sessionIdentity = await this.authorize(client, tokenHash);
      if (!sessionIdentity) { await finish('ROLLBACK'); return { status: 'unauthorized' }; }
      const role = sessionIdentity.role;

      const event = await client.query<{ is_hidden: boolean; created_at: Date }>(`
        SELECT is_hidden, created_at FROM events WHERE id = $1 FOR UPDATE
      `, [eventId]);
      const currentEvent = event.rows[0];
      if (!currentEvent) {
        await finish('COMMIT');
        return { status: 'not_found' };
      }

      const retained = await client.query<{ active: boolean }>(`
        SELECT $1::timestamptz <= clock_timestamp()
          AND $1::timestamptz > clock_timestamp() - interval '14 days' AS active
      `, [currentEvent.created_at]);
      if (!retained.rows[0]?.active) {
        await finish('COMMIT');
        return { status: 'not_found' };
      }

      const hidden = action === 'hide';
      if (currentEvent.is_hidden === hidden) {
        await finish('COMMIT');
        return { status: 'unchanged', hidden };
      }

      await client.query('UPDATE events SET is_hidden = $1 WHERE id = $2', [hidden, eventId]);
      await client.query(`
        INSERT INTO event_moderation_audit (
          event_id, actor_issuer, actor_subject, actor_role, from_hidden, to_hidden, reason_code
        ) VALUES ($1, $2, $3, $4, $5, $6, $7)
      `, [
        eventId,
        sessionIdentity.issuer,
        sessionIdentity.subject,
        role,
        currentEvent.is_hidden,
        hidden,
        reasonCode,
      ]);
      await finish('COMMIT');
      return { status: 'updated', hidden };
    } catch (error) {
      if (transactionOpen) {
        try {
          await finish('ROLLBACK');
        } catch (rollbackError) {
          throw new AggregateError([error, rollbackError], 'Moderation transaction and rollback failed', { cause: rollbackError });
        }
      }
      throw error;
    } finally {
      client.release();
    }
  }
  async changeSeverity(tokenHash: Buffer, eventId: string, severity: Severity, reasonCode: SeverityReasonCode): Promise<
    { status: 'unauthorized' } | { status: 'not_found' } | { status: 'updated' | 'unchanged'; severity: Severity; severitySource: SeveritySource }
  > {
    const client = await this.pool.connect();
    let transactionOpen = false;
    try {
      await client.query('BEGIN');
      transactionOpen = true;
      const actor = await this.authorize(client, tokenHash);
      if (!actor) { await client.query('ROLLBACK'); transactionOpen = false; return { status: 'unauthorized' }; }
      const event = await client.query<{ severity: Severity; severity_source: SeveritySource; created_at: Date }>(
        'SELECT severity,severity_source,created_at FROM events WHERE id=$1 FOR UPDATE', [eventId],
      );
      const current = event.rows[0];
      const retained = current ? await client.query<{ active: boolean }>(
        "SELECT $1::timestamptz <= clock_timestamp() AND $1::timestamptz > clock_timestamp() - interval '14 days' AS active", [current.created_at],
      ) : null;
      if (!current || !retained?.rows[0]?.active) { await client.query('COMMIT'); transactionOpen = false; return { status: 'not_found' }; }
      if (current.severity === severity) {
        await client.query('COMMIT'); transactionOpen = false;
        return { status: 'unchanged', severity, severitySource: current.severity_source };
      }
      await client.query("UPDATE events SET severity=$1,severity_source='moderator' WHERE id=$2", [severity,eventId]);
      await client.query(`INSERT INTO event_severity_audit
        (event_id,actor_issuer,actor_subject,actor_role,from_severity,to_severity,reason_code)
        VALUES ($1,$2,$3,$4,$5,$6,$7)`, [eventId,actor.issuer,actor.subject,actor.role,current.severity,severity,reasonCode]);
      await client.query('COMMIT'); transactionOpen = false;
      return { status: 'updated', severity, severitySource: 'moderator' };
    } catch (error) {
      if (transactionOpen) {
        try { await client.query('ROLLBACK'); }
        catch (rollbackError) { throw new AggregateError([error, rollbackError], 'Severity transaction and rollback failed', { cause: rollbackError }); }
      }
      throw error;
    } finally { client.release(); }
  }

}
