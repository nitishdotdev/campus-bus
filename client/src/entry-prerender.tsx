import { renderToString } from 'react-dom/server';
import { App, createAppRouter } from './App';
import type { PublicPath } from './lib/publicSite';

export function renderPublicPage(path: PublicPath) {
  const router = createAppRouter(path);
  try {
    return renderToString(<App router={router} />);
  } finally {
    router.dispose();
  }
}
