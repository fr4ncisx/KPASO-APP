import type { Pool } from 'pg';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createOperationalMetrics } from './metrics.ts';
import { buildServer } from '../../server.ts';

const token = Buffer.alloc(32, 7).toString('base64url');
const servers: ReturnType<typeof buildServer>[] = [];

function createPool(query = vi.fn(async () => ({ rows: [{ '?column?': 1 }] }))) {
  const release = vi.fn();
  const client = { query, release };
  return {
    pool: { connect: vi.fn(async () => client) } as unknown as Pool,
    query,
    release,
  };
}

afterEach(async () => {
  await Promise.all(servers.splice(0).map((server) => server.close()));
});

describe('operational routes', () => {
  it('keeps liveness independent from database availability', async () => {
    const { pool, query } = createPool(vi.fn(async () => { throw new Error('database secret'); }));
    const server = buildServer({ logger: false }, { operations: { pool } });
    servers.push(server);

    const response = await server.inject('/api/health');

    expect(response.statusCode).toBe(200);
    expect(response.json()).toEqual({ status: 'ok' });
    expect(query).not.toHaveBeenCalled();
  });

  it('checks PostgreSQL and returns no internal error details when the query fails', async () => {
    const { pool } = createPool(vi.fn(async () => { throw new Error('database secret'); }));
    const server = buildServer({ logger: false }, { operations: { pool } });
    servers.push(server);

    const response = await server.inject('/api/ready');

    expect(response.statusCode).toBe(503);
    expect(response.json()).toEqual({ error: { code: 'TEMPORARILY_UNAVAILABLE' } });
    expect(response.body).not.toContain('database secret');
    expect(response.headers['cache-control']).toBe('no-store');
    expect(server.operationalMetrics.snapshot().database_failures_total).toBe(1);
  });

  it('returns ready only after PostgreSQL responds', async () => {
    const query = vi.fn(async () => ({ rows: [{ '?column?': 1 }] }));
    const { pool } = createPool(query);
    const server = buildServer({ logger: false }, { operations: { pool } });
    servers.push(server);

    const response = await server.inject('/api/ready');

    expect(response.statusCode).toBe(200);
    expect(response.json()).toEqual({ status: 'ready' });
  });

  it('returns unavailable when the pool cannot provide a connection before the deadline', async () => {
    let resolveConnection!: (client: { query: ReturnType<typeof vi.fn>; release: ReturnType<typeof vi.fn> }) => void;
    const connection = new Promise<{ query: ReturnType<typeof vi.fn>; release: ReturnType<typeof vi.fn> }>((resolve) => {
      resolveConnection = resolve;
    });
    const pool = { connect: vi.fn(() => connection) } as unknown as Pool;
    const server = buildServer({ logger: false }, { operations: { pool } });
    servers.push(server);
    let settled = false;
    const responsePromise = server.inject('/api/ready').then((response) => {
      settled = true;
      return response;
    });

    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(settled).toBe(false);

    const response = await responsePromise;
    const release = vi.fn();
    resolveConnection({ query: vi.fn(), release });
    await new Promise((resolve) => setImmediate(resolve));

    expect(response.statusCode).toBe(503);
    expect(release).toHaveBeenCalledOnce();
    expect(server.operationalMetrics.snapshot().database_failures_total).toBe(1);
  }, 2_500);

  it('does not register the metrics route without a token', async () => {
    const { pool } = createPool();
    const server = buildServer({ logger: false }, { operations: { pool } });
    servers.push(server);

    const response = await server.inject('/api/metrics');
    expect(response.statusCode).toBe(404);
    expect(response.headers['cache-control']).toBe('no-store');
  });

  it('requires a bearer token and returns only fixed metrics without caching', async () => {
    const metrics = createOperationalMetrics();
    metrics.rateLimitRejected();
    const { pool } = createPool();
    const server = buildServer({ logger: false }, {
      operations: { pool, metricsToken: token, metrics },
    });
    servers.push(server);

    const denied = await server.inject('/api/metrics');
    const invalid = await server.inject({ url: '/api/metrics', headers: { authorization: `Bearer ${token}x` } });
    const authorized = await server.inject({ url: '/api/metrics', headers: { authorization: `Bearer ${token}` } });

    expect(denied.statusCode).toBe(401);
    expect(invalid.statusCode).toBe(401);
    expect(denied.headers['cache-control']).toBe('no-store');
    expect(authorized.statusCode).toBe(200);
    expect(authorized.headers['cache-control']).toBe('no-store');
    expect(authorized.json()).toEqual({
      metrics: {
        database_failures_total: 0,
        sse_connections_current: 0,
        sse_connection_rejections_total: 0,
        event_purge_runs_total: 0,
        event_purge_failures_total: 0,
        events_purged_total: 0,
        rate_limit_rejections_total: 1,
        rate_limit_capacity_rejections_total: 0,
        turnstile_success_total: 0,
        turnstile_invalid_total: 0,
        turnstile_unavailable_total: 0,
      },
    });
  });

  it('counts rate-limit responses without attaching request labels', async () => {
    const metrics = createOperationalMetrics();
    const { pool } = createPool();
    const server = buildServer({ logger: false }, {
      operations: { pool, metrics },
    });
    server.get('/synthetic-limit', async (_request, reply) => reply.code(429).send({ status: 'limited' }));
    servers.push(server);

    await server.inject('/synthetic-limit');

    expect(metrics.snapshot().rate_limit_rejections_total).toBe(1);
  });
});
