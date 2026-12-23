import { describe, expect, it } from 'vitest';
import { contentSecurityPolicy } from './content-security-policy.ts';

describe('content security policy', () => {
  it('allows only the documented map and challenge resources', () => {
    expect(contentSecurityPolicy).toContain("script-src 'self' https://challenges.cloudflare.com");
    expect(contentSecurityPolicy).toContain("frame-src https://challenges.cloudflare.com");
    expect(contentSecurityPolicy).toContain("connect-src 'self' https://tiles.openfreemap.org https://challenges.cloudflare.com");
    expect(contentSecurityPolicy).toContain("worker-src 'self' blob:");
    expect(contentSecurityPolicy).toContain("img-src 'self' data: blob: https://tiles.openfreemap.org");
    expect(contentSecurityPolicy).toContain("object-src 'none'");
    expect(contentSecurityPolicy).not.toContain("'unsafe-eval'");
  });
});
