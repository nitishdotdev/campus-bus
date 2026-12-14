import { faqs, PRODUCTION_ORIGIN, productDescription, publicPages, supportEmail, type PublicPath } from './publicSite';

export const pageHeadMarker = '<!-- campusbus-page-head -->';
const socialImage = `${PRODUCTION_ORIGIN}/brand/social-preview.png`;
const socialImageAlt = 'CampusBus wordmark alongside the illustrated yellow bus logo.';

// Stable entity identifiers. Every page refers to these by @id so the graph stays one connected entity set.
const ids = {
  organization: `${PRODUCTION_ORIGIN}/#organization`,
  website: `${PRODUCTION_ORIGIN}/#website`,
  application: `${PRODUCTION_ORIGIN}/#application`,
  logo: `${PRODUCTION_ORIGIN}/#logo`,
} as const;

const pageTypes: Partial<Record<PublicPath, string>> = {
  '/': 'WebPage',
  '/about': 'AboutPage',
  '/contact': 'ContactPage',
  '/faq': 'FAQPage',
};

function escapeHtml(text: string) {
  return text.replaceAll('&', '&amp;').replaceAll('"', '&quot;').replaceAll('<', '&lt;').replaceAll('>', '&gt;');
}

/** Serialises JSON for an inline script. Escaping "<" stops a value from closing the script element. */
function scriptJson(data: unknown) {
  return JSON.stringify(data).replaceAll('<', '\\u003c');
}

function siteNodes(): Record<string, unknown>[] {
  return [
    {
      '@type': 'Organization',
      '@id': ids.organization,
      name: 'CampusBus',
      url: `${PRODUCTION_ORIGIN}/`,
      logo: { '@id': ids.logo },
      description: productDescription,
    },
    {
      '@type': 'ImageObject',
      '@id': ids.logo,
      url: `${PRODUCTION_ORIGIN}/brand/campusbus-logo.png`,
      contentUrl: `${PRODUCTION_ORIGIN}/brand/campusbus-logo.png`,
      encodingFormat: 'image/png',
      width: 512,
      height: 512,
    },
    {
      '@type': 'WebSite',
      '@id': ids.website,
      url: `${PRODUCTION_ORIGIN}/`,
      name: 'CampusBus',
      inLanguage: 'en-IN',
      publisher: { '@id': ids.organization },
    },
    {
      '@type': 'SoftwareApplication',
      '@id': ids.application,
      name: 'CampusBus',
      url: `${PRODUCTION_ORIGIN}/`,
      applicationCategory: 'TransportationApplication',
      operatingSystem: 'Any (web browser)',
      description: productDescription,
      provider: { '@id': ids.organization },
      audience: { '@type': 'Audience', audienceType: 'Students, bus drivers and campus administrators' },
    },
  ];
}

function pageNodes(path: PublicPath): Record<string, unknown>[] {
  const { title, description } = publicPages[path];
  const url = path === '/' ? `${PRODUCTION_ORIGIN}/` : `${PRODUCTION_ORIGIN}${path}`;
  const pageId = `${url}#webpage`;
  const breadcrumbId = `${url}#breadcrumb`;
  const isHome = path === '/';
  const type = pageTypes[path] ?? 'WebPage';

  const page: Record<string, unknown> = {
    '@type': type,
    '@id': pageId,
    url,
    name: title,
    description,
    inLanguage: 'en-IN',
    isPartOf: { '@id': ids.website },
    about: { '@id': ids.application },
    ...(isHome ? { mainEntity: { '@id': ids.application } } : { breadcrumb: { '@id': breadcrumbId } }),
  };
  if (path === '/faq') {
    // Mirrors the visible FAQ exactly, so the markup describes content the page actually shows.
    page.mainEntity = faqs.map(([question, answer]) => ({
      '@type': 'Question',
      name: question,
      acceptedAnswer: { '@type': 'Answer', text: answer },
    }));
  }

  const nodes: Record<string, unknown>[] = [page];
  if (!isHome) {
    nodes.push({
      '@type': 'BreadcrumbList',
      '@id': breadcrumbId,
      itemListElement: [
        { '@type': 'ListItem', position: 1, name: 'CampusBus', item: `${PRODUCTION_ORIGIN}/` },
        { '@type': 'ListItem', position: 2, name: title.split(' | ')[0], item: url },
      ],
    });
  }
  return nodes;
}

