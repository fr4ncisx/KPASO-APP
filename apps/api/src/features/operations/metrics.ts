const initialMetrics = {
  database_failures_total: 0,
  sse_connections_current: 0,
  sse_connection_rejections_total: 0,
  event_purge_runs_total: 0,
  event_purge_failures_total: 0,
  events_purged_total: 0,
  rate_limit_rejections_total: 0,
  rate_limit_capacity_rejections_total: 0,
  turnstile_success_total: 0,
  turnstile_invalid_total: 0,
  turnstile_unavailable_total: 0,
};

export function createOperationalMetrics() {
  const values = { ...initialMetrics };

  return {
    databaseFailure() { values.database_failures_total += 1; },
    sseConnectionOpened() { values.sse_connections_current += 1; },
    sseConnectionClosed() { values.sse_connections_current = Math.max(0, values.sse_connections_current - 1); },
    sseConnectionRejected() { values.sse_connection_rejections_total += 1; },
    eventPurgeRun(deletedCount: number) {
      values.event_purge_runs_total += 1;
      values.events_purged_total += deletedCount;
    },
    eventPurgeFailure() { values.event_purge_failures_total += 1; },
    rateLimitRejected() { values.rate_limit_rejections_total += 1; },
    rateLimitCapacityRejected() { values.rate_limit_capacity_rejections_total += 1; },
    turnstileResult(result: 'success' | 'invalid' | 'unavailable') {
      values[`turnstile_${result}_total`] += 1;
    },
    snapshot() { return { ...values }; },
  };
}

export type OperationalMetrics = ReturnType<typeof createOperationalMetrics>;

declare module 'fastify' {
  interface FastifyInstance {
    operationalMetrics: OperationalMetrics;
  }
}
