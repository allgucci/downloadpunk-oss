import { execFile } from 'node:child_process';
import dgram from 'node:dgram';
import dns from 'node:dns';
import fs from 'node:fs/promises';
import http from 'node:http';
import https from 'node:https';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { Ffmpeg } from '../src/media/ffmpeg.js';
import { closePinnedFetch, isBlockedConnection, pinnedFetch, startPinnedProxy, withPinnedProxy } from '../src/net/egress.js';
import { resolveShortUrl } from '../src/net/resolveShortUrl.js';
import { parseVideoUrl } from '../src/platforms/detect.js';
import { AppError } from '../src/errors.js';

/**
 * DNS-rebinding regression tests. A tiny local DNS server answers every name in `records` with the given IPv4
 * address (loopback here). The application's own pre-check is given a resolver that returns a *public* address -
 * exactly what an attacker's rebinding name does on the first query - so only connect-time pinning can stop the
 * request. Each test also proves that no connection reached the private target.
 */

const records = new Map<string, string>();

function encodeName(name: string): Buffer {
  return Buffer.concat([...name.split('.').map((l) => Buffer.concat([Buffer.from([l.length]), Buffer.from(l)])), Buffer.from([0])]);
}

function dnsAnswer(query: Buffer): Buffer {
  const id = query.subarray(0, 2);
  let o = 12;
  const labels: string[] = [];
  while (query[o]) {
    labels.push(query.subarray(o + 1, o + 1 + query[o]!).toString());
    o += query[o]! + 1;
  }
  const qtype = query.readUInt16BE(o + 1);
  const question = query.subarray(12, o + 5);
  const name = labels.join('.').toLowerCase();
  const ip = records.get(name);
  const header = Buffer.alloc(12);
  id.copy(header, 0);
  header.writeUInt16BE(ip ? 0x8180 : 0x8183, 2); // response, recursion available; NXDOMAIN for unknown names
  header.writeUInt16BE(1, 4);
  if (!ip || qtype !== 1) return Buffer.concat([header, question]); // AAAA / unknown: no answers
  header.writeUInt16BE(1, 6);
  const answer = Buffer.alloc(16);
  answer.writeUInt16BE(0xc00c, 0); // pointer to the question name
  answer.writeUInt16BE(1, 2); // A
  answer.writeUInt16BE(1, 4); // IN
  answer.writeUInt32BE(0, 6); // TTL 0: every query is answered afresh, like a rebinding server
  answer.writeUInt16BE(4, 10);
  ip.split('.').forEach((n, i) => answer.writeUInt8(Number(n), 12 + i));
  return Buffer.concat([header, question, answer]);
}

let dnsServer: dgram.Socket;
let previousServers: string[];
let target: http.Server;
let targetConnections = 0;

beforeAll(async () => {
  dnsServer = dgram.createSocket('udp4');
  dnsServer.on('message', (msg, rinfo) => dnsServer.send(dnsAnswer(msg), rinfo.port, rinfo.address));
  await new Promise<void>((r) => dnsServer.bind(0, '127.0.0.1', () => r()));
  previousServers = dns.getServers();
  dns.setServers([`127.0.0.1:${dnsServer.address().port}`]);

  target = http.createServer((_req, res) => res.end('internal secret'));
  target.on('connection', () => targetConnections++);
  await new Promise<void>((r) => target.listen(0, '127.0.0.1', () => r()));
});

afterAll(async () => {
  dns.setServers(previousServers);
  dnsServer.close();
  await new Promise((r) => target.close(r));
  await closePinnedFetch();
});

const publicFirstAnswer = async () => ['157.240.1.35'];
const port = () => (target.address() as net.AddressInfo).port;