export function pageHead(path?: PublicPath) {
  if (!path) {
    return '<title data-campusbus-meta>CampusBus</title>\n<meta data-campusbus-meta name="robots" content="noindex" />';
  }

  const { title, description } = publicPages[path];
  const url = path === '/' ? `${PRODUCTION_ORIGIN}/` : PRODUCTION_ORIGIN + path;
  const meta = (attribute: 'name' | 'property', name: string, content: string) =>
    `<meta data-campusbus-meta ${attribute}="${name}" content="${escapeHtml(content)}" />`;
  const graph = { '@context': 'https://schema.org', '@graph': [...(path === '/' ? siteNodes() : []), ...pageNodes(path)] };

  return [
    `<title data-campusbus-meta>${escapeHtml(title)}</title>`,
    `<link data-campusbus-meta rel="canonical" href="${url}" />`,
    meta('name', 'description', description),
    meta('property', 'og:type', 'website'),
    meta('property', 'og:locale', 'en_IN'),
    meta('property', 'og:site_name', 'CampusBus'),
    meta('property', 'og:title', title),
    meta('property', 'og:description', description),
    meta('property', 'og:url', url),
    meta('property', 'og:image', socialImage),
    meta('property', 'og:image:width', '1200'),
    meta('property', 'og:image:height', '630'),
    meta('property', 'og:image:alt', socialImageAlt),
    meta('name', 'twitter:card', 'summary_large_image'),
    meta('name', 'twitter:title', title),
    meta('name', 'twitter:description', description),
    meta('name', 'twitter:image', socialImage),
    meta('name', 'twitter:image:alt', socialImageAlt),
    `<script data-campusbus-meta type="application/ld+json">${scriptJson(graph)}</script>`,
  ].join('\n');
}

/** Private application paths. Access control is enforced by the server; this only keeps well-behaved crawlers out of non-public endpoints. */
const nonPublicPaths = ['/api/', '/socket.io/'];

// Provider policy and documentation links: docs/SEO_AEO_GEO_HANDOFF.md.
const searchCrawlers = ['Googlebot', 'Bingbot', 'DuckDuckBot', 'OAI-SearchBot', 'Claude-SearchBot', 'PerplexityBot'];
const userRetrievalCrawlers = ['ChatGPT-User', 'Claude-User', 'Perplexity-User'];
const trainingCrawlers = ['__usage_ai-training', 'GPTBot', 'ClaudeBot', 'Google-Extended', 'CCBot', 'Applebot-Extended'];

function group(agents: string[], rules: string[]) {
  return [...agents.map((agent) => `User-agent: ${agent}`), ...rules.map((rule) => `Disallow: ${rule}`), ''].join('\n');
}

/**
 * robots.txt policy: search and answer engines and user-requested retrieval may read public pages;
 * dedicated model-training crawlers are disallowed because the owner has not authorised training.
 * Authenticated application shells are protected by noindex and server authorisation, not by robots.txt.
 */
export function robotsTxt(origin: string) {
  return [
    '# Search, answer-engine and user-requested retrieval crawlers may read public pages.',
    group(['*'], nonPublicPaths),
    group(searchCrawlers, nonPublicPaths),
    group(userRetrievalCrawlers, nonPublicPaths),
    '# Dedicated training and model-use agents are disallowed; Google-Extended also affects some Gemini grounding.',
    group(trainingCrawlers, ['/']),
    `Sitemap: ${origin}/sitemap.xml`,
    '',
  ].join('\n');
}

/** Optional, experimental machine-readable summary. Contains only public product facts. */
export function llmsTxt() {
  const pageLines = (Object.keys(publicPages) as PublicPath[])
    .map((path) => `- [${publicPages[path].title.split(' | ')[0]}](${path === '/' ? PRODUCTION_ORIGIN + '/' : PRODUCTION_ORIGIN + path}): ${publicPages[path].description}`);
  return [
    '# CampusBus',
    '',
    `> ${productDescription}`,
    '',
    `Canonical domain: ${PRODUCTION_ORIGIN}`,
    '',
    '## Capabilities',
    '- Live bus positions from driver GPS during active trips, with Live, Weak signal and Last known labels.',
    '- Route and stop views, arrival estimates when recent speed data supports them, and transport announcements.',
    '- Driver trip workflow: sign in, start the assigned trip, share location, end the trip.',
    '- Administrator fleet management: buses, drivers, routes, stops, schedules, assignments and alerts.',
    '- Separate transport data for each college.',
    '- [Public demo](https://mycampusbus.vercel.app/demo): no signup required; bus locations, trips and ETAs are simulated.',
    '',
    '## Public pages',
    ...pageLines,
    '',
    '## Policies',
    `- [Privacy Policy](${PRODUCTION_ORIGIN}/privacy)`,
    `- [Terms of Service](${PRODUCTION_ORIGIN}/terms)`,
    '',
    '## Contact',
    `- Support and privacy inquiries: ${supportEmail} (also listed on the Contact page)`,
    '',
  ].join('\n');
}
