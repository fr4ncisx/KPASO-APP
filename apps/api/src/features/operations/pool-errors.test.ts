import { EventEmitter } from 'node:events';
import type { Pool } from 'pg';
import { describe, expect, it, vi } from 'vitest';
import { createOperationalMetrics } from './metrics.ts';
import { observePoolErrors } from './pool-errors.ts';

describe('database pool error monitoring', () => {
  it('records pool failures and logs only the error type', () => {
    const pool = new EventEmitter() as unknown as Pool;
    const metrics = createOperationalMetrics();
    const log = vi.fn();
    observePoolErrors(pool, metrics, (errorType) => log({ errorType }));

    pool.emit('error', new Error('password and SQL must not be logged'));

    expect(metrics.snapshot().database_failures_total).toBe(1);
    expect(log).toHaveBeenCalledWith({ errorType: 'Error' });
    expect(JSON.stringify(log.mock.calls)).not.toContain('password');
  });
});
