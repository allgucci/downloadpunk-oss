import type { ManifestOptions } from 'vite-plugin-pwa';

/**
 * Web app manifest (Android/desktop installation). iOS ignores most of it and uses the apple-* tags and launch
 * images in index.html instead.
 */
export const manifest: Partial<ManifestOptions> = {
  id: '/',
  name: 'DownloadPunk',
  short_name: 'DownloadPunk',
  description: 'Save your favourite TikTok, Instagram and Facebook videos in the best available quality.',
  start_url: '/',
  scope: '/',
  display: 'standalone',
  orientation: 'portrait',
  // Also the Android splash-screen background, so it matches the app and the edge of the maskable icon.
  background_color: '#07040e',
  theme_color: '#07040e',
  icons: [
    { src: '/icon-192.png', sizes: '192x192', type: 'image/png', purpose: 'any' },
    { src: '/icon-512.png', sizes: '512x512', type: 'image/png', purpose: 'any' },
    // Android adaptive icons (circle / squircle masks): full-bleed background, symbol inside the safe zone.
    { src: '/icon-android-maskable-192.png', sizes: '192x192', type: 'image/png', purpose: 'maskable' },
    { src: '/icon-android-maskable-512.png', sizes: '512x512', type: 'image/png', purpose: 'maskable' },
  ],
  // Installed Android app: appears in the share sheet of TikTok/Instagram/Facebook. The link arrives as a launch
  // parameter, which the app already handles (?url= / ?text=). Ignored by iOS.
  share_target: {
    action: '/',
    method: 'GET',
    params: { title: 'title', text: 'text', url: 'url' },
  },
};
