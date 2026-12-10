/// <reference types="vite/client" />
/// <reference types="vite-plugin-pwa/client" />

interface ImportMetaEnv {
  /** Public origin of the DownloadPunk API (not a secret). */
  readonly VITE_API_BASE_URL?: string;
}

declare const __APP_VERSION__: string;