describe('pinned fetch (DNS rebinding)', () => {
  it('the test DNS server really rebinds the name to loopback', async () => {
    records.set('rebind.example', '127.0.0.1');
    const r = new dns.promises.Resolver();
    r.setServers(dns.getServers());
    expect(await r.resolve4('rebind.example')).toEqual(['127.0.0.1']);
  });

  it('refuses to connect when the connect-time lookup returns a private address', async () => {
    records.set('rebind.example', '127.0.0.1');
    const before = targetConnections;
    const err = await pinnedFetch()(`http://rebind.example:${port()}/`, { redirect: 'manual' }).catch((e: unknown) => e);
    expect(isBlockedConnection(err)).toBe(true);
    expect(targetConnections).toBe(before);
  });

  it('refuses IP-literal private targets before opening a socket', async () => {
    const before = targetConnections;
    const err = await pinnedFetch()(`http://127.0.0.1:${port()}/`, { redirect: 'manual' }).catch((e: unknown) => e);
    expect(isBlockedConnection(err)).toBe(true);
    expect(targetConnections).toBe(before);
  });

  it.each(['10.0.0.8', '169.254.169.254', '100.64.0.1', '0.0.0.0'])('refuses a name rebound to %s', async (ip) => {
    records.set('rebind.example', ip);
    const err = await pinnedFetch()(`http://rebind.example:${port()}/`, { redirect: 'manual', signal: AbortSignal.timeout(5000) }).catch((e: unknown) => e);
    expect(isBlockedConnection(err)).toBe(true);
  });

  it('ordinary network failures are not reported as blocked connections', () => {
    expect(isBlockedConnection(new TypeError('fetch failed', { cause: Object.assign(new Error('ECONNREFUSED'), { code: 'ECONNREFUSED' }) }))).toBe(false);
    expect(isBlockedConnection(undefined)).toBe(false);
  });

  it('share-link resolution: a name that passes the pre-check but rebinds at connect time is rejected', async () => {
    records.set('vm.tiktok.com', '127.0.0.1');
    const start = parseVideoUrl('https://vm.tiktok.com/ZMabc123/');
    const err = await resolveShortUrl(start, { resolver: publicFirstAnswer, timeoutMs: 5000 }).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(AppError);
    expect((err as AppError).code).toBe('REDIRECT_REJECTED');
  });
});

/** Test-only lookup that sends every name to loopback (handles the `all` form used by Node's connection code). */
const permissiveLookup = ((_h: string, o: { all?: boolean } | undefined, cb: (e: null, a: unknown, f?: number) => void) =>
  o?.all ? cb(null, [{ address: '127.0.0.1', family: 4 }]) : cb(null, '127.0.0.1', 4)) as unknown as net.LookupFunction;

/** Sends one raw request to the proxy and returns the first response line. */
async function rawProxyRequest(proxyUrl: string, request: string): Promise<string> {
  const { port: p } = new URL(proxyUrl);
  return new Promise((resolve, reject) => {
    const s = net.connect(Number(p), '127.0.0.1', () => s.write(request));
    let buf = '';
    s.on('data', (d) => {
      buf += d.toString('latin1');
      if (buf.includes('\r\n')) {
        resolve(buf.split('\r\n')[0]!);
        s.destroy();
      }
    });
    s.on('error', reject);
    s.on('close', () => resolve(buf.split('\r\n')[0] ?? ''));
  });
}

describe('pinning CONNECT proxy (for ffprobe)', () => {
  const allowCdn = (h: string) => h.endsWith('.fbcdn.net');

  it('refuses anything but CONNECT to an allowed hostname on port 443', async () => {
    const refused: string[] = [];
    await withPinnedProxy({ allowHost: allowCdn, onRefused: (h, r) => refused.push(`${h}: ${r}`) }, async (proxy) => {
      expect(await rawProxyRequest(proxy, 'GET http://video.fbcdn.net/ HTTP/1.1\r\nHost: video.fbcdn.net\r\n\r\n')).toMatch(/^HTTP\/1\.1 405/);
      expect(await rawProxyRequest(proxy, 'CONNECT video.fbcdn.net:80 HTTP/1.1\r\n\r\n')).toMatch(/^HTTP\/1\.1 403/);
      expect(await rawProxyRequest(proxy, 'CONNECT evil.example.com:443 HTTP/1.1\r\n\r\n')).toMatch(/^HTTP\/1\.1 403/);
      expect(await rawProxyRequest(proxy, 'CONNECT 127.0.0.1:443 HTTP/1.1\r\n\r\n')).toMatch(/^HTTP\/1\.1 403/);
    });
    expect(refused).toEqual([
      '(not CONNECT): only CONNECT is supported',
      'video.fbcdn.net: port not allowed',
      'evil.example.com: host not allowed',
      '127.0.0.1: host not allowed',
    ]);
  });

  it('refuses an allowed hostname that rebinds to a private address, without connecting', async () => {
    records.set('scontent.xx.fbcdn.net', '127.0.0.1');
    const before = targetConnections;
    const refused: string[] = [];
    await withPinnedProxy({ allowHost: allowCdn, upstreamPort: port(), onRefused: (h, r) => refused.push(`${h}: ${r}`) }, async (proxy) => {
      expect(await rawProxyRequest(proxy, 'CONNECT scontent.xx.fbcdn.net:443 HTTP/1.1\r\n\r\n')).toMatch(/^HTTP\/1\.1 502/);
    });
    expect(refused).toEqual(['scontent.xx.fbcdn.net: address not allowed']);
    expect(targetConnections).toBe(before);
  });

  it('tunnels to the validated address and closes when done', async () => {
    const permissive = permissiveLookup;
    let proxyUrl = '';
    const body = await withPinnedProxy({ allowHost: allowCdn, lookup: permissive, upstreamPort: port() }, async (proxy) => {
      proxyUrl = proxy;
      return new Promise<string>((resolve, reject) => {
        const s = net.connect(Number(new URL(proxy).port), '127.0.0.1', () =>
          s.write('CONNECT video.fbcdn.net:443 HTTP/1.1\r\n\r\nGET / HTTP/1.1\r\nHost: video.fbcdn.net\r\nConnection: close\r\n\r\n'),
        );
        let buf = '';
        s.on('data', (d) => (buf += d.toString()));
        s.on('end', () => resolve(buf));
        s.on('error', reject);
      });
    });
    expect(body).toMatch(/^HTTP\/1\.1 200 Connection Established/);
    expect(body).toContain('internal secret');
    // The proxy only exists for the duration of the callback.
    await expect(rawProxyRequest(proxyUrl, 'CONNECT video.fbcdn.net:443 HTTP/1.1\r\n\r\n')).rejects.toMatchObject({ code: 'ECONNREFUSED' });
  });
});

