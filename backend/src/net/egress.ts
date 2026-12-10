import type { LookupFunction } from 'node:net';
import net from 'node:net';
import { createGuardedFetch, createGuardedLookup, isGuardedFetchError, type GuardedFetch } from 'guarded-fetch';

/**
 * Outbound connections with DNS pinning.
 *
 * `assertPublicHost` (ssrf.ts) checks a hostname's addresses *before* a request. On its own that leaves a
 * DNS-rebinding window: the HTTP client resolves the name again when it connects, and could receive a different
 * (private) address. The helpers below close that window by validating the addresses inside the very DNS lookup
 * the socket connects with, using guarded-fetch's connector (undici, c-ares resolution, ipaddr.js classification).
 */

let shared: GuardedFetch | undefined;

/** Process-wide fetch whose sockets only ever connect to addresses that passed the public-address check. */
export function pinnedFetch(): GuardedFetch {
  shared ??= createGuardedFetch();
  return shared;
}

/** Releases the shared connection pool (shutdown and tests). */
export async function closePinnedFetch(): Promise<void> {
  const f = shared;
  shared = undefined;
  await f?.close();
}

/** True when a fetch failure was caused by the connect-time address check (a blocked, e.g. rebinding, target). */
export function isBlockedConnection(err: unknown): boolean {
  if (isGuardedFetchError(err)) return true;
  const cause = (err as { cause?: unknown } | null)?.cause;
  return isGuardedFetchError(cause);
}

export interface PinnedProxyOptions {
  /** Hostnames (never IP literals) the tunnel may reach, always on port 443. */
  allowHost: (hostname: string) => boolean;
  /** DNS lookup that validates and pins addresses. Overridable only for tests. */
  lookup?: LookupFunction;
  /** Upstream port actually connected to (tests only; clients may still only ask for :443). */
  upstreamPort?: number;
  /** Upper bound for one tunnel's lifetime. */
  tunnelTimeoutMs?: number;
  /** Maximum simultaneous tunnels. */
  maxTunnels?: number;
  /** Receives one line per refused tunnel (no URLs or paths, hostnames only). */
  onRefused?: (hostname: string, reason: string) => void;
}

const MAX_REQUEST_HEAD = 8 * 1024;

/**
 * Runs `fn` with a short-lived HTTP CONNECT proxy on 127.0.0.1 and closes it afterwards.
 *
 * Child processes that do their own networking (ffprobe) are pointed at this proxy, so their connections get the
 * same pinning as `pinnedFetch`: the proxy accepts only `CONNECT <allowed-host>:443`, resolves the host with the
 * validating lookup and connects to exactly the validated address. TLS stays end-to-end between the child process
 * and the server; the proxy never sees plaintext.
 */
export async function withPinnedProxy<T>(opts: PinnedProxyOptions, fn: (proxyUrl: string) => Promise<T>): Promise<T> {
  const lookup = opts.lookup ?? (createGuardedLookup() as unknown as LookupFunction);
  const tunnelTimeoutMs = opts.tunnelTimeoutMs ?? 30_000;
  const maxTunnels = opts.maxTunnels ?? 8;
  const sockets = new Set<net.Socket>();

  const server = net.createServer((client) => {
    if (sockets.size >= maxTunnels * 2) {
      client.destroy();
      return;
    }
    sockets.add(client);
    client.on('close', () => sockets.delete(client));
    client.on('error', () => client.destroy());
    client.setTimeout(tunnelTimeoutMs, () => client.destroy());

    let head = Buffer.alloc(0);
    const onData = (chunk: Buffer) => {
      head = Buffer.concat([head, chunk]);
      const end = head.indexOf('\r\n\r\n');
      if (end < 0) {
        if (head.length > MAX_REQUEST_HEAD) refuse(400, '(oversized request)', 'oversized request');
        return;
      }
      client.off('data', onData);
      const rest = head.subarray(end + 4);
      const requestLine = head.subarray(0, head.indexOf('\r\n')).toString('latin1');
      const m = /^CONNECT ([^\s:]+):(\d+) HTTP\/1\.[01]$/.exec(requestLine);
      if (!m) return refuse(405, '(not CONNECT)', 'only CONNECT is supported');
      const hostname = m[1]!.toLowerCase();
      if (m[2] !== '443') return refuse(403, hostname, 'port not allowed');
      if (net.isIP(hostname) || !opts.allowHost(hostname)) return refuse(403, hostname, 'host not allowed');

      const upstream = net.connect({ host: hostname, port: opts.upstreamPort ?? 443, lookup });
      sockets.add(upstream);
      upstream.on('close', () => sockets.delete(upstream));
      upstream.setTimeout(tunnelTimeoutMs, () => upstream.destroy());
      let connected = false;
      upstream.once('connect', () => {
        connected = true;
        client.write('HTTP/1.1 200 Connection Established\r\n\r\n');
        if (rest.length) upstream.write(rest);
        client.pipe(upstream);
        upstream.pipe(client);
      });
      upstream.on('error', (err) => {
        if (connected) client.destroy();
        else refuse(502, hostname, isBlockedConnection(err) ? 'address not allowed' : 'upstream connection failed');
      });
      client.on('close', () => upstream.destroy());
    };
    const refuse = (status: number, hostname: string, reason: string) => {
      client.off('data', onData);
      opts.onRefused?.(hostname, reason);
      client.end(`HTTP/1.1 ${status} Refused\r\nConnection: close\r\nContent-Length: 0\r\n\r\n`);
    };
    client.on('data', onData);
  });

  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => resolve());
  });
  const { port } = server.address() as net.AddressInfo;
  try {
    return await fn(`http://127.0.0.1:${port}`);
  } finally {
    for (const s of sockets) s.destroy();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
}
