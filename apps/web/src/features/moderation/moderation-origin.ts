export function getModerationOrigin(currentOrigin: string, configuredOrigin?: string) {
  if (configuredOrigin?.trim()) return new URL(configuredOrigin).origin;
  const url = new URL(currentOrigin);
  if (url.hostname === 'localhost' || url.hostname === '127.0.0.1' || url.hostname === '[::1]') {
    url.hostname = 'moderation.localhost';
    url.port = '5174';
  } else if (url.hostname === 'moderation.localhost') {
    url.port = '5174';
  } else if (!url.hostname.startsWith('moderation.')) {
    url.hostname = `moderation.${url.hostname.replace(/^www\./i, '')}`;
  }
  return url.origin;
}

export function getPublicOrigin(currentOrigin: string, configuredOrigin?: string) {
  if (configuredOrigin?.trim()) return new URL(configuredOrigin).origin;
  const url = new URL(currentOrigin);
  if (url.hostname === 'moderation.localhost') {
    url.hostname = '127.0.0.1';
    url.port = '5174';
  }
  else if (url.hostname.startsWith('moderation.')) url.hostname = url.hostname.slice('moderation.'.length);
  return url.origin;
}

export function isModerationHost(currentOrigin: string, moderationOrigin: string) {
  return new URL(currentOrigin).origin === new URL(moderationOrigin).origin;
}
