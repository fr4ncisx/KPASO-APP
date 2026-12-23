import { describe, expect, it } from 'vitest';
import { assertSeparateOrigins, readOperationsMetricsToken, readPublicOrigin } from './main-config.ts';

describe('public origin configuration', () => {
  it('uses loopback HTTP only when running outside production', () => {
    expect(readPublicOrigin({})).toBe('http://127.0.0.1:5174');
  });

  it('requires HTTPS and an explicit origin in production', () => {
    expect(readPublicOrigin({ NODE_ENV: 'production', PUBLIC_ORIGIN: 'https://kpaso.example' }))
      .toBe('https://kpaso.example');
    expect(() => readPublicOrigin({ NODE_ENV: 'production' })).toThrow();
    expect(() => readPublicOrigin({ NODE_ENV: 'production', PUBLIC_ORIGIN: 'http://kpaso.example' })).toThrow();
  });

  it('accepts only an origin without credentials, path, query or fragment', () => {
    expect(readPublicOrigin({ PUBLIC_ORIGIN: 'http://127.0.0.1:5174/' })).toBe('http://127.0.0.1:5174');
    expect(() => readPublicOrigin({ PUBLIC_ORIGIN: 'https://kpaso.example/path' })).toThrow();
    expect(() => readPublicOrigin({ PUBLIC_ORIGIN: 'https://user@kpaso.example' })).toThrow();
    expect(() => readPublicOrigin({ PUBLIC_ORIGIN: 'https://kpaso.example?redirect=/' })).toThrow();
    expect(() => readPublicOrigin({ PUBLIC_ORIGIN: 'http://kpaso.example' })).toThrow();
    expect(readPublicOrigin({ PUBLIC_ORIGIN: 'http://127.0.0.1:3001' })).toBe('http://127.0.0.1:3001');
  });
});

describe('public and moderator origins', () => {
  it('requires moderation to use a different hostname', () => {
    expect(() => assertSeparateOrigins('http://127.0.0.1:5174', 'http://moderation.localhost:5174')).not.toThrow();
    expect(() => assertSeparateOrigins('https://kpaso.example', 'https://moderation.kpaso.example')).not.toThrow();
    expect(() => assertSeparateOrigins('http://127.0.0.1:5174', 'http://127.0.0.1:5175')).toThrow();
    expect(() => assertSeparateOrigins('https://kpaso.example', 'https://admin.kpaso.example')).toThrow();
  });
});

describe('operations metrics token configuration', () => {
  it('keeps metrics disabled when the token is missing', () => {
    expect(readOperationsMetricsToken({})).toBeUndefined();
    expect(readOperationsMetricsToken({ OPERATIONS_METRICS_TOKEN: '  ' })).toBeUndefined();
  });

  it('accepts a 32-byte base64url token and rejects weak or malformed values', () => {
    const token = Buffer.alloc(32, 7).toString('base64url');
    expect(readOperationsMetricsToken({ OPERATIONS_METRICS_TOKEN: token })).toBe(token);
    expect(() => readOperationsMetricsToken({ OPERATIONS_METRICS_TOKEN: 'weak-token' })).toThrow();
    expect(() => readOperationsMetricsToken({ OPERATIONS_METRICS_TOKEN: `${token}=` })).toThrow();
  });
});
