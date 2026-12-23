import { describe, expect, it } from 'vitest';
import { getModerationOrigin, getPublicOrigin, isModerationHost } from './moderation-origin.ts';

describe('moderation origin', () => {
  it('routes local moderation to the dedicated development origin', () => {
    expect(getModerationOrigin('http://127.0.0.1:5175')).toBe('http://moderation.localhost:5174');
  });

  it('uses the configured production origin when available', () => {
    expect(getModerationOrigin('https://kpaso.example', 'https://moderation.kpaso.example'))
      .toBe('https://moderation.kpaso.example');
  });

  it('requires the exact moderator origin', () => {
    expect(isModerationHost('http://moderation.localhost:5174', 'http://moderation.localhost:5174')).toBe(true);
    expect(isModerationHost('http://moderation.localhost:5175', 'http://moderation.localhost:5174')).toBe(false);
    expect(isModerationHost('http://127.0.0.1:5175', 'http://moderation.localhost:5174')).toBe(false);
  });

  it('returns from the local moderator subdomain to the public host', () => {
    expect(getPublicOrigin('http://moderation.localhost:5174')).toBe('http://127.0.0.1:5174');
  });
});
