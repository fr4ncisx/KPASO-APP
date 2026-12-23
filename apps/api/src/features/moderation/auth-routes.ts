import { createHash, createHmac, randomBytes, randomInt, timingSafeEqual } from 'node:crypto';
import type { FastifyPluginAsync, FastifyReply, FastifyRequest } from 'fastify';
import type { Pool } from 'pg';
import * as oidc from 'openid-client';
import { createAuthRateLimit } from './auth-rate-limit.ts';
import type { ModeratorAuthConfig } from './auth-config.ts';
import { ModeratorAuthRepository } from './auth-repository.ts';
import { decodeSessionToken, hashSessionToken } from './session-token.ts';
import { createAccessToken, readAccessToken } from './access-token.ts';

type ModeratorAuthOptions = {
  config: ModeratorAuthConfig;
  pool: Pool;
  sendEmailCode?: (message: { to: string; code: string }, signal: AbortSignal) => Promise<void>;
};

type CallbackQuery = {
  code?: string;
  state?: string;
  iss?: string;
  error?: string;
  error_description?: string;
  error_uri?: string;
  session_state?: string;
};

const callbackPath = '/api/v1/admin/auth/callback';
const errorSchema = {
  type: 'object',
  additionalProperties: false,
  required: ['error'],
  properties: {
    error: {
      type: 'object',
      additionalProperties: false,
      required: ['code'],
      properties: { code: { type: 'string' } },
    },
  },
} as const;

function digest(value: Buffer | string) {
  return createHash('sha256').update(value).digest();
}

function equalDigest(left: Buffer, right: Buffer) {
  return left.length === right.length && timingSafeEqual(left, right);
}

function setPrivateHeaders(reply: FastifyReply) {
  return reply.header('cache-control', 'no-store').header('pragma', 'no-cache').header('referrer-policy', 'no-referrer');
}

function sendError(reply: FastifyReply, statusCode: number, code: string) {
  const path = reply.request.url.split('?')[0];
  if (reply.request.method === 'GET' && (path === '/api/v1/admin/auth/login' || path === callbackPath)
    && reply.request.headers.accept?.includes('text/html') && !reply.request.headers.accept.includes('application/json')) {
    return reply.redirect(`/?auth_error=${encodeURIComponent(code)}`, 303);
  }
  return reply.code(statusCode).send({ error: { code } });
}

function isProviderUnavailable(error: unknown) {
  return error instanceof TypeError || (error instanceof Error && ['AbortError', 'TimeoutError'].includes(error.name));
}

export function isTrustedIdentity(claims: ReturnType<oidc.TokenEndpointResponseHelpers['claims']>, config: ModeratorAuthConfig) {
  if (!claims) return false;
  const audiences = Array.isArray(claims.aud) ? claims.aud : [claims.aud];
  const now = Math.floor(Date.now() / 1000);
  return claims.iss === config.issuer
    && audiences.includes(config.clientId)
    && (audiences.length === 1 || claims.azp === config.clientId)
    && (claims.azp === undefined || claims.azp === config.clientId)
    && typeof claims.sub === 'string'
    && claims.sub.length > 0
    && claims.sub.length <= 512
    && claims.email_verified === true
    && typeof claims.email === 'string'
    && claims.email.length <= 254
    && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(claims.email)
    && typeof claims.iat === 'number'
    && Number.isInteger(claims.iat)
    && claims.iat <= now + 30
    && claims.iat >= now - 300;
}

function setCookieOptions(secure: boolean) {
  return { httpOnly: true, secure, sameSite: 'lax' as const };
}

