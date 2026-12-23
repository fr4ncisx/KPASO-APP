import { describe, expect, it } from 'vitest';
import { readTrustedProxyCidrs } from './proxy-config.ts';

describe('trusted proxy configuration', () => {
  it('disables proxy trust when no CIDR is configured', () => {
    expect(readTrustedProxyCidrs(undefined)).toBe(false);
    expect(readTrustedProxyCidrs('  ')).toBe(false);
  });

  it('parses explicit IPv4, IPv6 and CIDR entries', () => {
    expect(readTrustedProxyCidrs(' 192.0.2.10, 2001:db8::/32, ::1 ')).toEqual([
      '192.0.2.10', '2001:db8::/32', '::1',
    ]);
  });

  it.each(['*', 'true', '0.0.0.0/0', '::/0', '192.0.2.1/33', '2001:db8::/129', '192.0.2.1/', '192.0.2.1,,::1'])('rejects invalid proxy entry %s', (value) => {
    expect(() => readTrustedProxyCidrs(value)).toThrow();
  });
});
