// @vitest-environment node
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import sharp from 'sharp';
import { describe, expect, it } from 'vitest';
import { manifest } from '../pwa-manifest.ts';

const root = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const pub = (p: string) => path.join(root, 'public', p.replace(/^\//, ''));
const BG = [0x07, 0x04, 0x0e];

describe('web app manifest (Android installation)', () => {
  it('has the fields Chrome and Samsung Internet need to install a standalone app', () => {
    expect(manifest).toMatchObject({
      id: '/',
      name: 'DownloadPunk',
      short_name: 'DownloadPunk',
      start_url: '/',
      scope: '/',
      display: 'standalone',
      background_color: '#07040e',
      theme_color: '#07040e',
    });
  });

  it('lists 192 and 512 px icons for "any" and "maskable", and every file exists at its declared size', async () => {
    const icons = manifest.icons!;
    for (const purpose of ['any', 'maskable']) {
      expect(icons.filter((i) => i.purpose === purpose).map((i) => i.sizes).sort()).toEqual(['192x192', '512x512']);
    }
    for (const icon of icons) {
      const meta = await sharp(pub(icon.src)).metadata();
      expect(`${meta.width}x${meta.height}`).toBe(icon.sizes);
      expect(meta.format).toBe('png');
    }
  });

  it('uses Android-specific maskable files, not the iOS home-screen icon', () => {
    const maskable = manifest.icons!.filter((i) => i.purpose === 'maskable').map((i) => i.src);
    expect(maskable.every((src) => src.includes('android'))).toBe(true);
    expect(manifest.icons!.some((i) => i.src.includes('apple'))).toBe(false);
  });

  it('accepts links shared from other Android apps through the existing launch parameters', () => {
    expect(manifest.share_target).toEqual({ action: '/', method: 'GET', params: { title: 'title', text: 'text', url: 'url' } });
  });
});

describe('Android maskable icon', () => {
  async function pixels(file: string) {
    const { data, info } = await sharp(pub(file)).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
    const at = (x: number, y: number) => {
      const i = (y * info.width + x) * 4;
      return [data[i]!, data[i + 1]!, data[i + 2]!, data[i + 3]!];
    };
    return { at, size: info.width };
  }
  const diff = (p: number[]) => Math.max(...BG.map((c, i) => Math.abs(p[i]! - c)));

  it.each(['icon-android-maskable-512.png', 'icon-android-maskable-192.png'])('%s keeps the symbol inside the 80%% safe zone', async (file) => {
    const { at, size } = await pixels(file);
    const c = (size - 1) / 2;
    let brightInside = 0;
    const transparent: string[] = [];
    const outside: string[] = [];
    for (let y = 0; y < size; y++) {
      for (let x = 0; x < size; x++) {
        const p = at(x, y);
        if (p[3] !== 255) transparent.push(`${x},${y}`); // launchers must never show a transparent hole
        const r = Math.hypot(x - c, y - c) / size;
        if (r > 0.4) {
          if (diff(p) >= 40) outside.push(`${x},${y}`);
        } else if (diff(p) > 150) brightInside++;
      }
    }
    expect(transparent).toEqual([]);
    expect(outside, 'symbol pixels outside the safe zone').toEqual([]);
    expect(brightInside).toBeGreaterThan(size * size * 0.03); // the neon symbol is actually there
  });

  it('has a full-bleed background matching background_color at the edges (no square plate, no visible circle on the splash screen)', async () => {
    const { at, size } = await pixels('icon-android-maskable-512.png');
    const c = (size - 1) / 2;
    for (let a = 0; a < 360; a += 3) {
      for (const r of [0.47, 0.5]) {
        const x = Math.round(c + Math.cos((a * Math.PI) / 180) * r * size);
        const y = Math.round(c + Math.sin((a * Math.PI) / 180) * r * size);
        expect(diff(at(Math.min(size - 1, x), Math.min(size - 1, y)))).toBeLessThanOrEqual(6);
      }
    }
    for (const [x, y] of [[0, 0], [size - 1, 0], [0, size - 1], [size - 1, size - 1], [Math.round(size * 0.12), Math.round(size * 0.12)]]) {
      expect(diff(at(x!, y!))).toBeLessThanOrEqual(2);
    }
  });
});

describe('iPhone assets are preserved', () => {
  it('index.html still references the iOS icon, launch screens and standalone/safe-area settings', async () => {
    const html = await fs.readFile(path.join(root, 'index.html'), 'utf8');
    expect(html).toContain('<link rel="apple-touch-icon" href="/apple-touch-icon.png" />');
    expect(html).toContain('viewport-fit=cover');
    expect(html).toContain('<meta name="apple-mobile-web-app-capable" content="yes" />');
    expect(html).toContain('<meta name="apple-mobile-web-app-status-bar-style" content="black-translucent" />');
    const splashes = [...html.matchAll(/rel="apple-touch-startup-image"[^>]*href="([^"]+)"/g)].map((m) => m[1]!);
    expect(splashes).toHaveLength(11);
    for (const s of splashes) {
      const [, w, h] = /splash-(\d+)x(\d+)\.png$/.exec(s)!;
      const meta = await sharp(pub(s)).metadata();
      expect(`${meta.width}x${meta.height}`).toBe(`${w}x${h}`);
    }
    const apple = await sharp(pub('apple-touch-icon.png')).metadata();
    expect(`${apple.width}x${apple.height}`).toBe('180x180');
  });
});

describe('startup: one animated intro, no separate static logo', () => {
  it('iOS launch images contain no logo: only the dark opening frame of the animated intro', async () => {
    const files = (await fs.readdir(pub('splash'))).filter((f) => f.endsWith('.png'));
    expect(files).toHaveLength(11);
    for (const f of files) {
      const { data, info } = await sharp(pub(`splash/${f}`)).removeAlpha().raw().toBuffer({ resolveWithObject: true });
      let brightest = 0;
      for (let i = 0; i < data.length; i += 3) brightest = Math.max(brightest, data[i]!, data[i + 1]!, data[i + 2]!);
      // The old logo had neon pixels (> 200); the intro background never exceeds a dim purple.
      expect(brightest, f).toBeLessThan(80);
      // Centre matches the intro's opening frame: #07040e under a 22% violet haze -> about rgb(33, 16, 63).
      const cx = Math.floor(info.width / 2);
      const cy = Math.floor(info.height * 0.45);
      const i = (cy * info.width + cx) * 3;
      const [r, g, b] = [data[i]!, data[i + 1]!, data[i + 2]!];
      expect(Math.abs(r - 33) + Math.abs(g - 16) + Math.abs(b - 63), `${f} centre ${r},${g},${b}`).toBeLessThan(18);
    }
  }, 30_000);

  it('the intro is static markup in index.html, gated before first paint without waiting for the app bundle', async () => {
    const html = await fs.readFile(path.join(root, 'index.html'), 'utf8');
    const gate = html.indexOf('<script src="/intro-gate.js"></script>');
    const intro = html.indexOf('<div id="intro"');
    const app = html.indexOf('<script type="module"');
    expect(gate).toBeGreaterThan(0);
    expect(gate).toBeLessThan(html.indexOf('</head>'));
    expect(intro).toBeGreaterThan(0);
    expect(intro).toBeLessThan(app);
    expect(html).toContain('Link in. Video out.');
  });
});
