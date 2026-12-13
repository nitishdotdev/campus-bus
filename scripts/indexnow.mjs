import { readFile } from 'node:fs/promises';
import { pathToFileURL } from 'node:url';

export const origin = 'https://mycampusbus.vercel.app';
const endpoint = 'https://api.indexnow.org/indexnow';
const privatePaths = new Set(['student', 'driver', 'admin', 'super-admin', 'account', 'api', 'demo', 'signin', 'signup', 'choose-role', 'app', '404']);
const options = () => ({ redirect: 'error', signal: AbortSignal.timeout(15_000), headers: { 'cache-control': 'no-cache' } });

async function textDocument(fetcher, url, type) {
  const response = await fetcher(url, options());
  if (response.status !== 200 || !type.test(response.headers.get('content-type') ?? '')) {
    throw new Error(`${new URL(url).pathname} did not return a 200 response of the expected type`);
  }
  return response.text();
}

export async function runIndexNow(args, fetcher = fetch, readKey = async () =>
  JSON.parse(await readFile(new URL('../client/indexnow.json', import.meta.url), 'utf8')).key) {
  const paths = [];
  let submit = false;
  let revision;
  for (const arg of args) {
    if (arg === '--submit' && !submit) submit = true;
    else if (arg.startsWith('--revision=') && revision === undefined) revision = arg.slice(11);
    else if (/^\/(?:[a-z0-9]+(?:-[a-z0-9]+)*)?$/.test(arg) && !privatePaths.has(arg.slice(1))) paths.push(arg);
    else throw new Error('Use [--submit --revision=<full SHA>] /changed-path [...] (public paths only)');
  }
  if (!paths.length) throw new Error('Specify at least one changed public path');
  if ((submit || revision !== undefined) && !/^[a-f0-9]{40}$/.test(revision ?? '')) throw new Error('A full lowercase release SHA is required');
  const urls = [...new Set(paths)].map(path => origin + path);
  if (!submit) return { status: 'dry-run', urls };

  const key = await readKey();
  if (typeof key !== 'string' || !/^[a-f0-9]{32}$/.test(key)) throw new Error('Invalid public IndexNow proof');
  const keyLocation = `${origin}/${key}.txt`;
  const [home, sitemap, proof] = await Promise.all([
    textDocument(fetcher, origin + '/', /^text\/html\b/i),
    textDocument(fetcher, origin + '/sitemap.xml', /^(?:application|text)\/xml\b/i),
    textDocument(fetcher, keyLocation, /^text\/plain\b/i),
  ]);
  const stamps = [...home.matchAll(/<meta\s+name=["']campusbus-revision["']\s+content=["']([a-f0-9]{40})["']\s*\/?\s*>/gi)];
  if (stamps.length !== 1 || stamps[0][1] !== revision) throw new Error('Canonical production does not serve the expected release revision');
  if (proof !== key) throw new Error('Canonical production proof does not match');
  if (!/<urlset\b[^>]*>[\s\S]*<\/urlset>/.test(sitemap)) throw new Error('Invalid production sitemap');
  const allowed = new Set([...sitemap.matchAll(/<loc>\s*([^<>]+?)\s*<\/loc>/g)].map(match => match[1]));
  if (urls.some(url => !allowed.has(url))) throw new Error('Submit only canonical public URLs present in the live sitemap');

  const request = options();
  const response = await fetcher(endpoint, {
    ...request,
    method: 'POST',
    headers: { ...request.headers, 'content-type': 'application/json; charset=utf-8' },
    body: JSON.stringify({ host: new URL(origin).hostname, key, keyLocation, urlList: urls }),
  });
  if (response.status === 200) return { status: 'received', urls };
  if (response.status === 202) return { status: 'key-validation-pending', urls };
  throw new Error(`IndexNow declined the submission (HTTP ${response.status})`);
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  try {
    console.log(JSON.stringify(await runIndexNow(process.argv.slice(2)), null, 2));
  } catch (error) {
    console.error(error instanceof Error ? error.message : 'IndexNow verification failed');
    process.exitCode = 1;
  }
}
