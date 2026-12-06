import { PRODUCTION_ORIGIN, publicPages, type PublicPath } from './publicSite';

export const pageHeadMarker = '<!-- campusbus-page-head -->';
const socialImage = `${PRODUCTION_ORIGIN}/campusbus-social.png`;

function escapeHtml(text: string) {
  return text.replaceAll('&', '&amp;').replaceAll('"', '&quot;').replaceAll('<', '&lt;').replaceAll('>', '&gt;');
}

export function pageHead(path?: PublicPath) {
  if (!path) {
    return '<title data-campusbus-meta>CampusBus</title>\n<meta data-campusbus-meta name="robots" content="noindex" />';
  }

  const { title, description } = publicPages[path];
  const url = PRODUCTION_ORIGIN + path;
  const meta = (attribute: 'name' | 'property', name: string, content: string) =>
    `<meta data-campusbus-meta ${attribute}="${name}" content="${escapeHtml(content)}" />`;

  return [
    `<title data-campusbus-meta>${escapeHtml(title)}</title>`,
    `<link data-campusbus-meta rel="canonical" href="${url}" />`,
    meta('name', 'description', description),
    meta('property', 'og:type', 'website'),
    meta('property', 'og:title', title),
    meta('property', 'og:description', description),
    meta('property', 'og:url', url),
    meta('property', 'og:image', socialImage),
    meta('property', 'og:image:width', '1200'),
    meta('property', 'og:image:height', '630'),
    meta('property', 'og:image:alt', 'CampusBus with an illustrated bus tracking demo.'),
    meta('name', 'twitter:card', 'summary_large_image'),
    meta('name', 'twitter:title', title),
    meta('name', 'twitter:description', description),
    meta('name', 'twitter:image', socialImage),
    meta('name', 'twitter:image:alt', 'CampusBus with an illustrated bus tracking demo.'),
  ].join('\n');
}
