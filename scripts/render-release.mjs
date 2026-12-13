import { pathToFileURL } from 'node:url';

const revisionPattern = /^[a-f0-9]{40}$/;
const servicePattern = /^srv-[a-z0-9]+$/;

export async function requestRenderRelease({
  mode = 'native', revision, serviceId, hook, origin, fetchImpl = fetch
}) {
  if (mode === 'native') return 'native';
  if (mode !== 'workflow') throw new Error('Unknown Render release mode; expected native or workflow.');
  if (!revisionPattern.test(revision ?? '')) throw new Error('Expected a full lowercase release SHA.');
  if (!servicePattern.test(serviceId ?? '')) throw new Error('Configure the exact Render service ID.');

  let target;
  try { target = new URL(hook); } catch { throw new Error('Configure the Render deploy hook as a production secret.'); }
  if (target.origin !== 'https://api.render.com' || target.pathname !== `/deploy/${serviceId}` ||
      target.username || target.password || target.hash ||
      target.searchParams.getAll('key').length !== 1 || !target.searchParams.get('key') ||
      [...target.searchParams.keys()].some(key => key !== 'key')) {
    throw new Error('Render deploy hook must match the configured service and contain only its deploy key.');
  }
  let readiness;
  try {
    const service = new URL(origin);
    if (service.protocol !== 'https:' || service.username || service.password ||
        service.pathname !== '/' || service.search || service.hash) throw new Error();
    readiness = new URL('/api/ready', service);
  } catch { throw new Error('Configure the HTTPS Render origin without a path or credentials.'); }

  try {
    const ready = await fetchImpl(readiness, {
      redirect: 'error', headers: { 'Cache-Control': 'no-cache' }, signal: AbortSignal.timeout(10_000)
    });
    if (ready.status === 200 && ready.headers.get('x-campusbus-revision') === revision &&
        (await ready.json())?.status === 'ready') return 'already-ready';
  } catch {
    // A cold start is not proof the requested revision is deployed. The pinned, environment-gated
    // workflow owns backend initiation in this mode; the subsequent full revision gate is mandatory.
  }

  target.searchParams.set('ref', revision);
  let response;
  try {
    response = await fetchImpl(target, { method: 'POST', redirect: 'error', signal: AbortSignal.timeout(20_000) });
  } catch {
    // An ambiguous response can mean Render queued a deploy. Never print a URL or retry this POST here.
    throw new Error('Render deploy request outcome unknown. Check the service Events/Deploys before retrying.');
  }
  if (!response.ok) throw new Error(`Render did not accept the pinned deploy request (HTTP ${response.status}). Check service Events/Deploys.`);
  return 'requested';
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  try {
    const result = await requestRenderRelease({
      mode: process.env.RENDER_RELEASE_MODE || 'native',
      revision: process.env.RELEASE_SHA,
      hook: process.env.RENDER_DEPLOY_HOOK_URL,
      serviceId: process.env.RENDER_SERVICE_ID,
      origin: process.env.RENDER_ORIGIN
    });
    if (result === 'native') console.log('Render native mode: waiting for the checks-gated provider deploy.');
    else if (result === 'already-ready') console.log('Render already serves the verified target; skipping the deploy request.');
    else console.log('Render accepted a deploy request pinned to the verified SHA. Readiness must still match.');
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
