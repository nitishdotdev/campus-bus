import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import '@fontsource-variable/inter';
import './styles/app.css';
import './styles/auth.css';
import { App } from './App';
import { PageBoundary } from './components/PageBoundary';

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <PageBoundary><App /></PageBoundary>
  </StrictMode>
);

if (import.meta.env.PROD && 'serviceWorker' in navigator) {
  window.addEventListener('load', () => {
    void navigator.serviceWorker.register('/sw.js').catch(() => undefined);
  }, { once: true });
}
