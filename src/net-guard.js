import { lookup } from 'node:dns/promises';
import { BlockList, isIP } from 'node:net';

const blocked4 = new BlockList();
for (const [network, prefix] of [
  ['0.0.0.0', 8], // "this" network
  ['10.0.0.0', 8],
  ['100.64.0.0', 10], // carrier-grade NAT
  ['127.0.0.0', 8],
  ['169.254.0.0', 16], // link-local, including cloud metadata
  ['172.16.0.0', 12],
  ['192.0.0.0', 24],
  ['192.0.2.0', 24],
  ['192.88.99.0', 24],
  ['192.168.0.0', 16],
  ['198.18.0.0', 15],
  ['198.51.100.0', 24],
  ['203.0.113.0', 24],
  ['224.0.0.0', 3], // multicast, reserved, broadcast
]) blocked4.addSubnet(network, prefix);

// IPv6 is the other way round: only global unicast is public, minus ranges that embed IPv4.
const global6 = new BlockList();
global6.addSubnet('2000::', 3, 'ipv6');
const blocked6 = new BlockList();
blocked6.addSubnet('2001::', 23, 'ipv6'); // protocol assignments, including Teredo
blocked6.addSubnet('2001:db8::', 32, 'ipv6');
blocked6.addSubnet('2002::', 16, 'ipv6'); // 6to4
blocked6.addSubnet('3fff::', 20, 'ipv6'); // documentation

export function isPublicAddress(address) {
  switch (isIP(address)) {
    case 4:
      return !blocked4.check(address);
    case 6:
      return global6.check(address, 'ipv6') && !blocked6.check(address, 'ipv6');
    default:
      return false;
  }
}

/**
 * Returns the address to connect to, or throws. Callers must connect to that
 * address and not resolve the name again, or DNS could change in between.
 */
export async function resolvePublicAddress(hostname, port, allowPrivate = []) {
  const host = hostname.replace(/^\[|\]$/g, '');
  const addresses = isIP(host) ? [{ address: host }] : await lookup(host, { all: true });
  if (allowPrivate.includes(`${hostname}:${port}`)) return addresses[0].address;
  if (addresses.length === 0 || !addresses.every(({ address }) => isPublicAddress(address))) {
    throw new Error(`${hostname}:${port} is a private network address`);
  }
  return addresses[0].address;
}
