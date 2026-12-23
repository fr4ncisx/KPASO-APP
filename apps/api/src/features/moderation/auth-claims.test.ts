import { describe, expect, it, vi } from 'vitest';
import { readModeratorAuthConfig } from './auth-config.ts';
import { isTrustedIdentity } from './auth-routes.ts';

const config = readModeratorAuthConfig({
  OIDC_ISSUER: 'https://accounts.google.com',
  OIDC_CLIENT_ID: 'kpaso-moderation',
  OIDC_CLIENT_SECRET: 'fixture-secret',
  AUTH_SIGNING_KEY: 'synthetic-signing-key-with-at-least-32-bytes',
  MODERATION_ORIGIN: 'https://moderation.kpaso.example',
  OIDC_REDIRECT_URI: 'https://moderation.kpaso.example/api/v1/admin/auth/callback',
  OIDC_POST_LOGOUT_REDIRECT_URI: 'https://moderation.kpaso.example/',
  NODE_ENV: 'production',
})!;

function trustedClaims() {
  const now = Math.floor(Date.now() / 1000);
  return {
    iss: config.issuer,
    aud: config.clientId,
    azp: config.clientId,
    sub: 'fixture-subject',
    email: 'synthetic@example.invalid',
    email_verified: true,
    auth_time: now,
    iat: now,
    exp: now + 300,
  };
}

describe('moderator ID token claims', () => {
  it('accepts a single-audience token with a verified email', () => {
    expect(isTrustedIdentity(trustedClaims(), config)).toBe(true);
  });

  it.each([
    { iss: 'https://other.example/realms/kpaso' },
    { aud: 'another-client' },
    { azp: 'another-client' },
    { email_verified: false },
    { sub: '' },
    { iat: Math.floor(Date.now() / 1000) - 301 },
  ])('rejects an invalid identity claim: %j', (override) => {
    expect(isTrustedIdentity({ ...trustedClaims(), ...override }, config)).toBe(false);
  });

  it('rejects an authentication time in the future', () => {
    expect(isTrustedIdentity({
      ...trustedClaims(),
      iat: Math.floor(Date.now() / 1000) + 60,
    }, config)).toBe(false);
  });

  it('requires the authorized party when a token has multiple audiences', () => {
    const claims = trustedClaims();
    const { azp, ...claimsWithoutAzp } = claims;
    expect(azp).toBe(config.clientId);
    expect(isTrustedIdentity({ ...claimsWithoutAzp, aud: [config.clientId, 'account'] }, config)).toBe(false);
    expect(isTrustedIdentity({ ...claims, aud: [config.clientId, 'account'] }, config)).toBe(true);
  });

  it('accepts the exact 300-second authentication age without accepting older authentication', () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-10-19T12:00:00.500Z'));
    try {
      const now = Math.floor(Date.now() / 1000);
      expect(isTrustedIdentity({ ...trustedClaims(), iat: now - 300 }, config)).toBe(true);
      expect(isTrustedIdentity({ ...trustedClaims(), iat: now - 301 }, config)).toBe(false);
    } finally {
      vi.useRealTimers();
    }
  });
});
