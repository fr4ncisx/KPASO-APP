import { createHash, randomUUID } from 'node:crypto';
import Fastify from 'fastify';
import { exportJWK, generateKeyPair, SignJWT } from 'jose';

export async function createGoogleFixture() {
  const server = Fastify({ logger: false });
  const { publicKey, privateKey } = await generateKeyPair('RS256');
  const jwk = { ...await exportJWK(publicKey), kid: 'synthetic-key', alg: 'RS256', use: 'sig' };
  const codes = new Map<string, { nonce: string; challenge: string; redirect: string }>();
  const claims: Record<string, unknown> = {};
  const controls = { invalidSignature: false };
  let issuer = '';
  server.addContentTypeParser('application/x-www-form-urlencoded', { parseAs: 'string' }, (_request, body, done) => done(null, new URLSearchParams(String(body))));
  server.get('/.well-known/openid-configuration', async () => ({
    issuer, authorization_endpoint: `${issuer}/authorize`, token_endpoint: `${issuer}/token`, jwks_uri: `${issuer}/jwks`,
    response_types_supported: ['code'], subject_types_supported: ['public'], id_token_signing_alg_values_supported: ['RS256'],
    token_endpoint_auth_methods_supported: ['client_secret_post'], code_challenge_methods_supported: ['S256'],
  }));
  server.get('/jwks', async () => ({ keys: [jwk] }));
  server.get<{ Querystring: Record<string, string> }>('/authorize', async (request, reply) => {
    const q = request.query;
    if (q.client_id !== 'synthetic-client' || q.code_challenge_method !== 'S256') return reply.code(400).send({ error: 'invalid_request' });
    const code = randomUUID();
    codes.set(code, { nonce: q.nonce!, challenge: q.code_challenge!, redirect: q.redirect_uri! });
    const callback = new URL(q.redirect_uri!);
    callback.search = new URLSearchParams({ code, state: q.state!, iss: issuer }).toString();
    return reply.redirect(callback.href);
  });
  server.post<{ Body: URLSearchParams }>('/token', async (request, reply) => {
    const code = request.body.get('code') ?? '';
    const transaction = codes.get(code);
    codes.delete(code);
    if (!transaction || request.body.get('client_secret') !== 'synthetic-client-secret'
      || request.body.get('redirect_uri') !== transaction.redirect
      || createHash('sha256').update(request.body.get('code_verifier') ?? '').digest('base64url') !== transaction.challenge) {
      return reply.code(400).send({ error: 'invalid_grant' });
    }
    const now = Math.floor(Date.now() / 1000);
    let token = await new SignJWT({ iss: issuer, sub: 'synthetic-subject', aud: 'synthetic-client', iat: now, exp: now+300,
      nonce: transaction.nonce, email: 'synthetic@example.invalid', email_verified: true, ...claims })
      .setProtectedHeader({ alg: 'RS256', kid: 'synthetic-key' }).sign(privateKey);
    if (controls.invalidSignature) {
      const parts = token.split('.');
      parts[2] = (parts[2]!.startsWith('A') ? 'B' : 'A') + parts[2]!.slice(1);
      token = parts.join('.');
    }
    return { access_token: 'synthetic-provider-access', token_type: 'Bearer', id_token: token };
  });
  issuer = await server.listen({ host: '127.0.0.1', port: 0 });
  return { issuer, claims, controls, close: () => server.close() };
}
