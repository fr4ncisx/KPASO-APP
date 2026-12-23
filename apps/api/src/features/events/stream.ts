import type { ServerResponse } from 'node:http';
import type { FastifyPluginAsync } from 'fastify';
import type { OperationalMetrics } from '../operations/metrics.ts';

declare module 'fastify' {
  interface FastifyInstance {
    eventBus: import('node:events').EventEmitter;
  }
}

type EventStreamOptions = { maxConnections?: number; maxConnectionsPerIp?: number; heartbeatIntervalMs?: number; metrics?: OperationalMetrics };
type PublicEventName = 'event.created' | 'event.vote_summary_changed' | 'event.moderation_changed';

const publicEventNames: PublicEventName[] = [
  'event.created',
  'event.vote_summary_changed',
  'event.moderation_changed',
];
const eventIdPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

export const eventStreamRoutes: FastifyPluginAsync<EventStreamOptions> = async (server, options) => {
  const maxConnections = options.maxConnections ?? 512;
  const maxConnectionsPerIp = options.maxConnectionsPerIp ?? 450;
  const heartbeatIntervalMs = options.heartbeatIntervalMs ?? 25_000;
  if (!Number.isInteger(maxConnections) || maxConnections < 1
    || !Number.isInteger(maxConnectionsPerIp) || maxConnectionsPerIp < 1
    || !Number.isInteger(heartbeatIntervalMs) || heartbeatIntervalMs < 1) {
    throw new Error('Invalid event stream limits');
  }

  const connections = new Map<ServerResponse, () => void>();
  const perIp = new Map<string, number>();
  const listeners = new Map<PublicEventName, (eventId: string) => void>();

  for (const eventName of publicEventNames) {
    const listener = (eventId: string) => {
      if (typeof eventId !== 'string' || !eventIdPattern.test(eventId)) return;
      const frame = `event: ${eventName}\ndata: ${JSON.stringify({ eventId })}\n\n`;
      for (const [response, cleanup] of connections) {
        if (response.destroyed || response.writableEnded) {
          cleanup();
          continue;
        }
        try {
          if (!response.write(frame)) response.destroy();
        } catch {
          response.destroy();
          cleanup();
        }
      }
    };
    listeners.set(eventName, listener);
    server.eventBus.on(eventName, listener);
  }

  server.get('/api/v1/stream', async (request, reply) => {
    const ip = request.ip.startsWith('::ffff:') ? request.ip.slice(7) : request.ip;
    if (connections.size >= maxConnections || (perIp.get(ip) ?? 0) >= maxConnectionsPerIp) {
      options.metrics?.sseConnectionRejected();
      return reply.code(503).header('cache-control', 'no-store').header('retry-after', '15')
        .send({ error: { code: 'TEMPORARILY_UNAVAILABLE' } });
    }

    reply.hijack();
    const response = reply.raw;
    let closed = false;
    const cleanup = () => {
      if (closed) return;
      closed = true;
      clearInterval(heartbeat);
      connections.delete(response);
      const remaining = (perIp.get(ip) ?? 1) - 1;
      if (remaining) perIp.set(ip, remaining);
      else perIp.delete(ip);
      options.metrics?.sseConnectionClosed();
      response.off('close', cleanup);
      response.off('error', cleanup);
    };
    connections.set(response, cleanup);
    perIp.set(ip, (perIp.get(ip) ?? 0) + 1);
    options.metrics?.sseConnectionOpened();
    response.on('close', cleanup);
    response.on('error', cleanup);
    response.socket?.setKeepAlive(true, 30_000);
    response.socket?.setTimeout(0);
    response.writeHead(200, {
      'content-type': 'text/event-stream; charset=utf-8',
      'cache-control': 'no-cache, no-transform',
      connection: 'keep-alive',
      'x-accel-buffering': 'no',
      'x-content-type-options': 'nosniff',
      'x-frame-options': 'DENY',
      'referrer-policy': 'no-referrer',
      'permissions-policy': 'geolocation=(self), camera=(), microphone=()',
    });
    response.write(`: connected\nretry: ${15000 + Math.floor(Math.random() * 5000)}\n\n`);
    const heartbeat = setInterval(() => {
      try {
        if (!response.write(': keep-alive\n\n')) response.destroy();
      } catch {
        response.destroy();
        cleanup();
      }
    }, heartbeatIntervalMs);
    heartbeat.unref();
  });

  server.addHook('onClose', async () => {
    for (const [response, cleanup] of connections) {
      cleanup();
      response.end();
    }
    for (const [eventName, listener] of listeners) {
      server.eventBus.removeListener(eventName, listener);
    }
  });
};
