import type { SVGProps } from 'react';
import type { Platform } from '../lib/platform';

type P = SVGProps<SVGSVGElement>;
const base = { width: 20, height: 20, viewBox: '0 0 24 24', fill: 'none', stroke: 'currentColor', strokeWidth: 2, strokeLinecap: 'round', strokeLinejoin: 'round' } as const;

export const IconSettings = (p: P) => (
  <svg {...base} {...p} aria-hidden="true">
    <path d="M12 15a3 3 0 1 0 0-6 3 3 0 0 0 0 6Z" />
    <path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 1 1-4 0v-.09a1.65 1.65 0 0 0-1-1.51 1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 1 1-2.83-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 1 1 0-4h.09a1.65 1.65 0 0 0 1.51-1 1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 1 1 2.83-2.83l.06.06a1.65 1.65 0 0 0 1.82.33h0a1.65 1.65 0 0 0 1-1.51V3a2 2 0 1 1 4 0v.09a1.65 1.65 0 0 0 1 1.51h0a1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 1 1 2.83 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82v0a1.65 1.65 0 0 0 1.51 1H21a2 2 0 1 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1Z" />
  </svg>
);
export const IconClipboard = (p: P) => (
  <svg {...base} {...p} aria-hidden="true">
    <rect x="8" y="2" width="8" height="4" rx="1" />
    <path d="M16 4h2a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2h2" />
  </svg>
);
export const IconDownload = (p: P) => (
  <svg {...base} {...p} aria-hidden="true">
    <path d="M12 3v12M6 11l6 6 6-6M4 21h16" />
  </svg>
);
export const IconShare = (p: P) => (
  <svg {...base} {...p} aria-hidden="true">
    <path d="M12 3v13M7 8l5-5 5 5M5 12v7a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2v-7" />
  </svg>
);
export const IconX = (p: P) => (
  <svg {...base} {...p} aria-hidden="true">
    <path d="M18 6 6 18M6 6l12 12" />
  </svg>
);
export const IconRetry = (p: P) => (
  <svg {...base} {...p} aria-hidden="true">
    <path d="M3 12a9 9 0 1 0 3-6.7L3 8M3 3v5h5" />
  </svg>
);
export const IconCheck = (p: P) => (
  <svg {...base} {...p} aria-hidden="true">
    <path d="M20 6 9 17l-5-5" />
  </svg>
);
export const IconAlert = (p: P) => (
  <svg {...base} {...p} aria-hidden="true">
    <path d="M12 9v4M12 17h.01M10.3 3.9 1.8 18a2 2 0 0 0 1.7 3h17a2 2 0 0 0 1.7-3L13.7 3.9a2 2 0 0 0-3.4 0Z" />
  </svg>
);
export const IconPlus = (p: P) => (
  <svg {...base} {...p} aria-hidden="true">
    <path d="M12 5v14M5 12h14" />
  </svg>
);

export function PlatformGlyph({ platform, className }: { platform: Platform; className?: string }) {
  const common = { className, width: 18, height: 18, viewBox: '0 0 24 24', 'aria-hidden': true } as const;
  if (platform === 'tiktok')
    return (
      <svg {...common} fill="currentColor">
        <path d="M16.6 2h-3.3v13.2a2.9 2.9 0 1 1-2.1-2.8V9a6.3 6.3 0 1 0 5.4 6.2V8.7a7.6 7.6 0 0 0 4.4 1.4V6.8a4.4 4.4 0 0 1-4.4-4.4Z" />
      </svg>
    );
  if (platform === 'instagram')
    return (
      <svg {...common} fill="none" stroke="currentColor" strokeWidth="2">
        <rect x="3" y="3" width="18" height="18" rx="5" />
        <circle cx="12" cy="12" r="4" />
        <circle cx="17.5" cy="6.5" r="1" fill="currentColor" stroke="none" />
      </svg>
    );
  if (platform === 'x')
    return (
      <svg {...common} fill="currentColor">
        <path d="M17.75 3h3.07l-6.7 7.66L22 21h-6.17l-4.83-6.32L5.47 21H2.4l7.17-8.2L2 3h6.32l4.37 5.78L17.75 3Zm-1.08 16.17h1.7L7.4 4.74H5.58l11.09 14.43Z" />
      </svg>
    );
  return (
    <svg {...common} fill="currentColor">
      <path d="M13.5 22v-8h2.7l.4-3.2h-3.1V8.8c0-.9.3-1.5 1.6-1.5h1.6V4.4a22 22 0 0 0-2.4-.1c-2.4 0-4 1.5-4 4.1v2.4H7.6V14h2.7v8h3.2Z" />
    </svg>
  );
}

/** The DownloadPunk mark (matches the app icon). `bare` drops the rounded plate for a transparent background. */
export function LogoMark({ size = 36, bare = false, className }: { size?: number; bare?: boolean; className?: string }) {
  return (
    <svg width={size} height={size} viewBox="0 0 1024 1024" aria-hidden="true" className={className}>
      <defs>
        <linearGradient id="lm-n" x1="0" y1="0" x2="0" y2="1">
          <stop offset="0" stopColor="#ff3de0" />
          <stop offset="1" stopColor="#9b5cff" />
        </linearGradient>
        <linearGradient id="lm-t" x1="0" y1="0" x2="1" y2="0">
          <stop offset="0" stopColor="#22e6ff" />
          <stop offset="1" stopColor="#7c5cff" />
        </linearGradient>
      </defs>
      {!bare && <rect width="1024" height="1024" rx="230" fill="#120a24" />}
      <g fill="none" strokeLinecap="square" strokeLinejoin="miter">
        <path d="M498 196V596M322 432L498 608L674 432" stroke="#22e6ff" strokeWidth="84" opacity=".7" />
        <path d="M526 196V596M350 432L526 608L702 432" stroke="#ff2bd6" strokeWidth="84" opacity=".7" />
        <path d="M512 196V596M336 432L512 608L688 432" stroke="url(#lm-n)" strokeWidth="84" />
        <path d="M262 676V780H762V676" stroke="url(#lm-t)" strokeWidth="56" />
      </g>
    </svg>
  );
}

export function Wordmark({ className = '' }: { className?: string }) {
  return (
    <span className={`font-display font-black tracking-[0.14em] ${className}`}>
      <span className="text-ink">DOWNLOAD</span>
      <span className="neon-text animate-flicker">PUNK</span>
    </span>
  );
}
