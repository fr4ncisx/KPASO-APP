import { afterEach, expect, it, vi } from 'vitest';
import { getModeratorSession, postSeverityCorrection } from './moderation-api.ts';

afterEach(() => vi.unstubAllGlobals());

it('renews an expired access token once before repeating a read', async () => {
  const fetcher = vi.fn()
    .mockResolvedValueOnce(new Response(JSON.stringify({ error: { code: 'AUTHENTICATION_REQUIRED' } }), { status: 401 }))
    .mockResolvedValueOnce(new Response(JSON.stringify({ refreshed: true })))
    .mockResolvedValueOnce(new Response(JSON.stringify({ role: 'moderator' })));
  vi.stubGlobal('fetch', fetcher);
  expect(await getModeratorSession(new AbortController().signal)).toEqual({ role: 'moderator' });
  expect(fetcher.mock.calls.map(([path]) => path)).toEqual(['/api/v1/admin/auth/session', '/api/v1/admin/auth/refresh', '/api/v1/admin/auth/session']);
});

it('checks the session before a mutation and never retries an uncertain write', async () => {
  const fetcher = vi.fn().mockResolvedValueOnce(new Response(JSON.stringify({ role: 'moderator' })))
    .mockRejectedValueOnce(new TypeError('Synthetic response loss'));
  vi.stubGlobal('fetch', fetcher);
  await expect(postSeverityCorrection('synthetic-id', 'high', 'new_context')).rejects.toThrow('Synthetic response loss');
  expect(fetcher.mock.calls.map(([path]) => path)).toEqual(['/api/v1/admin/auth/session', '/api/v1/admin/events/synthetic-id/severity']);
});
