import '@fontsource/orbitron/600.css';
import '@fontsource/orbitron/700.css';
import '@fontsource/orbitron/900.css';
import '@fontsource-variable/jetbrains-mono';
import './index.css';
import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import App from './App';
import { AdminEntry } from './admin/AdminEntry';
import { isAndroid } from './lib/device';
import { initInstallPrompt } from './lib/install';
import { runIntro } from './lib/intro';

// Android only: keep the install prompt for the discreet "Install app" option in Settings.
initInstallPrompt(isAndroid());

// The intro is already playing (static markup in index.html, decided once per launch by intro-gate.js before the
// first paint). Add tap-to-skip and schedule its removal; nothing in the app can replay it.
runIntro();

// The administrator portal (/admin) is a separate, lazily loaded part of the app: the downloader never downloads
// its code. Access is enforced by the API, not by this route.
const isAdmin = /^\/admin(\/|$)/.test(window.location.pathname);

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    {isAdmin ? <AdminEntry /> : <App />}
  </StrictMode>,
);
