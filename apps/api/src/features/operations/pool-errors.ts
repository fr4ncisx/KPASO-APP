import type { Pool } from 'pg';
import type { OperationalMetrics } from './metrics.ts';

export function observePoolErrors(
  pool: Pick<Pool, 'on'>,
  metrics: OperationalMetrics,
  log: (errorType: string) => void,
) {
  pool.on('error', (error) => {
    metrics.databaseFailure();
    log(error.name);
  });
}
