import { afterEach, describe, expect, it, vi } from 'vitest';
import { createAuthRateLimit } from './auth-rate-limit.ts';

afterEach(() => vi.useRealTimers());

describe('moderator authentication rate limit', () => {
  it('limits 60 requests per IP in a rolling minute', () => {
    const limiter = createAuthRateLimit();
    const ipAddress = '192.0.2.1';

    for (let index = 0; index < 60; index += 1) {
      expect(limiter.record(ipAddress).status).toBe('accepted');
    }

    expect(limiter.record(ipAddress)).toMatchObject({ status: 'limited', retryAfter: 60 });
  });

  it('shares capacity across callers behind the same IP and isolates other IPs', () => {
    const limiter = createAuthRateLimit();
    for (let index = 0; index < 60; index += 1) limiter.record('192.0.2.1');

    expect(limiter.record('192.0.2.1').status).toBe('limited');
    expect(limiter.record('192.0.2.2').status).toBe('accepted');
  });

  it('expires attempts at the rolling-window boundary', () => {
    vi.useFakeTimers();
    vi.setSystemTime(0);
    const limiter = createAuthRateLimit();
    for (let index = 0; index < 60; index += 1) limiter.record('192.0.2.1');
    vi.setSystemTime(60_000);

    expect(limiter.record('192.0.2.1').status).toBe('accepted');
  });

  it('fails closed when the in-memory key capacity is exhausted', () => {
    const limiter = createAuthRateLimit();
    for (let index = 0; index < 10_000; index += 1) {
      expect(limiter.record(`192.0.${Math.floor(index / 256)}.${index % 256}`).status).toBe('accepted');
    }

    expect(limiter.record('203.0.113.1')).toMatchObject({ status: 'unavailable' });
  });
});
