import { afterEach, describe, expect, it, vi } from 'vitest';
import { createPublicationProtection, verifyTurnstile } from './protection.ts';

let protection: ReturnType<typeof createPublicationProtection> | undefined;

afterEach(() => {
  protection?.close();
  protection = undefined;
  vi.unstubAllGlobals();
});

function browserToken(index: number) {
  const value = Buffer.alloc(32);
  value.writeUInt32BE(index, 28);
  return value.toString('base64url');
}

describe('publication protection', () => {
  it('counts attempts by browser and shared IP without treating the IP as a browser identity', () => {
    protection = createPublicationProtection(false);
    const sharedIp = '192.0.2.1';

    for (let index = 0; index < 10; index += 1) {
      expect(protection.recordAttempt({ browserToken: browserToken(index), ipAddress: sharedIp }).status).toBe('accepted');
    }

    expect(protection.recordAttempt({ browserToken: browserToken(10), ipAddress: sharedIp }).status).toBe('accepted');
  });

  it('reserves event capacity, challenges the third browser event, and releases failed reservations', () => {
    protection = createPublicationProtection(false);
    const identity = { browserToken: browserToken(1), ipAddress: '192.0.2.1' };

    const first = protection.reserve(identity);
    expect(first.status).toBe('reserved');
    if (first.status !== 'reserved') return;
    expect(first.challengeRequired).toBe(false);
    first.commit();

    const second = protection.reserve(identity);
    expect(second.status).toBe('reserved');
    if (second.status !== 'reserved') return;
    expect(second.challengeRequired).toBe(false);
    second.commit();

    const third = protection.reserve(identity);
    expect(third.status).toBe('reserved');
    if (third.status !== 'reserved') return;
    expect(third.challengeRequired).toBe(true);
    third.release();

    const retry = protection.reserve(identity);
    expect(retry.status).toBe('reserved');
    if (retry.status !== 'reserved') return;
    expect(retry.challengeRequired).toBe(true);
    retry.commit();

    expect(protection.reserve(identity).status).toBe('limited');
  });

  it('challenges the tenth event behind a shared IP and enforces the IP event ceiling', () => {
    protection = createPublicationProtection(false);
    const ipAddress = '192.0.2.1';

    for (let index = 0; index < 9; index += 1) {
      const reservation = protection.reserve({ browserToken: browserToken(index), ipAddress });
      expect(reservation.status).toBe('reserved');
      if (reservation.status !== 'reserved') return;
      expect(reservation.challengeRequired).toBe(false);
      reservation.commit();
    }

    const tenth = protection.reserve({ browserToken: browserToken(9), ipAddress });
    expect(tenth.status).toBe('reserved');
    if (tenth.status !== 'reserved') return;
    expect(tenth.challengeRequired).toBe(true);
    tenth.commit();

    for (let index = 10; index < 60; index += 1) {
      const reservation = protection.reserve({ browserToken: browserToken(index), ipAddress });
      expect(reservation.status).toBe('reserved');
      if (reservation.status !== 'reserved') return;
      reservation.commit();
    }

    expect(protection.reserve({ browserToken: browserToken(60), ipAddress }).status).toBe('limited');
  });

  it('returns a short retry delay when active reservations fill the shared IP limit', () => {
    protection = createPublicationProtection(false);
    const ipAddress = '192.0.2.1';

    for (let index = 0; index < 60; index += 1) {
      expect(protection.reserve({ browserToken: browserToken(index), ipAddress }).status).toBe('reserved');
    }

    expect(protection.reserve({ browserToken: browserToken(31), ipAddress })).toMatchObject({
      status: 'limited',
      retryAfter: 10,
    });
  });

  it('fails closed at the bucket cap without leaving a partial identity bucket', () => {
    protection = createPublicationProtection(false);
    const identities = Array.from({ length: 4_999 }, (_, index) => ({
      browserToken: browserToken(index),
      ipAddress: `192.0.2.${index}`,
    }));

    for (const identity of identities) {
      expect(protection.recordAttempt(identity).status).toBe('accepted');
    }
    expect(protection.recordAttempt({ ...identities[0]!, ipAddress: '198.51.100.1' }).status).toBe('accepted');
    expect(protection.recordAttempt({ browserToken: browserToken(5_000), ipAddress: '198.51.100.2' }).status).toBe('unavailable');
    expect(protection.recordAttempt({ ...identities[0]!, ipAddress: '198.51.100.3' }).status).toBe('accepted');
  });
});

describe('Turnstile verification', () => {
  it('fails closed without a secret and accepts only the expected hostname and action', async () => {
    expect(await verifyTurnstile('token', undefined, 'kpaso.test')).toBe('unavailable');

    vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({
      success: true,
      hostname: 'unexpected.test',
      action: 'publish_event',
    }), { status: 200, headers: { 'content-type': 'application/json' } })));

    expect(await verifyTurnstile('token', 'secret', 'kpaso.test')).toBe('invalid');
  });

  it('treats provider errors and timeouts as unavailable', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({
      success: false,
      'error-codes': ['internal-error'],
    }), { status: 200, headers: { 'content-type': 'application/json' } })));
    expect(await verifyTurnstile('token', 'secret', 'kpaso.test')).toBe('unavailable');

    vi.stubGlobal('fetch', vi.fn(async () => {
      throw new DOMException('Timed out', 'TimeoutError');
    }));
    expect(await verifyTurnstile('token', 'secret', 'kpaso.test')).toBe('unavailable');
  });
});