export const moderatorAuthRoutes: FastifyPluginAsync<ModeratorAuthOptions> = async (server, { config, pool, sendEmailCode }) => {
  let providerPromise: Promise<oidc.Configuration> | undefined;
  const rateLimit = createAuthRateLimit();
  const limitAuthentication = async (request: FastifyRequest, reply: FastifyReply) => {
    setPrivateHeaders(reply);
    const result = rateLimit.record(request.ip);
    if (result.status === 'unavailable') {
      server.operationalMetrics.rateLimitCapacityRejected();
      reply.header('retry-after', '30');
      return sendError(reply, 503, 'TEMPORARILY_UNAVAILABLE');
    }
    if (result.status === 'limited') {
      reply.header('retry-after', String(result.retryAfter));
      return sendError(reply, 429, 'RATE_LIMITED');
    }
  };
  const getProvider = () => {
    if (!providerPromise) {
      providerPromise = oidc.discovery(
        new URL(config.issuer),
        config.clientId,
        { client_secret: config.clientSecret, id_token_signed_response_alg: 'RS256' },
        undefined,
        {
          execute: [
            ...(!config.secureCookies ? [oidc.allowInsecureRequests] : []),
            oidc.enableNonRepudiationChecks,
          ],
          timeout: 10,
        },
      ).catch((error: unknown) => {
        providerPromise = undefined;
        throw error;
      });
    }
    return providerPromise;
  };
  const repository = new ModeratorAuthRepository(pool);
  server.addContentTypeParser('application/x-www-form-urlencoded', { parseAs: 'string' }, (_request, body, done) => {
    if (body.length) {
      const error = Object.assign(new Error('Logout request body is not supported.'), { statusCode: 400 });
      done(error);
      return;
    }
    done(null, {});
  });
  const cookieDefaults = setCookieOptions(config.secureCookies);
  const transactionCookieOptions = {
    ...cookieDefaults,
    path: callbackPath,
    maxAge: 300,
  };
  const clearTransactionCookie = (reply: FastifyReply) => reply.clearCookie(config.transactionCookieName, transactionCookieOptions);
  const clearSessionCookie = (reply: FastifyReply) => reply.clearCookie(config.sessionCookieName, { ...cookieDefaults, path: '/' });
  const clearRefreshCookie = (reply: FastifyReply) => reply.clearCookie(config.refreshCookieName, { ...cookieDefaults, path: '/' });
  const clearChallengeCookie = (reply: FastifyReply) => reply.clearCookie(config.challengeCookieName, { ...cookieDefaults, path: '/' });
  const codeHash = (binding: string, code: string) => createHmac('sha256', config.signingKey).update(`email-code:${binding}:${code}`).digest();
  const setSessionCookies = async (reply: FastifyReply, sessionHash: Buffer, refresh: Buffer) => {
    reply.setCookie(config.sessionCookieName, await createAccessToken(sessionHash, config.signingKey, config.moderationOrigin), { ...cookieDefaults, path: '/', maxAge: 300 });
    reply.setCookie(config.refreshCookieName, refresh.toString('base64url'), { ...cookieDefaults, path: '/', maxAge: 8 * 60 * 60 });
  };

  server.get('/api/v1/admin/auth/login', { onRequest: limitAuthentication }, async (_request, reply) => {
    setPrivateHeaders(reply);
    if (!sendEmailCode) return sendError(reply, 503, 'EMAIL_DELIVERY_UNAVAILABLE');
    try {
      const provider = await getProvider();
      const state = oidc.randomState();
      const nonce = oidc.randomNonce();
      const codeVerifier = oidc.randomPKCECodeVerifier();
      const browserBinding = randomBytes(32).toString('base64url');
      try {
        await repository.createLoginTransaction(digest(state), digest(browserBinding), nonce, codeVerifier);
      } catch {
        server.operationalMetrics.databaseFailure();
        throw new Error('Login transaction could not be stored');
      }
      const authorizationUrl = oidc.buildAuthorizationUrl(provider, {
        redirect_uri: config.redirectUri,
        response_type: 'code',
        scope: 'openid email',
        state,
        nonce,
        code_challenge: await oidc.calculatePKCECodeChallenge(codeVerifier),
        code_challenge_method: 'S256',
      });
      reply.setCookie(config.transactionCookieName, browserBinding, transactionCookieOptions);
      return reply.redirect(authorizationUrl.href, 302);
    } catch {
      return sendError(reply, 503, 'TEMPORARILY_UNAVAILABLE');
    }
  });

  server.get('/api/v1/admin/auth/callback', {
    schema: {
      response: { 400: errorSchema, 403: errorSchema, 429: errorSchema, 503: errorSchema },
    },
    onRequest: limitAuthentication,
  }, async (request, reply) => {
    setPrivateHeaders(reply);
    const browserBinding = request.cookies[config.transactionCookieName];
    if (!browserBinding) {
      clearTransactionCookie(reply);
      return sendError(reply, 400, 'INVALID_AUTHENTICATION_RESPONSE');
    }

    let transaction;
    try {
      transaction = await repository.consumeLoginTransaction(digest(browserBinding));
    } catch {
      server.operationalMetrics.databaseFailure();
      clearTransactionCookie(reply);
      return sendError(reply, 503, 'TEMPORARILY_UNAVAILABLE');
    }
    clearTransactionCookie(reply);

    const callbackRequestUrl = request.raw.url ?? '';
    let callbackUrl: URL;
    try {
      if (callbackRequestUrl.length > 8_192) throw new Error('Invalid callback URL');
      callbackUrl = new URL(callbackRequestUrl, config.moderationOrigin);
    } catch {
      return sendError(reply, 400, 'INVALID_AUTHENTICATION_RESPONSE');
    }
    const queryLimits: Record<keyof CallbackQuery, number> = {
      code: 4096,
      state: 128,
      iss: 2048,
      error: 128,
      error_description: 2048,
      error_uri: 2048,
      session_state: 2048,
    };
    const callbackQuery: Partial<Record<keyof CallbackQuery, string>> = {};
    let validQuery = true;
    for (const [key, value] of callbackUrl.searchParams) {
      if (!Object.hasOwn(queryLimits, key)) {
        if (key.length > 128 || value.length > 2048) validQuery = false;
        continue;
      }
      if (Object.hasOwn(callbackQuery, key)) {
        validQuery = false;
        continue;
      }
      const queryKey = key as keyof CallbackQuery;
      if (value.length > queryLimits[queryKey]
        || (['code', 'state', 'iss', 'error'].includes(queryKey) && value.length === 0)) {
        validQuery = false;
        continue;
      }
      callbackQuery[queryKey] = value;
    }
    const state = callbackQuery.state;
    if (!validQuery || !transaction || !state || !equalDigest(transaction.stateHash, digest(state))) {
      return sendError(reply, 400, 'INVALID_AUTHENTICATION_RESPONSE');
    }
    if (callbackQuery.error || !callbackQuery.code || (callbackQuery.iss && callbackQuery.iss !== config.issuer)) {
      return sendError(reply, 400, 'INVALID_AUTHENTICATION_RESPONSE');
    }

    const authorizationResponseUrl = new URL(config.redirectUri);
    authorizationResponseUrl.search = callbackUrl.search;
    let provider: oidc.Configuration;
    try {
      provider = await getProvider();
    } catch {
      return sendError(reply, 503, 'TEMPORARILY_UNAVAILABLE');
    }
    let claims: ReturnType<oidc.TokenEndpointResponseHelpers['claims']>;
    try {
      const tokens = await oidc.authorizationCodeGrant(provider, authorizationResponseUrl, {
        pkceCodeVerifier: transaction.codeVerifier,
        expectedState: state,
        expectedNonce: transaction.nonce,
        idTokenExpected: true,
      });
      claims = tokens.claims();
    } catch (error) {
      return sendError(reply, isProviderUnavailable(error) ? 503 : 400, isProviderUnavailable(error)
        ? 'TEMPORARILY_UNAVAILABLE'
        : 'INVALID_AUTHENTICATION_RESPONSE');
    }
    if (!claims || !isTrustedIdentity(claims, config)) return sendError(reply, 400, 'INVALID_AUTHENTICATION_RESPONSE');

    if (!sendEmailCode) return sendError(reply, 503, 'EMAIL_DELIVERY_UNAVAILABLE');
    const binding = randomBytes(32).toString('base64url');
    const code = randomInt(0, 1_000_000).toString().padStart(6, '0');
    try {
      const result = await repository.createEmailChallenge(digest(binding), codeHash(binding, code), config.issuer, claims.sub as string);
      if (result === 'unauthorized') return sendError(reply, 403, 'FORBIDDEN');
      if (result === 'limited') return reply.header('retry-after', '60').code(429).send({ error: { code: 'RATE_LIMITED' } });
      const deadline = AbortSignal.timeout(8_000);
      await Promise.race([
        sendEmailCode({ to: claims.email as string, code }, deadline),
        new Promise<never>((_resolve, reject) => deadline.addEventListener('abort', () => reject(new Error('Email delivery timed out')), { once: true })),
      ]);
    } catch {
      return sendError(reply, 503, 'TEMPORARILY_UNAVAILABLE');
    }
    reply.setCookie(config.challengeCookieName, binding, { ...cookieDefaults, path: '/', maxAge: 300 });
    return reply.redirect(`${config.moderationOrigin}/`, 303);
  });

  server.post<{ Body: { code: string } }>('/api/v1/admin/auth/verify', {
    bodyLimit: 128, onRequest: limitAuthentication,
    schema: { body: { type: 'object', additionalProperties: false, required: ['code'], properties: { code: { type: 'string', pattern: '^[0-9]{6}$' } } } },
  }, async (request, reply) => {
    if (request.headers.origin !== config.moderationOrigin) return sendError(reply, 403, 'FORBIDDEN');
    const binding = request.cookies[config.challengeCookieName];
    if (!decodeSessionToken(binding)) return sendError(reply, 400, 'INVALID_EMAIL_CODE');
    const sessionHash = hashSessionToken(randomBytes(32));
    const refresh = randomBytes(32);
    try {
      const role = await repository.completeEmailChallenge(digest(binding!), codeHash(binding!, request.body.code), sessionHash, hashSessionToken(refresh));
      if (!role) return sendError(reply, 400, 'INVALID_EMAIL_CODE');
      clearChallengeCookie(reply);
      await setSessionCookies(reply, sessionHash, refresh);
      return reply.send({ role });
    } catch { return sendError(reply, 503, 'TEMPORARILY_UNAVAILABLE'); }
  });

  server.post('/api/v1/admin/auth/refresh', { bodyLimit: 1, onRequest: limitAuthentication }, async (request, reply) => {
    if (request.headers.origin !== config.moderationOrigin) return sendError(reply, 403, 'FORBIDDEN');
    if (request.body !== undefined) return sendError(reply, 400, 'VALIDATION_ERROR');
    const previous = decodeSessionToken(request.cookies[config.refreshCookieName]);
    if (!previous) return sendError(reply, 401, 'AUTHENTICATION_REQUIRED');
    try {
      const next = randomBytes(32);
      const sessionHash = await repository.rotateRefreshToken(hashSessionToken(previous), hashSessionToken(next));
      if (!sessionHash) { clearSessionCookie(reply); clearRefreshCookie(reply); return sendError(reply, 401, 'AUTHENTICATION_REQUIRED'); }
      await setSessionCookies(reply, sessionHash, next);
      return reply.send({ refreshed: true });
    } catch { return sendError(reply, 503, 'TEMPORARILY_UNAVAILABLE'); }
  });

  server.get('/api/v1/admin/auth/session', {
    schema: {
      response: {
        200: {
          type: 'object',
          additionalProperties: false,
          required: ['role'],
          properties: { role: { type: 'string', enum: ['moderator', 'admin'] } },
        },
        401: errorSchema,
        429: errorSchema,
        503: errorSchema,
      },
    },
    onRequest: limitAuthentication,
  }, async (request, reply) => {
    setPrivateHeaders(reply);
    const sessionToken = await readAccessToken(request.cookies[config.sessionCookieName], config.signingKey, config.moderationOrigin);
    if (!sessionToken) {
      clearSessionCookie(reply);
      const binding = request.cookies[config.challengeCookieName];
      try {
        if (decodeSessionToken(binding) && await repository.hasEmailChallenge(digest(binding!))) return sendError(reply, 401, 'EMAIL_VERIFICATION_REQUIRED');
      } catch { return sendError(reply, 503, 'TEMPORARILY_UNAVAILABLE'); }
      return sendError(reply, 401, 'AUTHENTICATION_REQUIRED');
    }
    try {
      const role = await repository.getActiveSessionRole(sessionToken);
      if (!role) {
        clearSessionCookie(reply);
        return sendError(reply, 401, 'AUTHENTICATION_REQUIRED');
      }
      return reply.send({ role });
    } catch {
      server.operationalMetrics.databaseFailure();
      return sendError(reply, 503, 'TEMPORARILY_UNAVAILABLE');
    }
  });

  server.post('/api/v1/admin/auth/logout', {
    bodyLimit: 1,
    schema: { response: { 303: { type: 'null' }, 403: errorSchema, 429: errorSchema, 503: errorSchema } },
    onRequest: limitAuthentication,
  }, async (request, reply) => {
    setPrivateHeaders(reply);
    if (request.headers.origin !== config.moderationOrigin) return sendError(reply, 403, 'FORBIDDEN');

    const sessionToken = await readAccessToken(request.cookies[config.sessionCookieName], config.signingKey, config.moderationOrigin);
    try {
      if (sessionToken) await repository.revokeSession(sessionToken);
      const refresh = decodeSessionToken(request.cookies[config.refreshCookieName]);
      if (refresh) await pool.query('DELETE FROM admin_sessions WHERE token_hash IN (SELECT session_hash FROM admin_refresh_tokens WHERE token_hash=$1)', [hashSessionToken(refresh)]);
    } catch {
      server.operationalMetrics.databaseFailure();
      clearSessionCookie(reply);
      clearRefreshCookie(reply);
      clearChallengeCookie(reply);
      clearTransactionCookie(reply);
      return sendError(reply, 503, 'TEMPORARILY_UNAVAILABLE');
    }
    clearSessionCookie(reply);
    clearRefreshCookie(reply);
    clearChallengeCookie(reply);
    clearTransactionCookie(reply);

    return reply.redirect(config.postLogoutRedirectUri, 303);
  });
};
