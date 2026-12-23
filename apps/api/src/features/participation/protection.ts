import { createHash, createHmac, randomBytes } from 'node:crypto';

type Bucket = {
  attempts: number[];
  queries: number[];
  changes: number[];
  reports: number[];
  reservations: number;
  reportReservations: number;
};
type Identity = { browserToken: string; ipAddress: string };

const attemptWindow = 60_000;
const changeWindow = 600_000;
const reservationRetrySeconds = 10;
const maxBuckets = 10_000;

function retryAfter(timestamps: number[], windowMs: number, now: number) {
  const first = timestamps[0];
  return first === undefined ? Math.ceil(windowMs / 1000) : Math.max(1, Math.ceil((first + windowMs - now) / 1000));
}

export function createParticipationProtection(secureCookies: boolean) {
  const secret = randomBytes(32);
  const buckets = new Map<string, Bucket>();
  const cookieName = 'kpaso-participant';

  function digest(type: 'browser' | 'ip', value: string) {
    return createHmac('sha256', secret).update(type).update('\0').update(value).digest('base64url');
  }

  function prune(now: number) {
    for (const [key, bucket] of buckets) {
      bucket.attempts = bucket.attempts.filter((timestamp) => timestamp > now - attemptWindow);
      bucket.queries = bucket.queries.filter((timestamp) => timestamp > now - attemptWindow);
      bucket.changes = bucket.changes.filter((timestamp) => timestamp > now - changeWindow);
      bucket.reports = bucket.reports.filter((timestamp) => timestamp > now - changeWindow);
      if (!bucket.attempts.length && !bucket.queries.length && !bucket.changes.length && !bucket.reports.length
        && bucket.reservations === 0 && bucket.reportReservations === 0) {
        buckets.delete(key);
      }
    }
  }

  function resolve(identity: Identity, now: number) {
    const ipAddress = identity.ipAddress.startsWith('::ffff:')
      ? identity.ipAddress.slice(7)
      : identity.ipAddress;
    const browserKey = `browser:${digest('browser', identity.browserToken)}`;
    const ipKey = `ip:${digest('ip', ipAddress)}`;
    pruneBucket(browserKey, now);
    pruneBucket(ipKey, now);
    let missingBuckets = Number(!buckets.has(browserKey)) + Number(!buckets.has(ipKey));
    if (buckets.size + missingBuckets > maxBuckets) {
      prune(now);
      missingBuckets = Number(!buckets.has(browserKey)) + Number(!buckets.has(ipKey));
    }
    if (buckets.size + missingBuckets > maxBuckets) return undefined;

    for (const key of [browserKey, ipKey]) {
      if (!buckets.has(key)) {
        buckets.set(key, { attempts: [], queries: [], changes: [], reports: [], reservations: 0, reportReservations: 0 });
      }
    }
    const browser = buckets.get(browserKey);
    const ip = buckets.get(ipKey);
    return browser && ip ? { browser, ip } : undefined;
  }

  function pruneBucket(key: string, now: number) {
    const bucket = buckets.get(key);
    if (!bucket) return;
    bucket.attempts = bucket.attempts.filter((timestamp) => timestamp > now - attemptWindow);
    bucket.queries = bucket.queries.filter((timestamp) => timestamp > now - attemptWindow);
    bucket.changes = bucket.changes.filter((timestamp) => timestamp > now - changeWindow);
    bucket.reports = bucket.reports.filter((timestamp) => timestamp > now - changeWindow);
    if (!bucket.attempts.length && !bucket.queries.length && !bucket.changes.length && !bucket.reports.length
      && bucket.reservations === 0 && bucket.reportReservations === 0) {
      buckets.delete(key);
    }
  }

  function recordBudget(
    identity: Identity,
    field: 'attempts' | 'queries',
    browserMaximum: number,
    ipMaximum: number,
    now: number,
  ) {
    const resolved = resolve(identity, now);
    if (!resolved) return { status: 'unavailable' as const };

    const limits = [
      { bucket: resolved.browser, maximum: browserMaximum },
      { bucket: resolved.ip, maximum: ipMaximum },
    ];
    const blocked = limits.filter(({ bucket, maximum }) => bucket[field].length >= maximum);
    if (blocked.length) {
      return {
        status: 'limited' as const,
        retryAfter: Math.max(...blocked.map(({ bucket }) => retryAfter(bucket[field], attemptWindow, now))),
      };
    }

    resolved.browser[field].push(now);
    resolved.ip[field].push(now);
    return { status: 'accepted' as const };
  }

  function recordHttpAttempt(identity: Identity, now = Date.now()) {
    return recordBudget(identity, 'attempts', 30, 120, now);
  }

  function recordQueryAttempt(identity: Identity, now = Date.now()) {
    return recordBudget(identity, 'queries', 60, 18000, now);
  }

  function reserveVoteChange(identity: Identity, now = Date.now()) {
    const resolved = resolve(identity, now);
    if (!resolved) return { status: 'unavailable' as const };

    const limits = [
      { bucket: resolved.browser, maximum: 10 },
      { bucket: resolved.ip, maximum: 300 },
    ];
    const blocked = limits.filter(({ bucket, maximum }) => bucket.changes.length + bucket.reservations >= maximum);
    if (blocked.length) {
      return {
        status: 'limited' as const,
        retryAfter: Math.max(...blocked.map(({ bucket }) => bucket.reservations
          ? Math.max(reservationRetrySeconds, bucket.changes.length ? retryAfter(bucket.changes, changeWindow, now) : 0)
          : retryAfter(bucket.changes, changeWindow, now))),
      };
    }

    resolved.browser.reservations += 1;
    resolved.ip.reservations += 1;
    let finished = false;
    const finish = (changed: boolean) => {
      if (finished) return;
      finished = true;
      resolved.browser.reservations -= 1;
      resolved.ip.reservations -= 1;
      if (changed) {
        const timestamp = Date.now();
        resolved.browser.changes.push(timestamp);
        resolved.ip.changes.push(timestamp);
      }
    };

    return {
      status: 'reserved' as const,
      commit: () => finish(true),
      release: () => finish(false),
    };
  }

  function reserveEventReport(identity: Identity, now = Date.now()) {
    const resolved = resolve(identity, now);
    if (!resolved) return { status: 'unavailable' as const };

    const limits = [
      { bucket: resolved.browser, maximum: 3 },
      { bucket: resolved.ip, maximum: 60 },
    ];
    const blocked = limits.filter(({ bucket, maximum }) => bucket.reports.length + bucket.reportReservations >= maximum);
    if (blocked.length) {
      return {
        status: 'limited' as const,
        retryAfter: Math.max(...blocked.map(({ bucket }) => bucket.reportReservations
          ? Math.max(reservationRetrySeconds, bucket.reports.length ? retryAfter(bucket.reports, changeWindow, now) : 0)
          : retryAfter(bucket.reports, changeWindow, now))),
      };
    }

    resolved.browser.reportReservations += 1;
    resolved.ip.reportReservations += 1;
    let finished = false;
    const finish = (created: boolean) => {
      if (finished) return;
      finished = true;
      resolved.browser.reportReservations -= 1;
      resolved.ip.reportReservations -= 1;
      if (created) {
        const timestamp = Date.now();
        resolved.browser.reports.push(timestamp);
        resolved.ip.reports.push(timestamp);
      }
    };

    return {
      status: 'reserved' as const,
      commit: () => finish(true),
      release: () => finish(false),
    };
  }

  const cleanupTimer = setInterval(() => prune(Date.now()), changeWindow);
  cleanupTimer.unref();

  return {
    cookieName,
    createBrowserToken: () => randomBytes(32).toString('base64url'),
    isBrowserToken: (value: string | undefined): value is string => {
      if (!value || !/^[A-Za-z0-9_-]{43}$/.test(value)) return false;
      const token = Buffer.from(value, 'base64url');
      return token.length === 32 && token.toString('base64url') === value;
    },
    hashBrowserToken: (value: string) => createHash('sha256').update(value).digest(),
    recordHttpAttempt,
    recordQueryAttempt,
    reserveVoteChange,
    reserveEventReport,
    close: () => clearInterval(cleanupTimer),
    secureCookies,
  };
}
