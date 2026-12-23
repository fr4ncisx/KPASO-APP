import type { Pool } from 'pg';
import type { OperationalMetrics } from '../operations/metrics.ts';

const batchSize = 500;
const intervalMs = 60_000;

export async function purgeExpiredEvents(pool: Pick<Pool, 'query'>) {
  let deleted = 0;
  let batchSizeDeleted: number;

  do {
    const result = await pool.query<{ id: string }>(`
      WITH expired_events AS (
        SELECT id
        FROM events
        WHERE created_at <= statement_timestamp() - interval '14 days'
        ORDER BY created_at, id
        LIMIT ${batchSize}
      )
      DELETE FROM events AS event
      USING expired_events
      WHERE event.id = expired_events.id
      RETURNING event.id
    `);
    batchSizeDeleted = result.rows.length;
    deleted += batchSizeDeleted;
  } while (batchSizeDeleted === batchSize);

  return deleted;
}

export async function startEventPurge(
  pool: Pick<Pool, 'query'>,
  onFailure: (error: unknown) => void,
  metrics?: OperationalMetrics,
) {
  const run = async () => {
    try {
      const deletedCount = await purgeExpiredEvents(pool);
      metrics?.eventPurgeRun(deletedCount);
    } catch (error) {
      metrics?.eventPurgeFailure();
      throw error;
    }
  };
  await run();
  let activeRun: Promise<void> | undefined;
  const timer = setInterval(() => {
    if (activeRun) return;
    activeRun = run()
      .then(() => undefined)
      .catch(onFailure)
      .finally(() => { activeRun = undefined; });
  }, intervalMs);
  timer.unref();

  return async () => {
    clearInterval(timer);
    await activeRun;
  };
}