describe('ffprobe through the pinning proxy (real ffprobe)', () => {
  const ffmpegPath = process.env.FFMPEG_PATH ?? 'ffmpeg';
  const ffprobePath = process.env.FFPROBE_PATH ?? 'ffprobe';
  const run = promisify(execFile);
  let dir = '';
  let server: https.Server | undefined;
  let requests = 0;

  beforeAll(async () => {
    try {
      dir = await fs.mkdtemp(path.join(os.tmpdir(), 'dp-egress-'));
      // Throwaway certificate created for this run only (never committed).
      await run('openssl', ['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-days', '1', '-subj', '/CN=video.fbcdn.net', '-keyout', path.join(dir, 'k.pem'), '-out', path.join(dir, 'c.pem')], {
        env: { ...process.env, MSYS_NO_PATHCONV: '1' },
      });
      await run(ffmpegPath, ['-v', 'error', '-y', '-f', 'lavfi', '-i', 'testsrc=size=320x240:rate=25', '-f', 'lavfi', '-i', 'sine', '-t', '1', '-c:v', 'libx264', '-c:a', 'aac', '-movflags', '+faststart', path.join(dir, 'v.mp4')]);
      const file = await fs.readFile(path.join(dir, 'v.mp4'));
      server = https.createServer({ key: await fs.readFile(path.join(dir, 'k.pem')), cert: await fs.readFile(path.join(dir, 'c.pem')) }, (req, res) => {
        requests++;
        const m = /bytes=(\d+)-(\d*)/.exec(req.headers.range ?? '');
        const s = m ? Number(m[1]) : 0;
        const e = m?.[2] ? Number(m[2]) : file.length - 1;
        res.writeHead(m ? 206 : 200, { 'content-type': 'video/mp4', 'accept-ranges': 'bytes', 'content-length': e - s + 1, ...(m ? { 'content-range': `bytes ${s}-${e}/${file.length}` } : {}) });
        res.end(file.subarray(s, e + 1));
      });
      await new Promise<void>((r) => server!.listen(0, '127.0.0.1', () => r()));
    } catch {
      server = undefined; // openssl or ffmpeg unavailable: the tests below are skipped
    }
  });

  afterAll(async () => {
    if (server) await new Promise((r) => server!.close(r));
    if (dir) await fs.rm(dir, { recursive: true, force: true });
  });

  const httpsPort = () => (server!.address() as net.AddressInfo).port;

  it('reads stream metadata through the tunnel', async (t) => {
    if (!server) return t.skip();
    const permissive = permissiveLookup;
    const info = await new Ffmpeg(ffmpegPath, ffprobePath, 60_000).probeRemote('https://video.fbcdn.net/v/clip.mp4', 'test-agent', undefined, {
      allowHost: (h) => h.endsWith('.fbcdn.net'),
      proxy: { lookup: permissive, upstreamPort: httpsPort() },
      extraArgs: ['-tls_verify', '0'],
    });
    expect(info).toMatchObject({ videoCodec: 'h264', audioCodec: 'aac', width: 320, height: 240 });
  });

  it('returns no metadata and makes no request when the CDN name rebinds to a private address', async (t) => {
    if (!server) return t.skip();
    records.set('video.fbcdn.net', '127.0.0.1');
    const before = requests;
    const info = await new Ffmpeg(ffmpegPath, ffprobePath, 60_000).probeRemote('https://video.fbcdn.net/v/clip.mp4', undefined, undefined, {
      allowHost: (h) => h.endsWith('.fbcdn.net'),
      proxy: { upstreamPort: httpsPort(), onRefused: () => undefined },
      extraArgs: ['-tls_verify', '0'],
    });
    expect(info).toBeNull();
    expect(requests).toBe(before);
  });

  it('never lets ffprobe bypass the proxy via no_proxy', async (t) => {
    if (!server) return t.skip();
    // Without the environment clean-up, ffprobe would connect straight to localhost (the operating system's DNS
    // resolves it to the test server). Through the proxy, a non-443 port is refused before any connection.
    const saved = process.env.no_proxy;
    process.env.no_proxy = '*';
    try {
      const before = requests;
      const info = await new Ffmpeg(ffmpegPath, ffprobePath, 60_000).probeRemote(`https://localhost:${httpsPort()}/v/clip.mp4`, undefined, undefined, {
        allowHost: (h) => h === 'localhost',
        proxy: { upstreamPort: httpsPort(), onRefused: () => undefined },
        extraArgs: ['-tls_verify', '0'],
      });
      expect(info).toBeNull();
      expect(requests).toBe(before);
    } finally {
      if (saved === undefined) delete process.env.no_proxy;
      else process.env.no_proxy = saved;
    }
  });
});

