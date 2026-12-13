import { StrictMode } from 'react';
import { createRoot, hydrateRoot } from 'react-dom/client';
import '@fontsource-variable/inter';
import './styles/app.css';
import './styles/auth.css';
import { App, createAppRouter } from './App';
import { publicPath } from './lib/publicSite';
import { installClientErrorReporting } from './lib/clientMonitor';

installClientErrorReporting();

const root = document.getElementById('root')!;
const app = <StrictMode><App router={createAppRouter()} /></StrictMode>;
if (root.firstElementChild && publicPath(window.location.pathname)) hydrateRoot(root, app);
else createRoot(root).render(app);

if (import.meta.env.PROD && 'serviceWorker' in navigator) {
  window.addEventListener('load', () => {
    void navigator.serviceWorker.register('/sw.js').catch(() => undefined);
  }, { once: true });
}
