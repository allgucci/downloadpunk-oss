// Generates every PNG icon from assets/icon.svg, and the iOS launch screens.
//   npm run icons
// Outputs are committed to public/ so builds never depend on native image tooling.
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import sharp from 'sharp';

const root = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const svg = await fs.readFile(path.join(root, 'assets', 'icon.svg'));
const out = path.join(root, 'public');
const splashDir = path.join(out, 'splash');
await fs.mkdir(splashDir, { recursive: true });

const BG = '#07040e';

async function icon(size, file) {
  await sharp(svg, { density: 384 }).resize(size, size).png({ compressionLevel: 9 }).toFile(path.join(out, file));
}

// Android maskable (adaptive) icons: a separate full-bleed design with the symbol inside the 80% safe zone, so
// circular / rounded-square launcher masks never clip it or reveal a square plate. iOS never uses these.
const androidMaskableSvg = await fs.readFile(path.join(root, 'assets', 'icon-android-maskable.svg'));
async function androidMaskable(size, file) {
  await sharp(androidMaskableSvg, { density: 384 }).resize(size, size).flatten({ background: BG }).png({ compressionLevel: 9 }).toFile(path.join(out, file));
}

await icon(180, 'apple-touch-icon.png');
await icon(192, 'icon-192.png');
await icon(512, 'icon-512.png');
await icon(32, 'favicon-32.png');
await androidMaskable(192, 'icon-android-maskable-192.png');
await androidMaskable(512, 'icon-android-maskable-512.png');
await fs.copyFile(path.join(root, 'assets', 'icon.svg'), path.join(out, 'favicon.svg'));

// iOS launch screens (portrait): no logo. Each is the opening frame of the in-app animated intro (.intro in
// src/index.css: dark background, purple and magenta haze, faint scanlines), so the static launch image hands over
// to the animation without a separate logo presentation or a visible change of background.
function introBackground(W, H, dpr) {
  const rem = 16 * dpr;
  const ellipse = (id, cx, cy, rx, ry, color, alpha, end) =>
    `<radialGradient id="${id}" gradientUnits="userSpaceOnUse" cx="0" cy="0" r="1" gradientTransform="translate(${cx} ${cy}) scale(${rx} ${ry})">` +
    `<stop offset="0" stop-color="${color}" stop-opacity="${alpha}"/><stop offset="${end}" stop-color="${color}" stop-opacity="0"/></radialGradient>`;
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}" viewBox="0 0 ${W} ${H}"><defs>
${ellipse('a', W * 0.5, H * 0.45, 40 * rem, 26 * rem, 'rgb(124,58,237)', 0.22, 0.65)}
${ellipse('b', W * 0.85, H * 0.2, 24 * rem, 16 * rem, 'rgb(255,43,214)', 0.08, 0.6)}
<pattern id="s" width="${W}" height="${3 * dpr}" patternUnits="userSpaceOnUse"><rect width="${W}" height="${dpr}" fill="#fff" fill-opacity="0.025"/></pattern>
</defs><rect width="${W}" height="${H}" fill="${BG}"/><rect width="${W}" height="${H}" fill="url(#a)"/><rect width="${W}" height="${H}" fill="url(#b)"/><rect width="${W}" height="${H}" fill="url(#s)"/></svg>`;
}

// [css width, css height, pixel ratio]
export const SPLASH = [
  [440, 956, 3], // 16 Pro Max / 17 Pro Max
  [420, 912, 3], // iPhone Air
  [402, 874, 3], // 16 Pro / 17 Pro
  [430, 932, 3], // 14 Pro Max, 15 Plus/Pro Max, 16 Plus
  [393, 852, 3], // 14 Pro, 15, 15 Pro, 16
  [428, 926, 3], // 12/13 Pro Max, 14 Plus
  [390, 844, 3], // 12, 13, 14, 12/13 Pro
  [375, 812, 3], // X, XS, 11 Pro, 12/13 mini
  [414, 896, 3], // XS Max, 11 Pro Max
  [414, 896, 2], // XR, 11
  [375, 667, 2], // SE 2/3, 8
];

const links = [];
for (const [w, h, dpr] of SPLASH) {
  const W = w * dpr;
  const H = h * dpr;
  const file = `splash-${W}x${H}.png`;
  await sharp(Buffer.from(introBackground(W, H, dpr))).png({ compressionLevel: 9 }).toFile(path.join(splashDir, file));
  links.push(
    `<link rel="apple-touch-startup-image" media="(device-width: ${w}px) and (device-height: ${h}px) and (-webkit-device-pixel-ratio: ${dpr}) and (orientation: portrait)" href="/splash/${file}" />`,
  );
}
console.log(links.join('\n'));
