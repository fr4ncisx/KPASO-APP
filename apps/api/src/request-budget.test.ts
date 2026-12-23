import { afterEach, expect, it } from 'vitest';
import { buildServer } from './server.ts';

let server: ReturnType<typeof buildServer> | undefined;
afterEach(async () => { await server?.close(); });

it('ends an operation that exceeds the read budget with a controlled unavailable response', async () => {
  server = buildServer({ logger: false });
  server.get('/slow-fixture', async () => {
    await new Promise((resolve) => setTimeout(resolve, 3200));
    return { late: true };
  });
  const started = performance.now();
  const response = await server.inject('/slow-fixture');
  expect(response.statusCode).toBe(503);
  expect(response.json()).toEqual({ error: { code: 'TEMPORARILY_UNAVAILABLE' } });
  expect(performance.now() - started).toBeLessThan(4200);
});

it('bounds simultaneous operations and returns capacity after completed requests', async () => {
  server = buildServer({ logger: false });
  const gate = Promise.withResolvers<void>();
  const admitted = Promise.withResolvers<void>();
  let count = 0;
  server.get('/capacity-fixture', async () => {
    if (++count === 512) admitted.resolve();
    await gate.promise;
    return { ready: true };
  });
  const pending = Array.from({ length: 512 }, () => server!.inject('/capacity-fixture'));
  try {
    await admitted.promise;
    const rejected = await server.inject('/capacity-fixture');
    expect(rejected.statusCode).toBe(503);
    expect(rejected.headers['retry-after']).toBe('1');
  } finally { gate.resolve(); await Promise.all(pending); }
  expect((await server.inject('/capacity-fixture')).statusCode).toBe(200);
});
