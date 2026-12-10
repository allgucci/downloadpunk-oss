import { useSyncExternalStore } from 'react';

/** Chrome's (non-standard) install prompt event. Samsung Internet and Safari may never fire it. */
interface BeforeInstallPromptEvent extends Event {
  prompt(): Promise<void>;
  readonly userChoice: Promise<{ outcome: 'accepted' | 'dismissed' }>;
}

export type InstallState = 'unavailable' | 'available' | 'installed';

let deferred: BeforeInstallPromptEvent | null = null;
let state: InstallState = 'unavailable';
const listeners = new Set<() => void>();

function set(next: InstallState) {
  state = next;
  listeners.forEach((l) => l());
}

/**
 * Captures the browser's install prompt so it can be offered from Settings instead of as a banner. Must run at
 * startup: the event can fire before React renders. Only active where `enabled` (Android) - elsewhere the
 * browser's own behaviour is left untouched.
 */
export function initInstallPrompt(enabled: boolean, win: Window = window): () => void {
  if (!enabled) return () => undefined;
  const onPrompt = (e: Event) => {
    e.preventDefault(); // no automatic mini-infobar; the option lives quietly in Settings
    deferred = e as BeforeInstallPromptEvent;
    if (state !== 'installed') set('available');
  };
  const onInstalled = () => {
    deferred = null;
    set('installed');
  };
  win.addEventListener('beforeinstallprompt', onPrompt);
  win.addEventListener('appinstalled', onInstalled);
  return () => {
    win.removeEventListener('beforeinstallprompt', onPrompt);
    win.removeEventListener('appinstalled', onInstalled);
  };
}

/** Shows the browser's install dialog. The captured prompt can only be used once. */
export async function promptInstall(): Promise<'accepted' | 'dismissed' | 'unavailable'> {
  const e = deferred;
  if (!e) return 'unavailable';
  deferred = null;
  set('unavailable');
  try {
    await e.prompt();
    const { outcome } = await e.userChoice;
    if (outcome === 'accepted') set('installed');
    return outcome;
  } catch {
    return 'unavailable';
  }
}

export function getInstallState(): InstallState {
  return state;
}

function subscribe(l: () => void) {
  listeners.add(l);
  return () => {
    listeners.delete(l);
  };
}

export function useInstallState(): InstallState {
  return useSyncExternalStore(subscribe, getInstallState, getInstallState);
}

/** Test helper. */
export function resetInstallStateForTests() {
  deferred = null;
  state = 'unavailable';
}
