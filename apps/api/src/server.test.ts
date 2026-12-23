import type { Pool } from 'pg';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { readModeratorAuthConfig } from './features/moderation/auth-config.ts';
import { buildServer } from './server.ts';

const servers: ReturnType<typeof buildServer>[] = [];

afterEach(async () => {
  await Promise.all(servers.splice(0).map((server) => server.close()));
  vi.unstubAllEnvs();
});

describe('operational health', () => {
  it('confirms HTTP availability without exposing internal details', async () => {
    const server = buildServer();
    servers.push(server);

    const response = await server.inject('/api/health');

    expect(response.statusCode).toBe(200);
    expect(response.json()).toEqual({ status: 'ok' });
    expect(response.headers['content-type']).toContain('application/json');
    expect(response.headers['x-content-type-options']).toBe('nosniff');
    expect(response.headers['x-frame-options']).toBe('DENY');
    expect(response.headers['referrer-policy']).toBe('no-referrer');
    expect(response.headers['content-security-policy']).toContain("default-src 'none'");
    expect(response.headers['strict-transport-security']).toBeUndefined();
  });

  it('adds HSTS only when production is explicitly configured', async () => {
    vi.stubEnv('NODE_ENV', 'production');
    const server = buildServer();
    servers.push(server);

    const response = await server.inject('/api/health');

    expect(response.headers['strict-transport-security']).toBe('max-age=31536000');
  });

  it('does not expose an events endpoint before the feature exists', async () => {
    const server = buildServer();
    servers.push(server);

    const response = await server.inject('/api/v1/events');

    expect(response.statusCode).toBe(404);
  });

  it('keeps moderation authentication routes closed until server configuration is present', async () => {
    const server = buildServer();
    servers.push(server);

    const response = await server.inject('/api/v1/admin/auth/login');

    expect(response.statusCode).toBe(404);
  });

  it('rate limits all moderator authentication requests by effective IP', async () => {
    const config = readModeratorAuthConfig({
      OIDC_ISSUER: 'http://127.0.0.1:8181',
      OIDC_CLIENT_ID: 'kpaso-moderation',
      OIDC_CLIENT_SECRET: 'fixture-secret',
      AUTH_SIGNING_KEY: 'synthetic-signing-key-with-at-least-32-bytes',
      MODERATION_ORIGIN: 'http://moderation.localhost:5174',
      OIDC_REDIRECT_URI: 'http://moderation.localhost:5174/api/v1/admin/auth/callback',
      OIDC_POST_LOGOUT_REDIRECT_URI: 'http://moderation.localhost:5174/',
    });
    const pool = { query: vi.fn() } as unknown as Pool;
    const server = buildServer({ logger: false }, { moderatorAuth: { config: config!, pool } });
    servers.push(server);

    for (let attempt = 0; attempt < 60; attempt += 1) {
      expect((await server.inject({
        method: 'GET',
        url: '/api/v1/admin/auth/session',
        headers: { host: 'moderation.localhost:5174' },
        remoteAddress: '198.51.100.10',
      })).statusCode).toBe(401);
    }
    const limited = await server.inject({
      method: 'GET',
      url: '/api/v1/admin/auth/session',
      headers: { host: 'moderation.localhost:5174' },
      remoteAddress: '198.51.100.10',
    });

    expect(limited.statusCode).toBe(429);
    expect(limited.headers['retry-after']).toBe('60');
    expect(limited.json()).toMatchObject({ error: { code: 'RATE_LIMITED' } });
    expect(pool.query).not.toHaveBeenCalled();
  });

  it('does not expose moderator APIs through the public hostname', async () => {
    const config = readModeratorAuthConfig({
      OIDC_ISSUER: 'http://127.0.0.1:8181',
      OIDC_CLIENT_ID: 'kpaso-moderation',
      OIDC_CLIENT_SECRET: 'fixture-secret',
      AUTH_SIGNING_KEY: 'synthetic-signing-key-with-at-least-32-bytes',
      MODERATION_ORIGIN: 'http://moderation.localhost:5174',
      OIDC_REDIRECT_URI: 'http://moderation.localhost:5174/api/v1/admin/auth/callback',
      OIDC_POST_LOGOUT_REDIRECT_URI: 'http://moderation.localhost:5174/',
    });
    const server = buildServer({ logger: false }, {
      moderatorAuth: { config: config!, pool: { query: vi.fn() } as unknown as Pool },
    });
    servers.push(server);

    const publicResponse = await server.inject({
      url: '/api/v1/admin/auth/session',
      headers: { host: '127.0.0.1:5174' },
    });
    const publicLogin = await server.inject({
      url: '/api/v1/admin/auth/login',
      headers: { host: '127.0.0.1:5174' },
    });
    const wrongModeratorPort = await server.inject({
      url: '/api/v1/admin/auth/session',
      headers: { host: 'moderation.localhost:5175' },
    });
    const moderatorResponse = await server.inject({
      url: '/api/v1/admin/auth/session',
      headers: { host: 'moderation.localhost:5174' },
    });

    expect(publicResponse.statusCode).toBe(404);
    expect(publicLogin.statusCode).toBe(404);
    expect(wrongModeratorPort.statusCode).toBe(404);
    expect(moderatorResponse.statusCode).toBe(401);
  });
});