describe('yt-dlp egress pinning', () => {
  it('passes the pinning proxy to every yt-dlp call and strips proxy variables from its environment', async () => {
    const { YtDlp } = await import('../src/extract/ytdlp.js');
    const saved = { ...process.env };
    process.env.no_proxy = '*';
    process.env.HTTPS_PROXY = 'http://elsewhere:3128';
    process.env.all_proxy = 'socks5://elsewhere:1080';
    try {
      const pinned = new YtDlp({ binary: 'yt-dlp', ffmpegPath: 'ffmpeg', timeoutMs: 1000, proxyUrl: 'http://127.0.0.1:5555' });
      const args = pinned.commonArgs();
      expect(args.slice(args.indexOf('--proxy'), args.indexOf('--proxy') + 2)).toEqual(['--proxy', 'http://127.0.0.1:5555']);
      const env = pinned.processEnv();
      expect(Object.keys(env).filter((k) => /^(no|https?|all)_proxy$/i.test(k))).toEqual([]);
      expect(env.PATH ?? env.Path).toBeDefined();

      const unpinned = new YtDlp({ binary: 'yt-dlp', ffmpegPath: 'ffmpeg', timeoutMs: 1000 });
      expect(unpinned.commonArgs()).not.toContain('--proxy');
    } finally {
      process.env = saved;
    }
  });

  it('is on by default and can be switched off', async () => {
    const { loadConfig } = await import('../src/config.js');
    const base = { SESSION_SECRET: 'x'.repeat(40), DATABASE_URL: 'postgresql://u:p@localhost/db' };
    expect(loadConfig(base).ytdlpEgressPinning).toBe(true);
    expect(loadConfig({ ...base, YTDLP_EGRESS_PINNING: 'on' }).ytdlpEgressPinning).toBe(true);
    expect(loadConfig({ ...base, YTDLP_EGRESS_PINNING: 'off' }).ytdlpEgressPinning).toBe(false);
  });

  it('the long-lived any-host proxy still refuses IP literals, other ports and rebound private names', async () => {
    records.set('cdn.rebind.example', '169.254.169.254');
    const refused: string[] = [];
    const proxy = await startPinnedProxy({ allowHost: () => true, onRefused: (h, r) => refused.push(`${h}: ${r}`) });
    try {
      expect(await rawProxyRequest(proxy.url, 'CONNECT 10.0.0.1:443 HTTP/1.1\r\n\r\n')).toMatch(/^HTTP\/1\.1 403/);
      expect(await rawProxyRequest(proxy.url, 'CONNECT [::1]:443 HTTP/1.1\r\n\r\n')).toMatch(/^HTTP\/1\.1 405|403/);
      expect(await rawProxyRequest(proxy.url, 'CONNECT example.com:22 HTTP/1.1\r\n\r\n')).toMatch(/^HTTP\/1\.1 403/);
      expect(await rawProxyRequest(proxy.url, 'CONNECT cdn.rebind.example:443 HTTP/1.1\r\n\r\n')).toMatch(/^HTTP\/1\.1 502/);
    } finally {
      await proxy.close();
    }
    expect(refused).toContain('10.0.0.1: host not allowed');
    expect(refused).toContain('example.com: port not allowed');
    expect(refused).toContain('cdn.rebind.example: address not allowed');
  });
});
