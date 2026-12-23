import { createHmac, randomBytes } from 'node:crypto';

type Bucket = { attempts: number[]; events: number[]; reservations: number };
type Identity = { browserToken: string; ipAddress: string };

const attemptWindow = 60_000;
const eventWindow = 600_000;
const reservationRetrySeconds = 10;
const maxBuckets = 10_000;

function retryAfter(timestamps: number[], windowMs: number, now: number) {
  const first = timestamps[0];
  return first === undefined ? Math.ceil(windowMs / 1000) : Math.max(1, Math.ceil((first + windowMs - now) / 1000));
}

export function createPublicationProtection(secureCookies: boolean) {
  const secret = randomBytes(32);
  const buckets = new Map<string, Bucket>();
  const cookieName = secureCookies ? '__Host-kpaso-browser' : 'kpaso-browser';

  function digest(type: 'browser' | 'ip', value: string) {
    return createHmac('sha256', secret).update(type).update('\0').update(value).digest('base64url');
  }

  function removeExpired(now: number) {
    for (const [key, bucket] of buckets) {
      bucket.attempts = bucket.attempts.filter((timestamp) => timestamp > now - attemptWindow);
      bucket.events = bucket.events.filter((timestamp) => timestamp > now - eventWindow);
      if (!bucket.attempts.length && !bucket.events.length && bucket.reservations === 0) buckets.delete(key);
    }
  }

  function pruneBucket(key: string, now: number) {
    const bucket = buckets.get(key);
    if (!bucket) return;
    bucket.attempts = bucket.attempts.filter((timestamp) => timestamp > now - attemptWindow);
    bucket.events = bucket.events.filter((timestamp) => timestamp > now - eventWindow);
    if (!bucket.attempts.length && !bucket.events.length && bucket.reservations === 0) buckets.delete(key);
  }

  function resolveBuckets(identity: Identity, now: number) {
    const ipAddress = identity.ipAddress.startsWith('::ffff:')
      ? identity.ipAddress.slice(7)
      : identity.ipAddress;
    const browserKey = `browser:${digest('browser', identity.browserToken)}`;
    const ipKey = `ip:${digest('ip', ipAddress)}`;
    pruneBucket(browserKey, now);
    pruneBucket(ipKey, now);
    let missingBuckets = Number(!buckets.has(browserKey)) + Number(!buckets.has(ipKey));
    if (buckets.size + missingBuckets > maxBuckets) {
      removeExpired(now);
      missingBuckets = Number(!buckets.has(browserKey)) + Number(!buckets.has(ipKey));
    }
    if (buckets.size + missingBuckets > maxBuckets) return undefined;

    for (const key of [browserKey, ipKey]) {
      if (!buckets.has(key)) buckets.set(key, { attempts: [], events: [], reservations: 0 });
    }
    const browser = buckets.get(browserKey);
    const ip = buckets.get(ipKey);
    return browser && ip ? { browser, ip } : undefined;
  }

  function recordAttempt(identity: Identity, now = Date.now()) {
    const resolved = resolveBuckets(identity, now);
    if (!resolved) return { status: 'unavailable' as const };

    const limits = [
      { bucket: resolved.browser, maximum: 10 },
      { bucket: resolved.ip, maximum: 60 },
    ];
    const blocked = limits.find(({ bucket, maximum }) => bucket.attempts.length >= maximum);
    if (blocked) {
      return {
        status: 'limited' as const,
        retryAfter: retryAfter(blocked.bucket.attempts, attemptWindow, now),
      };
    }

    resolved.browser.attempts.push(now);
    resolved.ip.attempts.push(now);
    return { status: 'accepted' as const };
  }

  function reserve(identity: Identity, now = Date.now()) {
    const resolved = resolveBuckets(identity, now);
    if (!resolved) return { status: 'unavailable' as const };

    const limits = [
      { bucket: resolved.browser, maximum: 3 },
      { bucket: resolved.ip, maximum: 60 },
    ];
    const blocked = limits.find(({ bucket, maximum }) => bucket.events.length + bucket.reservations >= maximum);
    if (blocked) {
      return {
        status: 'limited' as const,
        retryAfter: blocked.bucket.reservations
          ? Math.min(reservationRetrySeconds, retryAfter(blocked.bucket.events, eventWindow, now))
          : retryAfter(blocked.bucket.events, eventWindow, now),
      };
    }

    resolved.browser.reservations += 1;
    resolved.ip.reservations += 1;
    let finished = false;
    const finish = (created: boolean, timestamp: number) => {
      if (finished) return;
      finished = true;
      resolved.browser.reservations -= 1;
      resolved.ip.reservations -= 1;
      if (created) {
        resolved.browser.events.push(timestamp);
        resolved.ip.events.push(timestamp);
      }
    };

    return {
      status: 'reserved' as const,
      challengeRequired: resolved.browser.events.length + resolved.browser.reservations >= 3
        || resolved.ip.events.length + resolved.ip.reservations >= 10,
      commit: () => finish(true, Date.now()),
      release: () => finish(false, now),
    };
  }

  const cleanupTimer = setInterval(() => removeExpired(Date.now()), eventWindow);
  cleanupTimer.unref();

  return {
    cookieName,
    createBrowserToken: () => randomBytes(32).toString('base64url'),
    isBrowserToken: (value: string | undefined): value is string => {
      if (!value || !/^[A-Za-z0-9_-]{43}$/.test(value)) return false;
      const token = Buffer.from(value, 'base64url');
      return token.length === 32 && token.toString('base64url') === value;
    },
    recordAttempt,
    reserve,
    close: () => clearInterval(cleanupTimer),
  };
}

export async function verifyTurnstile(token: string, secret: string | undefined, hostname: string) {
  if (!secret) return 'unavailable' as const;

  try {
    const response = await fetch('https://challenges.cloudflare.com/turnstile/v0/siteverify', {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ secret, response: token }),
      signal: AbortSignal.timeout(3_000),
    });
    if (!response.ok) return 'unavailable' as const;
    const result: unknown = await response.json();
    if (result === null || typeof result !== 'object' || Array.isArray(result)) return 'unavailable' as const;
    const validation = result as { success?: unknown; hostname?: unknown; action?: unknown; 'error-codes'?: unknown };
    if (validation.success === true
      && validation.hostname === hostname
      && validation.action === 'publish_event') return 'valid' as const;
    if (Array.isArray(validation['error-codes'])
      && validation['error-codes'].some((code) => ['internal-error', 'missing-input-secret', 'invalid-input-secret'].includes(String(code)))) {
      return 'unavailable' as const;
    }
    return 'invalid' as const;
  } catch {
    return 'unavailable' as const;
  }
}
