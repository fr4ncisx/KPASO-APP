import { randomBytes } from 'node:crypto';
import { expect, it } from 'vitest';
import { createAccessToken, readAccessToken } from './access-token.ts';

const key = 'synthetic-signing-key-with-at-least-32-bytes';
const issuer = 'https://moderation.example.invalid';

it('accepts only a signed unexpired panel token for the configured issuer', async () => {
  const session = randomBytes(32);
  const token = await createAccessToken(session, key, issuer);
  expect(await readAccessToken(token, key, issuer)).toEqual(session);
  expect(await readAccessToken(token, `${key}-other`, issuer)).toBeUndefined();
  expect(await readAccessToken(token, key, 'https://other.example.invalid')).toBeUndefined();
  expect(await readAccessToken(session.toString('base64url'), key, issuer)).toBeUndefined();
  expect(await readAccessToken(`${token.slice(0, -8)}tampered`, key, issuer)).toBeUndefined();
  expect(await readAccessToken(await createAccessToken(session, key, issuer, -1), key, issuer)).toBeUndefined();
});

it('fails closed for seeded malformed token encodings without throwing', async () => {
  let seed = 20261205;
  const next = () => { seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0; return seed; };
  for (let i = 0; i < 200; i++) {
    const data = Buffer.alloc(48);
    for (let n = 0; n < data.length; n++) data[n] = next() & 255;
    const fragment = data.toString('base64url');
    for (const token of [fragment, `${fragment}.${fragment}.`, `..${fragment}`, fragment + '\n']) {
      expect(await readAccessToken(token, key, issuer)).toBeUndefined();
    }
  }
});
