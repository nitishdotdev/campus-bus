import { defineConfig, loadEnv } from 'vite';
import react from '@vitejs/plugin-react';

const apiTarget = process.env.CAMPUSBUS_API ?? 'http://127.0.0.1:4000';
const productionFrontend = 'https://ccampusbus.vercel.app';

export default defineConfig(({ command, mode }) => {
  const env = loadEnv(mode, process.cwd());
  const socketUrl = env.VITE_SOCKET_URL;
  const releaseRevision = env.VITE_RELEASE_REVISION;
  const apiBase = env.VITE_API_BASE_URL;
  if (releaseRevision && !/^[a-f0-9]{40}$/.test(releaseRevision)) {
    throw new Error('VITE_RELEASE_REVISION must be a full Git commit SHA.');
  }
  if (apiBase && !/^\/[A-Za-z0-9_-]+(?:\/[A-Za-z0-9_-]+)*$/.test(apiBase)) {
    throw new Error('VITE_API_BASE_URL must be empty or a same-origin path prefix without a trailing slash.');
  }
  const devSocket = command === 'serve' && socketUrl === 'http://localhost:4000';
  if (socketUrl && !devSocket && !/^https:\/\/[a-z0-9-]+(?:\.[a-z0-9-]+)+$/.test(socketUrl)) {
    throw new Error('VITE_SOCKET_URL must be the HTTPS origin of the Render API, without a trailing slash.');
  }
  if (command === 'build' && process.env.VERCEL_ENV === 'production' && !socketUrl) {
    throw new Error('VITE_SOCKET_URL is required for the Vercel production deployment.');
  }

  const connectSrc = socketUrl ? `'self' ${socketUrl.replace('https:', 'wss:')}` : "'self'";
  return {
    plugins: [react(), {
      name: 'campusbus-production-head',
      apply: 'build',
      transformIndexHtml(html) {
        const csp = [
          "default-src 'self'",
          "script-src 'self'",
          "style-src 'self' 'unsafe-inline'",
          "img-src 'self' data: https://*.tile.openstreetmap.org",
          "font-src 'self' data:",
          `connect-src ${connectSrc}`,
          "object-src 'none'",
          "base-uri 'self'",
          "form-action 'self'"
        ].join('; ');
        return {
          html: html.replace('content="/campusbus-social.png"', `content="${productionFrontend}/campusbus-social.png"`),
          tags: [
            { tag: 'meta', attrs: { 'http-equiv': 'Content-Security-Policy', content: csp }, injectTo: 'head-prepend' },
            ...(releaseRevision ? [{ tag: 'meta', attrs: { name: 'campusbus-revision', content: releaseRevision } }] : [])
          ]
        };
      }
    }],
    server: {
      proxy: {
        '/api': { target: apiTarget, changeOrigin: false },
        '/socket.io': { target: apiTarget, ws: true, changeOrigin: false }
      }
    },
    build: { outDir: 'dist', sourcemap: false, target: 'es2022' }
  };
});
