import { createHash, timingSafeEqual } from 'node:crypto';
import type { FastifyPluginAsync } from 'fastify';
import type { Pool, PoolClient, QueryConfig } from 'pg';
import type { OperationalMetrics } from './metrics.ts';

type OperationsOptions = {
  pool?: Pick<Pool, 'connect'>;
  metrics: OperationalMetrics;
  metricsToken?: string;
};

const unavailable = { error: { code: 'TEMPORARILY_UNAVAILABLE' } };
const readinessTimeoutMs = 1_000;

async function checkDatabase(pool: Pick<Pool, 'connect'>) {
  const deadline = Date.now() + readinessTimeoutMs;
  let timedOut = false;
  let client: PoolClient | undefined;
  let timer: NodeJS.Timeout | undefined;
  const check = pool.connect().then(async (connection) => {
    if (timedOut) {
      connection.release();
      return;
    }
    client = connection;
    const remaining = Math.max(1, deadline - Date.now());
    await connection.query({ text: 'SELECT 1', query_timeout: remaining } as QueryConfig);
  });

  try {
    await Promise.race([
      check,
      new Promise<never>((_resolve, reject) => {
        timer = setTimeout(() => {
          timedOut = true;
          reject(new Error('Database readiness timed out'));
        }, readinessTimeoutMs);
      }),
    ]);
  } finally {
    if (timer) clearTimeout(timer);
    if (client) {
      if (timedOut) client.release(new Error('Database readiness timed out'));
      else client.release();
    }
  }
}

function tokenMatches(header: string | undefined, expected: string) {
  const supplied = header?.startsWith('Bearer ') ? header.slice(7) : '';
  const expectedDigest = createHash('sha256').update(expected).digest();
  const suppliedDigest = createHash('sha256').update(supplied).digest();
  return timingSafeEqual(expectedDigest, suppliedDigest) && supplied.length > 0;
}

export const operationsRoutes: FastifyPluginAsync<OperationsOptions> = async (server, options) => {
  server.get('/api/health', async (_request, reply) => {
    reply.header('cache-control', 'no-store');
    return { status: 'ok' };
  });

  server.get('/api/ready', async (_request, reply) => {
    reply.header('cache-control', 'no-store');
    try {
      if (!options.pool) throw new Error('Database is not configured');
        await checkDatabase(options.pool);
      return { status: 'ready' };
    } catch {
      options.metrics.databaseFailure();
      server.log.error('Database readiness check failed');
      return reply.code(503).send(unavailable);
    }
  });

  server.get('/api/metrics', async (request, reply) => {
    reply.header('cache-control', 'no-store').header('pragma', 'no-cache');
    if (!options.metricsToken) return reply.code(404).send({ error: { code: 'NOT_FOUND' } });
    if (!tokenMatches(request.headers.authorization, options.metricsToken)) {
      return reply.code(401).header('www-authenticate', 'Bearer').send({ error: { code: 'AUTHENTICATION_REQUIRED' } });
    }
    return { metrics: options.metrics.snapshot() };
  });
};
