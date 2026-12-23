import { EventEmitter } from 'node:events';
import Fastify from 'fastify';
import { afterEach, describe, expect, it } from 'vitest';
import { createOperationalMetrics } from '../operations/metrics.ts';
import { eventStreamRoutes } from './stream.ts';

let server: ReturnType<typeof Fastify> | undefined;
let reader: ReadableStreamDefaultReader<Uint8Array> | undefined;

afterEach(async () => {
  await reader?.cancel();
  reader = undefined;
  await server?.close();
  server = undefined;
});

async function startStreamServer(maxConnections = 1, maxConnectionsPerIp = 450) {
  const eventBus = new EventEmitter();
  const metrics = createOperationalMetrics();
  server = Fastify({ logger: false });
  server.decorate('eventBus', eventBus);
  server.register(eventStreamRoutes, { maxConnections, maxConnectionsPerIp, heartbeatIntervalMs: 10, metrics });
  await server.listen({ host: '127.0.0.1', port: 0 });
  const address = server.server.address();
  if (!address || typeof address === 'string') throw new Error('Stream server did not bind to TCP');
  return { eventBus, origin: `http://127.0.0.1:${address.port}`, metrics };
}

async function readUntil(target: ReadableStreamDefaultReader<Uint8Array>, marker: string) {
  const decoder = new TextDecoder();
  let text = '';
  while (!text.includes(marker)) {
    const result = await target.read();
    if (result.done) throw new Error('SSE connection closed before expected data');
    text += decoder.decode(result.value, { stream: true });
  }
  return text;
}

describe('public event stream', () => {
  it('limits a shared IP before global capacity and releases its slot on disconnect', async () => {
    const { origin } = await startStreamServer(2, 1);
    const first = await fetch(`${origin}/api/v1/stream`);
    reader = first.body!.getReader();
    const limited = await fetch(`${origin}/api/v1/stream`);
    if (limited.ok) await limited.body?.cancel();
    expect(limited.status).toBe(503);
    await reader.cancel();
    reader = undefined;
    await new Promise((resolve) => setTimeout(resolve, 30));
    const next = await fetch(`${origin}/api/v1/stream`);
    expect(next.status).toBe(200);
    reader = next.body!.getReader();
  });
  it('sends only approved notifications, heartbeats, enforces the limit, and releases the slot', async () => {
    const { eventBus, origin, metrics } = await startStreamServer();
    const eventId = 'd51f38ef-b5dc-48d2-ac3c-89a721cbeee3';
    const first = await fetch(`${origin}/api/v1/stream`);
    reader = first.body!.getReader();

    expect(first.status).toBe(200);
    expect(first.headers.get('content-type')).toBe('text/event-stream; charset=utf-8');
    expect(first.headers.get('cache-control')).toBe('no-cache, no-transform');
    expect(first.headers.get('x-content-type-options')).toBe('nosniff');
    expect(first.headers.get('x-frame-options')).toBe('DENY');
    expect(first.headers.get('referrer-policy')).toBe('no-referrer');
    expect(first.headers.get('permissions-policy')).toBe('geolocation=(self), camera=(), microphone=()');
    const initial = await readUntil(reader, ': connected');
    expect(initial).toContain(': connected');
    expect(initial).toMatch(/retry: 1[5-9]\d{3}/);

    eventBus.emit('event.created', eventId);
    expect(await readUntil(reader, 'event.created')).toContain(`data: {"eventId":"${eventId}"}`);
    eventBus.emit('event.vote_summary_changed', eventId);
    expect(await readUntil(reader, 'event.vote_summary_changed')).toContain(`data: {"eventId":"${eventId}"}`);
    eventBus.emit('event.moderation_changed', eventId);
    expect(await readUntil(reader, 'event.moderation_changed')).toContain(`data: {"eventId":"${eventId}"}`);
    eventBus.emit('event.report_created', eventId);
    expect(await readUntil(reader, ': keep-alive')).not.toContain('event.report_created');

    const limited = await fetch(`${origin}/api/v1/stream`);
    expect(limited.status).toBe(503);
    expect(limited.headers.get('retry-after')).toBe('15');
    expect(metrics.snapshot().sse_connections_current).toBe(1);
    expect(metrics.snapshot().sse_connection_rejections_total).toBe(1);
    await reader.cancel();
    reader = undefined;

    const recovered = await fetch(`${origin}/api/v1/stream`);
    expect(recovered.status).toBe(200);
    reader = recovered.body!.getReader();
    expect(metrics.snapshot().sse_connections_current).toBe(1);
  });
});
