import { describe, expect, it } from 'vitest';
import { createOperationalMetrics } from './metrics.ts';

describe('operational metrics', () => {
  it('exposes a fixed set of aggregate counters and a live connection gauge', () => {
    const metrics = createOperationalMetrics();
    metrics.databaseFailure();
    metrics.sseConnectionOpened();
    metrics.sseConnectionRejected();
    metrics.eventPurgeRun(3);
    metrics.eventPurgeFailure();
    metrics.rateLimitRejected();
    metrics.rateLimitCapacityRejected();
    metrics.turnstileResult('success');
    metrics.turnstileResult('invalid');
    metrics.turnstileResult('unavailable');
    metrics.sseConnectionClosed();

    expect(metrics.snapshot()).toEqual({
      database_failures_total: 1,
      sse_connections_current: 0,
      sse_connection_rejections_total: 1,
      event_purge_runs_total: 1,
      event_purge_failures_total: 1,
      events_purged_total: 3,
      rate_limit_rejections_total: 1,
      rate_limit_capacity_rejections_total: 1,
      turnstile_success_total: 1,
      turnstile_invalid_total: 1,
      turnstile_unavailable_total: 1,
    });
  });
});
