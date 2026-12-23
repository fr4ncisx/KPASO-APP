import { isIP } from 'node:net';

function isValidProxyCidr(value: string) {
  const [address, prefix, ...rest] = value.split('/');
  if (!address || rest.length || !isIP(address)) return false;
  if (prefix === undefined) return true;
  if (!/^(0|[1-9][0-9]{0,2})$/.test(prefix)) return false;
  return Number(prefix) > 0 && Number(prefix) <= (isIP(address) === 4 ? 32 : 128);
}

export function readTrustedProxyCidrs(value: string | undefined): string[] | false {
  if (!value?.trim()) return false;
  const cidrs = value.split(',').map((entry) => entry.trim());
  if (cidrs.some((entry) => !isValidProxyCidr(entry))) {
    throw new Error('TRUSTED_PROXY_CIDRS must contain valid IP addresses or CIDRs');
  }
  return cidrs;
}
