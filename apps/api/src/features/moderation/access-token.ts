import { SignJWT, jwtVerify } from 'jose';
import { decodeSessionToken } from './session-token.ts';

export async function createAccessToken(session: Buffer, key: string, issuer: string, lifetime = 300) {
  return new SignJWT({})
    .setProtectedHeader({ alg: 'HS256', typ: 'JWT' })
    .setIssuer(issuer).setAudience('kpaso-moderation').setSubject(session.toString('base64url'))
    .setIssuedAt().setExpirationTime(Math.floor(Date.now() / 1000) + lifetime)
    .sign(new TextEncoder().encode(key));
}

export async function readAccessToken(value: string | undefined, key: string, issuer: string) {
  if (!value || value.length > 2048) return undefined;
  try {
    const { payload } = await jwtVerify(value, new TextEncoder().encode(key), {
      algorithms: ['HS256'], typ: 'JWT', issuer, audience: 'kpaso-moderation',
      requiredClaims: ['sub', 'iat', 'exp'], maxTokenAge: 300,
    });
    return decodeSessionToken(payload.sub);
  } catch {
    return undefined;
  }
}
