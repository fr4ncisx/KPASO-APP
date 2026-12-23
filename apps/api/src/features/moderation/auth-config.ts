const redirectPath = '/api/v1/admin/auth/callback';
const settingNames = [
  'OIDC_ISSUER',
  'OIDC_CLIENT_ID',
  'OIDC_CLIENT_SECRET',
  'OIDC_REDIRECT_URI',
  'OIDC_POST_LOGOUT_REDIRECT_URI',
] as const;

export type ModeratorAuthConfig = {
  issuer: string;
  clientId: string;
  clientSecret: string;
  redirectUri: string;
  postLogoutRedirectUri: string;
  moderationOrigin: string;
  secureCookies: boolean;
  sessionCookieName: string;
  transactionCookieName: string;
  signingKey: string;
  refreshCookieName: string;
  challengeCookieName: string;
};

function parseUrl(value: string) {
  const url = new URL(value);
  if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password || url.search || url.hash) {
    throw new Error('Moderator OIDC configuration is invalid');
  }
  return url;
}

function isLoopback(hostname: string) {
  const normalizedHostname = hostname.toLowerCase();
  return ['localhost', '127.0.0.1', '[::1]'].includes(normalizedHostname)
    || normalizedHostname.endsWith('.localhost');
}

export function readModeratorAuthConfig(environment: Readonly<Record<string, string | undefined>>): ModeratorAuthConfig | undefined {
  const values = settingNames.map((name) => environment[name]?.trim() ?? '');
  if (values.every((value) => value === '')) return undefined;
  const moderationOriginValue = environment.MODERATION_ORIGIN?.trim() ?? '';
  if (values.some((value) => value === '') || moderationOriginValue === '') throw new Error('Moderator OIDC configuration is incomplete');

  const [issuer, clientId, clientSecret, redirectUri, postLogoutRedirectUri] = values as [string, string, string, string, string];
  const issuerUrl = parseUrl(issuer);
  const moderationUrl = parseUrl(moderationOriginValue);
  const redirectUrl = parseUrl(redirectUri);
  const logoutUrl = parseUrl(postLogoutRedirectUri);
  const production = environment.NODE_ENV === 'production';
  const signingKey = environment.AUTH_SIGNING_KEY ?? '';
  if (Buffer.byteLength(signingKey, 'utf8') < 32) throw new Error('Moderator authentication requires a signing key of at least 32 bytes');
  if (signingKey === clientSecret) throw new Error('Moderator signing and provider credentials must use separate keys');
  if (issuer !== 'https://accounts.google.com' && (production || issuerUrl.protocol !== 'http:' || !isLoopback(issuerUrl.hostname) || issuerUrl.pathname !== '/')) {
    throw new Error('Moderator authentication requires Google or an isolated loopback test provider');
  }

  if (moderationUrl.pathname !== '/' || redirectUrl.pathname !== redirectPath
    || redirectUrl.origin !== moderationUrl.origin || logoutUrl.origin !== moderationUrl.origin || logoutUrl.pathname !== '/') {
    throw new Error('Moderator OIDC configuration is invalid');
  }
  if (production && [issuerUrl, moderationUrl, redirectUrl, logoutUrl].some((url) => url.protocol !== 'https:')) {
    throw new Error('Production moderator OIDC requires HTTPS');
  }
  if (!production && [issuerUrl, moderationUrl, redirectUrl, logoutUrl].some((url) => url.protocol === 'http:' && !isLoopback(url.hostname))) {
    throw new Error('Insecure moderator OIDC URLs are limited to loopback development');
  }

  const secureCookies = redirectUrl.protocol === 'https:';
  return {
    issuer,
    clientId,
    clientSecret,
    redirectUri,
    postLogoutRedirectUri,
    moderationOrigin: moderationUrl.origin,
    secureCookies,
    sessionCookieName: secureCookies ? '__Host-kpaso_admin' : 'kpaso_admin_dev',
    transactionCookieName: secureCookies ? '__Secure-kpaso_admin_tx' : 'kpaso_admin_tx_dev',
    signingKey,
    refreshCookieName: secureCookies ? '__Host-kpaso_admin_refresh' : 'kpaso_admin_refresh_dev',
    challengeCookieName: secureCookies ? '__Host-kpaso_admin_challenge' : 'kpaso_admin_challenge_dev',
  };
}
