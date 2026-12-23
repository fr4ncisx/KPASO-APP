import { afterEach, expect, it, vi } from 'vitest';
import { fetchJson } from './fetch-json.ts';

afterEach(() => { vi.unstubAllGlobals(); });

it('cancels a request that never returns without retrying', async () => {
  const fetch = vi.fn((_path, options: RequestInit) => new Promise((_resolve, reject) => {
    options.signal?.addEventListener('abort', () => reject(options.signal?.reason), { once: true });
  }));
  vi.stubGlobal('fetch', fetch);
  await expect(fetchJson('/api/v1/events', {}, 20)).rejects.toBeInstanceOf(TypeError);
  expect(fetch).toHaveBeenCalledTimes(1);
});

it('keeps the deadline active while consuming the response body', async () => {
  vi.stubGlobal('fetch', vi.fn(async (_path, options: RequestInit) => ({
    ok: true,
    json: () => new Promise((_resolve, reject) => {
      options.signal?.addEventListener('abort', () => reject(options.signal?.reason), { once: true });
    }),
  })));
  await expect(fetchJson('/api/v1/events', {}, 20)).rejects.toBeInstanceOf(TypeError);
});

it('preserves caller cancellation and does not start an already cancelled request', async () => {
  const controller = new AbortController();
  controller.abort();
  const fetch = vi.fn();
  vi.stubGlobal('fetch', fetch);
  await expect(fetchJson('/api/v1/events', { signal: controller.signal })).rejects.toBe(controller.signal.reason);
  expect(fetch).not.toHaveBeenCalled();
});

it('returns parsed JSON and tolerates malformed error bodies', async () => {
  vi.stubGlobal('fetch', vi.fn().mockResolvedValueOnce(Response.json({ items: [] }))
    .mockResolvedValueOnce(new Response('unavailable', { status: 503 })));
  expect((await fetchJson('/api/v1/events')).body).toEqual({ items: [] });
  expect((await fetchJson('/api/v1/events')).body).toBeNull();
});
