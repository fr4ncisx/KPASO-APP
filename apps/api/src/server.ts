import { EventEmitter } from 'node:events';
import { installRequestBudgets } from './request-budget.ts';
import Fastify, { type FastifyServerOptions } from 'fastify';
import cookie from '@fastify/cookie';
import type { Pool } from 'pg';
import type { ModeratorAuthConfig } from './features/moderation/auth-config.ts';
import { moderatorAuthRoutes } from './features/moderation/auth-routes.ts';
import { moderationRoutes } from './features/moderation/moderation-routes.ts';
import { createParticipationProtection } from './features/participation/protection.ts';
import { publicationRoutes, type PublicationOptions } from './features/events/publish.ts';
import { eventQueryRoutes } from './features/events/query.ts';
import { eventStreamRoutes } from './features/events/stream.ts';
import { voteRoutes } from './features/votes/votes.ts';
import { reportRoutes } from './features/reports/reports.ts';
import { createOperationalMetrics, type OperationalMetrics } from './features/operations/metrics.ts';
import { operationsRoutes } from './features/operations/routes.ts';

type ModeratorAuthDependencies = {
  config: ModeratorAuthConfig;
  pool: Pool;
  sendEmailCode?: (message: { to: string; code: string }, signal: AbortSignal) => Promise<void>;
};

type ServerDependencies = {
  moderatorAuth?: ModeratorAuthDependencies;
  publication?: PublicationOptions;
  operations?: { pool?: Pick<Pool, 'connect'>; metricsToken?: string; metrics?: OperationalMetrics };
};

export function buildServer(options: FastifyServerOptions = {}, dependencies: ServerDependencies = {}) {
  const operationalMetrics = dependencies.operations?.metrics ?? createOperationalMetrics();
  const server = Fastify({
    bodyLimit: 16_384,
    requestTimeout: 10_000,
    keepAliveTimeout: 72_000,
    maxRequestsPerSocket: 1_000,
    ...options,
    ajv: { customOptions: { coerceTypes: false, removeAdditional: false, useDefaults: false } },
  });
  server.decorate('operationalMetrics', operationalMetrics);
  installRequestBudgets(server);
  server.addHook('onSend', async (_request, reply, payload) => {
    if (reply.statusCode === 429) operationalMetrics.rateLimitRejected();
    reply
      .header('x-content-type-options', 'nosniff')
      .header('x-frame-options', 'DENY')
      .header('referrer-policy', 'no-referrer')
      .header('permissions-policy', 'geolocation=(self), camera=(), microphone=()');
    const contentType = reply.getHeader('content-type');
    if (typeof contentType === 'string' && contentType.includes('application/json')) {
      reply.header('content-security-policy', "default-src 'none'; base-uri 'none'; frame-ancestors 'none'; form-action 'none'");
    }
    if (process.env.NODE_ENV === 'production') reply.header('strict-transport-security', 'max-age=31536000');
    return payload;
  });
  server.decorate('eventBus', new EventEmitter());
  server.addHook('onClose', async () => server.eventBus.removeAllListeners());
  server.register(operationsRoutes, {
    metrics: operationalMetrics,
    ...(dependencies.operations?.pool ? { pool: dependencies.operations.pool } : {}),
    ...(dependencies.operations?.metricsToken ? { metricsToken: dependencies.operations.metricsToken } : {}),
  });

  if (dependencies.moderatorAuth || dependencies.publication) {
    server.register(cookie);
    if (dependencies.moderatorAuth) {
      const moderatorHost = new URL(dependencies.moderatorAuth.config.moderationOrigin).host.toLowerCase();
      server.addHook('onRequest', async (request, reply) => {
        if (!request.url.startsWith('/api/v1/admin/')) return;
        if (request.headers.host?.toLowerCase() === moderatorHost) return;
        return reply.code(404).send({ error: { code: 'NOT_FOUND' } });
      });
      server.register(moderatorAuthRoutes, dependencies.moderatorAuth);
      server.register(moderationRoutes, dependencies.moderatorAuth);
    }
    if (dependencies.publication) {
      const secureCookies = new URL(dependencies.publication.publicOrigin).protocol === 'https:';
      const protection = createParticipationProtection(secureCookies);
      server.addHook('onClose', async () => protection.close());
      server.register(eventStreamRoutes, { metrics: operationalMetrics });
      server.register(publicationRoutes, dependencies.publication);
      server.register(voteRoutes, {
        pool: dependencies.publication.pool,
        publicOrigin: dependencies.publication.publicOrigin,
        protection,
      });
      server.register(reportRoutes, {
        pool: dependencies.publication.pool,
        publicOrigin: dependencies.publication.publicOrigin,
        protection,
      });
      server.register(eventQueryRoutes, {
        pool: dependencies.publication.pool,
        protection,
      });
    }
  }

  return server;
}
