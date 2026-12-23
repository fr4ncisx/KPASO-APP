import { createHmac, randomBytes } from 'node:crypto';

const windowMs = 60_000;
const maxAttempts = 60;
const maxKeys = 10_000;

export function createAuthRateLimit(now: () => number = () => Date.now()) {
  const secret = randomBytes(32);
  const buckets = new Map<string, number[]>();

  return {
    record(ipAddress: string) {
      const normalizedAddress = ipAddress.startsWith('::ffff:') ? ipAddress.slice(7) : ipAddress;
      const key = createHmac('sha256', secret).update(normalizedAddress).digest('base64url');
      const currentTime = now();
      const active = buckets.get(key)?.filter((timestamp) => timestamp > currentTime - windowMs);
      let timestamps = active?.length ? active : undefined;
      if (timestamps) buckets.set(key, timestamps);
      else buckets.delete(key);

      if (!timestamps) {
        if (buckets.size >= maxKeys) {
          for (const [bucketKey, attempts] of buckets) {
            if (!attempts.some((timestamp) => timestamp > currentTime - windowMs)) buckets.delete(bucketKey);
          }
          if (buckets.size >= maxKeys) return { status: 'unavailable' as const };
        }
        timestamps = [];
        buckets.set(key, timestamps);
      }

      if (timestamps.length >= maxAttempts) {
        return {
          status: 'limited' as const,
          retryAfter: Math.max(1, Math.ceil((timestamps[0]! + windowMs - currentTime) / 1000)),
        };
      }
      timestamps.push(currentTime);
      return { status: 'accepted' as const };
    },
  };
}
