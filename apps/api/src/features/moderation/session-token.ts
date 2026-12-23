import { createHash } from 'node:crypto';

export function hashSessionToken(value: Buffer | string) {
  return createHash('sha256').update(value).digest();
}

export function decodeSessionToken(value: string | undefined) {
  if (!value || !/^[A-Za-z0-9_-]{43}$/.test(value)) return undefined;
  const token = Buffer.from(value, 'base64url');
  return token.length === 32 && token.toString('base64url') === value ? token : undefined;
}
