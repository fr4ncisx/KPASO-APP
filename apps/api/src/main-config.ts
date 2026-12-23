export function readPublicOrigin(environment: Readonly<Record<string, string | undefined>>) {
  const production = environment.NODE_ENV === 'production';
  const publicOrigin = environment.PUBLIC_ORIGIN?.trim()
    || (production ? undefined : 'http://127.0.0.1:5174');
  if (!publicOrigin) throw new Error('PUBLIC_ORIGIN is required in production');
  const url = new URL(publicOrigin);
  if ((url.protocol !== 'http:' && url.protocol !== 'https:')
    || url.username || url.password || url.pathname !== '/' || url.search || url.hash) {
    throw new Error('PUBLIC_ORIGIN must be an origin without credentials, path, query or fragment');
  }
  const isLoopback = ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname);
  if (url.protocol === 'http:' && !isLoopback) throw new Error('HTTP PUBLIC_ORIGIN is allowed only on loopback');
  if (production && url.protocol !== 'https:') {
    throw new Error('PUBLIC_ORIGIN must use HTTPS in production');
  }
  return url.origin;
}

export function assertSeparateOrigins(publicOrigin: string, moderationOrigin: string) {
  const publicHostname = new URL(publicOrigin).hostname;
  const moderationHostname = new URL(moderationOrigin).hostname;
  if (publicHostname === moderationHostname || !moderationHostname.startsWith('moderation.')) {
    throw new Error('MODERATION_ORIGIN must use the separate moderation subdomain');
  }
}

export function readOperationsMetricsToken(environment: Readonly<Record<string, string | undefined>>) {
  const token = environment.OPERATIONS_METRICS_TOKEN?.trim();
  if (!token) return undefined;
  if (!/^[A-Za-z0-9_-]{43}$/.test(token)) {
    throw new Error('OPERATIONS_METRICS_TOKEN must be 32 random bytes encoded as base64url');
  }
  return token;
}
