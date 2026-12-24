import { createServer, defineConfig, loadEnv } from 'vite';
import react from '@vitejs/plugin-react';
import indexNow from './indexnow.json';
import { PRODUCTION_ORIGIN, publicPages, type PublicPath } from './src/lib/publicSite';
import { llmsTxt, pageHead, pageHeadMarker, robotsTxt } from './src/lib/publicMetadata';

// Public ownership proof for the canonical production homepage. Keep it on releases.
const googleSiteVerification = '<meta name="google-site-verification" content="56XIlLfXD0IZ2FJd1B_2Cgu5cxth95HndgFNBCx83YY" />';

const apiTarget = process.env.CAMPUSBUS_API ?? 'http://127.0.0.1:4000';

export default defineConfig(({ command, mode }) => {
  const env = loadEnv(mode, process.cwd());
  const socketUrl = env.VITE_SOCKET_URL;
  const preview = process.env.VERCEL_ENV === 'preview' || process.env.VERCEL_TARGET_ENV === 'preview';
  if (preview && socketUrl &&
      socketUrl !== (process.env.VERCEL_GIT_COMMIT_REF === 'release/campusbus-prod-readiness'
        ? 'https://campusbus-pr92-ghaziabad.onrender.com'
        : 'https://campus-bus-isolated-release-preview.onrender.com')) {
    throw new Error('Preview sockets require the isolated CampusBus preview service.');
  }
  // Git deployments supply the SHA directly. CLI deployments pass it as a build variable.
  const releaseRevision = env.VITE_RELEASE_REVISION || process.env.VERCEL_GIT_COMMIT_SHA;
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
          "img-src 'self' data: https://tile.openstreetmap.org https://maps.geoapify.com",
          "font-src 'self' data:",
          `connect-src ${connectSrc}`,
          "object-src 'none'",
          "base-uri 'self'",
          "form-action 'self'"
        ].join('; ');
        return {
          html,
          tags: [
            { tag: 'meta', attrs: { 'http-equiv': 'Content-Security-Policy', content: csp }, injectTo: 'head-prepend' },
            ...(preview ? [{ tag: 'meta', attrs: { name: 'robots', content: 'noindex, nofollow' } }] : []),
            ...(releaseRevision ? [{ tag: 'meta', attrs: { name: 'campusbus-revision', content: releaseRevision } }] : [])
          ]
        };
      },
      generateBundle: {
        order: 'post',
        async handler(_options, bundle) {
          const index = bundle['index.html'];
          if (!index || index.type !== 'asset' || typeof index.source !== 'string' || !index.source.includes(pageHeadMarker)) {
            this.error('The CampusBus HTML template is missing its page metadata marker.');
          }
          const template = index.source;
          const rootMarker = '<div id="root"></div>';
          if (!template.includes(rootMarker)) this.error('The CampusBus HTML template has no empty app root.');
          this.emitFile({ type: 'asset', fileName: 'app.html', source: template.replace(pageHeadMarker, pageHead()) });
          const paths = Object.keys(publicPages) as PublicPath[];
          // Use the real route tree and initial signed-out state; no server, fetch, or browser is needed.
          const renderer = await createServer({
            configFile: false,
            appType: 'custom',
            esbuild: { jsx: 'automatic' },
            server: { middlewareMode: true, watch: null, ws: false },
          });
          try {
            const { renderPublicPage } = await renderer.ssrLoadModule('/src/entry-prerender.tsx') as typeof import('./src/entry-prerender');
            for (const path of paths) {
              const body = renderPublicPage(path);
              if (!body.includes('<main') || !body.includes('<h1')) this.error(`Prerendered page is incomplete: ${path}`);
              const verification = path === '/' && !preview ? `\n    ${googleSiteVerification}` : '';
              const source = template.replace(pageHeadMarker, () => pageHead(path) + verification)
                .replace(rootMarker, () => `<div id="root">${body}</div>`);
              if (path === '/') index.source = source;
              else this.emitFile({ type: 'asset', fileName: `${path.slice(1)}.html`, source });
            }
          } finally {
            await renderer.close();
          }
          const urls = paths.map((path) => `  <url><loc>${PRODUCTION_ORIGIN}${path}</loc></url>`).join('\n');
          const sitemap = `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n${urls}\n</urlset>\n`;
          this.emitFile({ type: 'asset', fileName: 'robots.txt', source: preview ? 'User-agent: *\nDisallow: /\n' : robotsTxt(PRODUCTION_ORIGIN) });
          if (!preview) {
            if (!/^[a-f0-9]{32}$/.test(indexNow.key)) this.error('Invalid public IndexNow proof format.');
            this.emitFile({ type: 'asset', fileName: `${indexNow.key}.txt`, source: indexNow.key });
            this.emitFile({ type: 'asset', fileName: '.well-known/security.txt', source:
              `Contact: ${PRODUCTION_ORIGIN}/contact#security-reporting\nExpires: 2027-06-13T00:00:00Z\nPreferred-Languages: en\nCanonical: ${PRODUCTION_ORIGIN}/.well-known/security.txt\n`
            });

            this.emitFile({ type: 'asset', fileName: 'sitemap.xml', source: sitemap });
            this.emitFile({ type: 'asset', fileName: 'llms.txt', source: llmsTxt() });
          }
        }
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
