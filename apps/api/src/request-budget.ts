import { AsyncLocalStorage } from 'node:async_hooks';
import type { FastifyInstance, FastifyRequest } from 'fastify';

export const requestBudget = new AsyncLocalStorage<{ expired: boolean; cancel: Set<() => void> }>();

export function installRequestBudgets(server: FastifyInstance) {
  const timers = new WeakMap<FastifyRequest, ReturnType<typeof setTimeout>>();
  let active = 0;
  server.addHook('onRequest', (request, reply, done) => {
    const path = request.url.split('?')[0];
    if (path === '/api/v1/stream') { done(); return; }
    if (active >= 512) { void reply.code(503).header('retry-after', '1').send({ error: { code: 'TEMPORARILY_UNAVAILABLE' } }); return; }
    active += 1;
    const budget = { expired: false, cancel: new Set<() => void>() };
    const duration = path?.startsWith('/api/v1/admin/auth/') ? 20000
      : request.method === 'POST' && path === '/api/v1/events' ? 12000
        : ['GET', 'HEAD', 'OPTIONS'].includes(request.method) ? 3000 : 5000;
    const timer = setTimeout(() => {
      budget.expired = true;
      for (const cancel of budget.cancel) cancel();
      if (!reply.sent) void reply.code(503).header('cache-control', 'no-store')
        .send({ error: { code: 'TEMPORARILY_UNAVAILABLE' } });
    }, duration);
    timer.unref();
    timers.set(request, timer);
    reply.raw.once('close', () => {
      if (!reply.raw.writableFinished) {
        budget.expired = true;
        for (const cancel of budget.cancel) cancel();
      }
      if (timers.has(request)) active -= 1;
      clearTimeout(timers.get(request));
      timers.delete(request);
    });
    requestBudget.run(budget, done);
  });
  server.addHook('onResponse', (request, _reply, done) => {
    if (timers.has(request)) active -= 1;
    clearTimeout(timers.get(request));
    timers.delete(request);
    done();
  });
}
