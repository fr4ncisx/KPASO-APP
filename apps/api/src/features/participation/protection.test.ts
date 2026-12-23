import { afterEach, describe, expect, it, vi } from 'vitest';
import { createParticipationProtection } from './protection.ts';

let protection: ReturnType<typeof createParticipationProtection> | undefined;

afterEach(() => {
  protection?.close();
  protection = undefined;
  vi.useRealTimers();
});

describe('participation protection', () => {
  it('limits public queries by browser before the shared IP ceiling', () => {
    protection = createParticipationProtection(false);
    const identity = { browserToken: 'browser-token', ipAddress: '192.0.2.1' };

    for (let index = 0; index < 60; index += 1) {
      expect(protection.recordQueryAttempt(identity).status).toBe('accepted');
    }

    expect(protection.recordQueryAttempt(identity)).toMatchObject({
      status: 'limited',
      retryAfter: 60,
    });
  });

  it('shares the public query ceiling across browsers on one IP', () => {
    vi.useFakeTimers();
    vi.setSystemTime(0);
    protection = createParticipationProtection(false);
    const ipAddress = '192.0.2.1';

    for (let browser = 0; browser < 300; browser += 1) {
      for (let attempt = 0; attempt < 60; attempt += 1) {
        expect(protection.recordQueryAttempt({ browserToken: `browser-${browser}`, ipAddress }).status)
          .toBe('accepted');
      }
    }

    expect(protection.recordQueryAttempt({ browserToken: 'browser-next', ipAddress })).toMatchObject({
      status: 'limited',
      retryAfter: 60,
    });
  });

  it('uses only the in-flight reservation window when no changes have committed', () => {
    protection = createParticipationProtection(false);
    const identity = { browserToken: 'browser-token', ipAddress: '192.0.2.1' };

    for (let index = 0; index < 10; index += 1) {
      expect(protection.reserveVoteChange(identity).status).toBe('reserved');
    }

    expect(protection.reserveVoteChange(identity)).toMatchObject({
      status: 'limited',
      retryAfter: 10,
    });
  });

  it('returns the longer confirmed cooldown when an active reservation blocks changes', () => {
    vi.useFakeTimers();
    vi.setSystemTime(0);
    protection = createParticipationProtection(false);
    const identity = { browserToken: 'browser-token', ipAddress: '192.0.2.1' };

    for (let index = 0; index < 9; index += 1) {
      const reservation = protection.reserveVoteChange(identity);
      expect(reservation.status).toBe('reserved');
      if (reservation.status !== 'reserved') return;
      reservation.commit();
    }

    vi.setSystemTime(50_000);
    const active = protection.reserveVoteChange(identity);
    expect(active.status).toBe('reserved');
    if (active.status !== 'reserved') return;

    expect(protection.reserveVoteChange(identity)).toMatchObject({
      status: 'limited',
      retryAfter: 550,
    });

    active.release();
  });

  it('reserves three new reports per browser and releases failed reservations', () => {
    protection = createParticipationProtection(false);
    const identity = { browserToken: 'browser-token', ipAddress: '192.0.2.1' };

    for (let index = 0; index < 3; index += 1) {
      const reservation = protection.reserveEventReport(identity);
      expect(reservation.status).toBe('reserved');
      if (reservation.status !== 'reserved') return;
      reservation.commit();
    }

    expect(protection.reserveEventReport(identity)).toMatchObject({ status: 'limited', retryAfter: 600 });
    const failedIdentity = { browserToken: 'browser-token-2', ipAddress: identity.ipAddress };
    const failed = protection.reserveEventReport(failedIdentity);
    expect(failed.status).toBe('reserved');
    if (failed.status === 'reserved') failed.release();
    const retried = protection.reserveEventReport(failedIdentity);
    expect(retried.status).toBe('reserved');
    if (retried.status === 'reserved') retried.release();
  });

  it('returns a short cooldown while report reservations are still active', () => {
    protection = createParticipationProtection(false);
    const identity = { browserToken: 'browser-token', ipAddress: '192.0.2.1' };
    const reservations = Array.from({ length: 3 }, () => protection!.reserveEventReport(identity));

    expect(protection.reserveEventReport(identity)).toMatchObject({ status: 'limited', retryAfter: 10 });
    for (const reservation of reservations) {
      if (reservation.status === 'reserved') reservation.release();
    }
  });

  it('limits report reservations across browsers sharing one IP', () => {
    protection = createParticipationProtection(false);

    for (let browser = 0; browser < 20; browser += 1) {
      for (let report = 0; report < 3; report += 1) {
        const reservation = protection.reserveEventReport({ browserToken: `browser-${browser}`, ipAddress: '192.0.2.1' });
        expect(reservation.status).toBe('reserved');
        if (reservation.status === 'reserved') reservation.commit();
      }
    }

    expect(protection.reserveEventReport({ browserToken: 'browser-next', ipAddress: '192.0.2.1' })).toMatchObject({
      status: 'limited',
      retryAfter: 600,
    });
  });

  it('expires report quota keys after the rolling window', () => {
    vi.useFakeTimers();
    vi.setSystemTime(0);
    protection = createParticipationProtection(false);
    const identity = { browserToken: 'browser-token', ipAddress: '192.0.2.1' };

    for (let index = 0; index < 3; index += 1) {
      const reservation = protection.reserveEventReport(identity);
      expect(reservation.status).toBe('reserved');
      if (reservation.status === 'reserved') reservation.commit();
    }

    vi.setSystemTime(600_001);
    const nextWindow = protection.reserveEventReport(identity);

    expect(nextWindow.status).toBe('reserved');
    if (nextWindow.status === 'reserved') nextWindow.release();
  });
});
