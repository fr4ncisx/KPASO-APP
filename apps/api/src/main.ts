import { LogController } from 'fastify';
import { loadSecretFiles } from './secret-files.ts';
import { createApplicationPool } from './database/application-pool.ts';
import { assertSeparateOrigins, readOperationsMetricsToken, readPublicOrigin } from './main-config.ts';
import { readTrustedProxyCidrs } from './proxy-config.ts';
import { readModeratorAuthConfig } from './features/moderation/auth-config.ts';
import { createPublicationReviewer } from './features/moderation/analysis-service.ts';
import { startEventPurge } from './features/events/purge.ts';
import { createOperationalMetrics } from './features/operations/metrics.ts';
import { observePoolErrors } from './features/operations/pool-errors.ts';
import { buildServer } from './server.ts';

Object.assign(process.env, loadSecretFiles(process.env));
const authConfig = readModeratorAuthConfig(process.env);
const publicOrigin = readPublicOrigin(process.env);
const trustedProxyCidrs = readTrustedProxyCidrs(process.env.TRUSTED_PROXY_CIDRS);
const metricsToken = readOperationsMetricsToken(process.env);
if (authConfig && publicOrigin) assertSeparateOrigins(publicOrigin, authConfig.moderationOrigin);

const databasePool = createApplicationPool();
const operationalMetrics = createOperationalMetrics();
const turnstileSecret = process.env.TURNSTILE_SECRET_KEY?.trim();
const publicationReviewer = createPublicationReviewer(databasePool, process.env.GEMINI_API_KEY);
const server = buildServer({
  trustProxy: trustedProxyCidrs,
  logController: new LogController({ disableRequestLogging: true }),
  logger: {
    redact: ['req.remoteAddress', 'req.remotePort', 'req.headers.authorization', 'req.headers.cookie'],
  },
}, {
  operations: {
    pool: databasePool,
    metrics: operationalMetrics,
    ...(metricsToken ? { metricsToken } : {}),
  },
  ...(authConfig ? { moderatorAuth: { config: authConfig, pool: databasePool } } : {}),
  ...(publicOrigin ? {
    publication: {
      pool: databasePool,
      publicOrigin,
      ...(turnstileSecret ? { turnstileSecret } : {}),
      reviewPublication: publicationReviewer,
    },
  } : {}),
});
observePoolErrors(databasePool, operationalMetrics, (errorType) => {
  server.log.error({ errorType }, 'Idle database client failed');
});

let stopEventPurge: (() => Promise<void>) | undefined;
server.addHook('onClose', async () => {
  await stopEventPurge?.();
  await databasePool.end();
});

for (const signal of ['SIGINT', 'SIGTERM'] as const) {
  process.once(signal, () => {
    void server.close().catch((error: unknown) => {
      server.log.error({ errorType: error instanceof Error ? error.name : typeof error }, 'Shutdown failed');
      process.exitCode = 1;
    });
  });
}

try {
  stopEventPurge = await startEventPurge(databasePool, (error) => {
    server.log.error({ errorType: error instanceof Error ? error.name : typeof error }, 'Event purge failed');
  }, operationalMetrics);
  await server.listen({ host: process.env.API_HOST ?? '127.0.0.1', port: 3001 });
} catch (error) {
  server.log.error({ errorType: error instanceof Error ? error.name : typeof error }, 'Startup failed');
  await server.close();
  process.exitCode = 1;
}
