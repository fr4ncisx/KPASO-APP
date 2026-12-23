import { describe, expect, it } from 'vitest';
import { readModeratorAuthConfig } from './auth-config.ts';

const localEnvironment = {
  OIDC_ISSUER: 'http://127.0.0.1:8181',
  OIDC_CLIENT_ID: 'kpaso-moderation',
  OIDC_CLIENT_SECRET: 'fixture-secret',
  AUTH_SIGNING_KEY: 'synthetic-signing-key-with-at-least-32-bytes',
  MODERATION_ORIGIN: 'http://moderation.localhost:5174',
  OIDC_REDIRECT_URI: 'http://moderation.localhost:5174/api/v1/admin/auth/callback',
  OIDC_POST_LOGOUT_REDIRECT_URI: 'http://moderation.localhost:5174/',
};

describe('moderator authentication configuration', () => {
  it('keeps routes disabled when no OIDC values are configured', () => {
    expect(readModeratorAuthConfig({})).toBeUndefined();
    expect(readModeratorAuthConfig({
      OIDC_ISSUER: '',
      OIDC_CLIENT_ID: '',
      OIDC_CLIENT_SECRET: '',
  AUTH_SIGNING_KEY: 'synthetic-signing-key-with-at-least-32-bytes',
      OIDC_REDIRECT_URI: '',
      OIDC_POST_LOGOUT_REDIRECT_URI: '',
    })).toBeUndefined();
  });

  it('accepts exact loopback URLs and selects development-only cookie names', () => {
    expect(readModeratorAuthConfig(localEnvironment)).toEqual({
      issuer: localEnvironment.OIDC_ISSUER,
      clientId: localEnvironment.OIDC_CLIENT_ID,
      clientSecret: localEnvironment.OIDC_CLIENT_SECRET,
      redirectUri: localEnvironment.OIDC_REDIRECT_URI,
      postLogoutRedirectUri: localEnvironment.OIDC_POST_LOGOUT_REDIRECT_URI,
      moderationOrigin: 'http://moderation.localhost:5174',
      secureCookies: false,
      sessionCookieName: 'kpaso_admin_dev',
      transactionCookieName: 'kpaso_admin_tx_dev',
      signingKey: localEnvironment.AUTH_SIGNING_KEY,
      refreshCookieName: 'kpaso_admin_refresh_dev',
      challengeCookieName: 'kpaso_admin_challenge_dev',
    });
  });

  it('accepts localhost subdomains for development containers', () => {
    expect(readModeratorAuthConfig({
      ...localEnvironment,
      OIDC_ISSUER: 'http://identity.localhost:8181',
    })).toMatchObject({ issuer: 'http://identity.localhost:8181' });
  });

  it('rejects partial configuration, insecure non-loopback URLs, and mismatched redirects', () => {
    expect(() => readModeratorAuthConfig({ OIDC_ISSUER: localEnvironment.OIDC_ISSUER })).toThrow();
    expect(() => readModeratorAuthConfig({
      ...localEnvironment,
      OIDC_ISSUER: 'http://identity.example/realms/kpaso',
    })).toThrow();
    expect(() => readModeratorAuthConfig({
      ...localEnvironment,
      OIDC_POST_LOGOUT_REDIRECT_URI: 'http://evil.example/',
    })).toThrow();
  });

  it('requires the callback and logout to use the dedicated moderation origin', () => {
    expect(() => readModeratorAuthConfig({
      ...localEnvironment,
      OIDC_REDIRECT_URI: 'http://127.0.0.1:5174/api/v1/admin/auth/callback',
    })).toThrow();
    expect(() => readModeratorAuthConfig({
      ...localEnvironment,
      MODERATION_ORIGIN: 'http://127.0.0.1:5174',
    })).toThrow();
  });

  it('requires HTTPS and host-only production cookie names', () => {
    const productionEnvironment = {
      ...localEnvironment,
      NODE_ENV: 'production',
      OIDC_ISSUER: 'https://accounts.google.com',
      MODERATION_ORIGIN: 'https://moderation.kpaso.example',
      OIDC_REDIRECT_URI: 'https://moderation.kpaso.example/api/v1/admin/auth/callback',
      OIDC_POST_LOGOUT_REDIRECT_URI: 'https://moderation.kpaso.example/',
    };

    expect(readModeratorAuthConfig(productionEnvironment)).toMatchObject({
      secureCookies: true,
      sessionCookieName: '__Host-kpaso_admin',
      transactionCookieName: '__Secure-kpaso_admin_tx',
    });
    expect(() => readModeratorAuthConfig({
      ...productionEnvironment,
      OIDC_REDIRECT_URI: localEnvironment.OIDC_REDIRECT_URI,
    })).toThrow();
    expect(() => readModeratorAuthConfig({
      ...productionEnvironment,
      OIDC_ISSUER: 'http://identity.localhost:8181',
    })).toThrow();
  });

  it('requires a separate signing key and rejects the retired realm issuer', () => {
    expect(() => readModeratorAuthConfig({ ...localEnvironment, AUTH_SIGNING_KEY: '' })).toThrow();
    expect(() => readModeratorAuthConfig({ ...localEnvironment, AUTH_SIGNING_KEY: 'short' })).toThrow();
    const reused = 'synthetic-secret-with-at-least-32-bytes';
    expect(() => readModeratorAuthConfig({ ...localEnvironment, OIDC_CLIENT_SECRET: reused, AUTH_SIGNING_KEY: reused })).toThrow();
    expect(() => readModeratorAuthConfig({ ...localEnvironment, OIDC_ISSUER: 'http://localhost:8080/realms/kpaso' })).toThrow();
  });
});
