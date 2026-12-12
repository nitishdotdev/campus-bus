// Vercel can deny .map requests with a minimal text/plain 403 before its 404 route.
// Do not treat arbitrary error bodies as safe: a misconfigured edge could still serve map contents.
export async function isUnpublishedSourceMap(response, notFoundHtml) {
  if (response.status !== 403 && response.status !== 404) return false;
  const mime = response.headers.get('content-type')?.split(';', 1)[0].trim().toLowerCase();
  const body = await response.text();
  if (response.status === 403) {
    return mime === 'text/plain' && (body === '' || body === '\n' || body === '\r\n');
  }
  return body === '' || (mime === 'text/html' && Boolean(notFoundHtml) && body === notFoundHtml);
}
