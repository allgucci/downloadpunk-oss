import dns from 'node:dns/promises';
import net from 'node:net';
import { AppError } from '../errors.js';

function ipv4ToInt(ip: string): number {
  return ip.split('.').reduce((acc, octet) => (acc << 8) + Number(octet), 0) >>> 0;
}

const V4_BLOCKS: [string, number][] = [
  ['0.0.0.0', 8], // "this" network
  ['10.0.0.0', 8], // private
  ['100.64.0.0', 10], // carrier-grade NAT
  ['127.0.0.0', 8], // loopback
  ['169.254.0.0', 16], // link-local / cloud metadata
  ['172.16.0.0', 12], // private
  ['192.0.0.0', 24], // IETF protocol assignments
  ['192.0.2.0', 24], // TEST-NET-1
  ['192.88.99.0', 24], // 6to4 relay
  ['192.168.0.0', 16], // private
  ['198.18.0.0', 15], // benchmarking
  ['198.51.100.0', 24], // TEST-NET-2
  ['203.0.113.0', 24], // TEST-NET-3
  ['224.0.0.0', 4], // multicast
  ['240.0.0.0', 4], // reserved + broadcast
];

function isPrivateV4(ip: string): boolean {
  const addr = ipv4ToInt(ip);
  return V4_BLOCKS.some(([base, bits]) => {
    const mask = bits === 0 ? 0 : (~0 << (32 - bits)) >>> 0;
    return (addr & mask) === (ipv4ToInt(base) & mask);
  });
}

/** Expands an IPv6 address (any notation, including an embedded dotted IPv4 tail) to eight 16-bit groups. */
export function expandIpv6(ip: string): number[] | null {
  let addr = ip.toLowerCase();
  const zone = addr.indexOf('%');
  if (zone >= 0) addr = addr.slice(0, zone);
  // A trailing dotted IPv4 part (e.g. ::ffff:1.2.3.4 or ::1.2.3.4) becomes two hex groups.
  const dotted = /(\d{1,3}(?:\.\d{1,3}){3})$/.exec(addr);
  if (dotted?.[1]) {
    if (net.isIP(dotted[1]) !== 4) return null;
    const [a, b, c, d] = dotted[1].split('.').map(Number) as [number, number, number, number];
    addr = addr.slice(0, -dotted[1].length) + `${((a << 8) | b).toString(16)}:${((c << 8) | d).toString(16)}`;
  }
  const halves = addr.split('::');
  if (halves.length > 2) return null;
  const head = halves[0] ? halves[0].split(':') : [];
  const tail = halves.length === 2 && halves[1] ? halves[1].split(':') : [];
  const missing = 8 - head.length - tail.length;
  if (halves.length === 1 ? head.length !== 8 : missing < 1) return null;
  const groups = [...head, ...Array<string>(halves.length === 2 ? missing : 0).fill('0'), ...tail].map((g) => (/^[0-9a-f]{1,4}$/.test(g) ? parseInt(g, 16) : NaN));
  return groups.length === 8 && groups.every((g) => Number.isInteger(g)) ? groups : null;
}

const v4FromGroups = (hi: number, lo: number) => `${hi >> 8}.${hi & 255}.${lo >> 8}.${lo & 255}`;

/** True when the address is not a publicly routable unicast address. */
export function isPrivateAddress(ip: string): boolean {
  const kind = net.isIP(ip);
  if (kind === 4) return isPrivateV4(ip);
  if (kind === 6) {
    const g = expandIpv6(ip);
    if (!g) return true;
    const [g0, g1, g2, g3, g4, g5, g6, g7] = g as [number, number, number, number, number, number, number, number];
    const zeroTo = (n: number) => g.slice(0, n).every((x) => x === 0);
    if (zeroTo(8)) return true; // ::
    if (zeroTo(7) && g7 === 1) return true; // ::1
    if (zeroTo(5) && g5 === 0xffff) return isPrivateV4(v4FromGroups(g6, g7)); // IPv4-mapped ::ffff:a.b.c.d
    if (zeroTo(4) && g4 === 0xffff && g5 === 0) return isPrivateV4(v4FromGroups(g6, g7)); // IPv4-translated ::ffff:0:a.b.c.d
    if (zeroTo(6)) return true; // deprecated IPv4-compatible ::a.b.c.d (never a legitimate public address)
    if (g0 === 0x64 && g1 === 0xff9b) return true; // NAT64 64:ff9b::/96 and 64:ff9b:1::/48 can reach private IPv4
    if (g0 === 0x100 && g1 === 0 && g2 === 0 && g3 === 0) return true; // discard-only 100::/64
    if (g0 === 0x2001 && g1 === 0) return true; // Teredo 2001::/32 (tunnels to arbitrary IPv4)
    if (g0 === 0x2001 && g1 === 0x0db8) return true; // documentation 2001:db8::/32
    if (g0 === 0x2001 && (g1 & 0xfff0) === 0x0010) return true; // ORCHID 2001:10::/28
    if (g0 === 0x2002) return true; // 6to4 2002::/16 (embeds an arbitrary IPv4 address)
    if ((g0 & 0xfe00) === 0xfc00) return true; // unique local fc00::/7
    if ((g0 & 0xffc0) === 0xfe80) return true; // link-local fe80::/10
    if ((g0 & 0xffc0) === 0xfec0) return true; // deprecated site-local fec0::/10
    if ((g0 & 0xff00) === 0xff00) return true; // multicast ff00::/8
    return false;
  }
  return true; // not an IP at all: treat as unsafe
}

export type HostResolver = (hostname: string) => Promise<string[]>;

export const systemResolver: HostResolver = async (hostname) => {
  const results = await dns.lookup(hostname, { all: true, verbatim: true });
  return results.map((r) => r.address);
};

/** Resolves a hostname and rejects it if any resolved address is private/reserved. */
export async function assertPublicHost(hostname: string, resolve: HostResolver = systemResolver): Promise<void> {
  if (net.isIP(hostname)) {
    throw new AppError('REDIRECT_REJECTED', 'Links pointing at raw IP addresses are not allowed.');
  }
  let addresses: string[];
  try {
    addresses = await resolve(hostname);
  } catch (err) {
    throw new AppError('UNAVAILABLE', 'Could not reach the video platform. Try again shortly.', { cause: err });
  }
  if (addresses.length === 0 || addresses.some(isPrivateAddress)) {
    throw new AppError('REDIRECT_REJECTED', 'That link resolves to a disallowed network address.');
  }
}
