import { createServer, request, type IncomingMessage, type OutgoingHttpHeaders, type ServerResponse } from 'node:http';
import { timingSafeEqual } from 'node:crypto';
import { parseCookie } from 'cookie';
import { loopbackIpc } from './lib/loopbackIpc.js';
import { isTenantBrokerRoute } from './runtimeRoutePolicy.js';
import type { FreshnessThresholds } from '@campusbus/shared';
import { attachRealtimeWithAuthority } from './realtime/hubCore.js';
import { createRuntimeHubIngress, createRuntimeSocketAuthority, type PrivateEndpoint } from './realtime/runtimeSocket.js';

type Target = Readonly<{ port: number; proxySecret: string }>;
type Route = { scope: 'college' | 'platform'; collegeId: number };
export type GatewayOptions = {
  leaseTenant?: import('./runtimeTenantSlots.js').LeaseTenant;
  publicProxySecret: string;
  platform: Target;
  tenants: ReadonlyMap<number, Target>;
  releaseRevision: string;
  routeSession(token: string): Promise<Route | null>;
};

const HOP = new Set(['connection','keep-alive','proxy-authenticate','proxy-authorization','te','trailer','transfer-encoding','upgrade']);
const TRUSTED_FORWARD = new Set(['accept','accept-language','content-type','cookie','origin','referer','sec-fetch-site','user-agent','x-csrf-token','x-campusbus-client-ip']);
// Reject unknown namespaces before session lookup. Tenant routers still
// validate each method, subpath and account permission.
const tenantRoots = new Set([
  'admin','announcement-reads','announcements','boarding-preference','buses','campus','chat',
  'client-events','driver','notifications','routes','saved-routes','scheduled-trips','service-notices'
]);
const safeMethod = new Set(['GET','HEAD','POST','PUT','PATCH','DELETE','OPTIONS']);
const equal = (a: string, b: string) => Buffer.byteLength(a) === Buffer.byteLength(b) && timingSafeEqual(Buffer.from(a), Buffer.from(b));

function error(res: ServerResponse, status: number, code: string, message: string) {
  if (res.headersSent) { res.destroy(); return; }
  res.writeHead(status, {'Content-Type':'application/json','Cache-Control':'no-store','X-Content-Type-Options':'nosniff','Strict-Transport-Security':'max-age=63072000; includeSubDomains'}).end(JSON.stringify({error:{code,message}}));
}
// Match the Vercel proxy's precise path grammar; never let WHATWG URL
// normalization, encoded separators or Express's permissive routing select a plane.
function verifiedPath(raw: string): URL | null {
  const pathname = raw.split('?')[0] ?? '';
  if (!/^\/api\/[A-Za-z0-9_-]+(?:\/[A-Za-z0-9_-]+)*$/.test(pathname)) return null;
  try {
    const url = new URL(raw, 'http://127.0.0.1');
    return url.origin === 'http://127.0.0.1' && url.pathname === pathname ? url : null;
  } catch { return null; }
}
async function readBody(req: IncomingMessage): Promise<Buffer> {
  const chunks: Buffer[] = [];
  let total = 0;
  for await (const chunk of req) {
    const bytes = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    total += bytes.length;
    if (total > 16 * 1024) throw new Error('PAYLOAD_TOO_LARGE');
    chunks.push(bytes);
  }
  return Buffer.concat(chunks);
}

/**
 * Bound active HTTP work below the auth broker's 16-operation ceiling, with
 * a FIFO waiting room sized for the existing 300-concurrent-request gate.
 * Never cache session-routing decisions across requests. Saturation, timeout
 * and client cancellation shed only the affected request.
 */
function admission(maxActive = 12, maxWaiting = 384, timeoutMs = 10_000) {
  let active = 0;
  const waiting: Array<() => void> = [];
  const acquire = (res: ServerResponse): Promise<(() => void) | undefined> => {
    const permit = () => {
      active++;
      let released = false;
      return () => {
        if(released)return;
        released=true; active--;
        waiting.shift()?.();
      };
    };
    if (res.destroyed) return Promise.resolve(undefined);
    if (active < maxActive) return Promise.resolve(permit());
    if (waiting.length >= maxWaiting) return Promise.resolve(undefined);
    return new Promise(resolve => {
      const cleanup = () => {
        clearTimeout(timer);
        res.off('close',cancel);
        const index=waiting.indexOf(wake);
        if(index>=0)waiting.splice(index,1);
      };
      const cancel = () => { cleanup(); resolve(undefined); };
      const wake = () => {
        cleanup();
        if (res.destroyed) { resolve(undefined); waiting.shift()?.(); return; }
        resolve(permit());
      };
      const timer=setTimeout(cancel,timeoutMs);
      timer.unref();
      res.once('close',cancel);
      waiting.push(wake);
    });
  };
  return acquire;
}

/** Public HTTP gateway. Only opaque session claims and fixed loopback worker ports are available, never SQL/DB credentials. */
export function createRuntimeGateway(opts: GatewayOptions) {
  const targets = [opts.platform, ...opts.tenants.values()];
  const secrets = [opts.publicProxySecret, ...targets.map(t => t.proxySecret)];
  if (!opts.tenants.size || !/^[a-f0-9]{40}$/.test(opts.releaseRevision) || secrets.some(s => s.length < 32) || new Set(secrets).size !== secrets.length ||
      new Set(targets.map(t=>t.port)).size !== targets.length || targets.some(t => !Number.isInteger(t.port) || t.port < 1 || t.port > 65535) ||
      [...opts.tenants.keys()].some(c => !Number.isSafeInteger(c) || c < 1)) throw new Error('Invalid private worker map');
  const collegeIds = [...opts.tenants.keys()];
  let probes = 0;
  const acquire = admission();
  return createServer({headersTimeout: 5_000, requestTimeout: 15_000}, async (req,res) => {
    const method = req.method ?? '';
    const url = verifiedPath(req.url ?? '');
    if (!url || !safeMethod.has(method)) { error(res,404,'NOT_FOUND','Not found.'); return; }
    const path = url.pathname.slice(4);
    if (method === 'GET' && path === '/health') { res.writeHead(200,{'Content-Type':'application/json','Cache-Control':'no-store'}).end('{"status":"ok"}');return; }
    if (method === 'GET' && path === '/ready') {
      if (probes >= 4) { error(res,503,'BACKEND_UNAVAILABLE','CampusBus is temporarily unavailable.'); return; }
      probes++;
      try {
        const ready = await Promise.all(targets.map(async (target,index) => {
          // A probe must never revive an idle college or race its eviction.
          const release=index && opts.leaseTenant ? await opts.leaseTenant(collegeIds[index-1]!,true) : undefined;
          if(index && opts.leaseTenant && !release)return true;
          try {
            const r=await loopbackIpc({port:target.port,path:'/api/ready',method:'GET',timeoutMs:3000,maxResponseBytes:1024});
            return r.headers['x-campusbus-revision']===opts.releaseRevision;
          } finally { release?.(); }
        }));
        if (!ready.every(Boolean)) { error(res,503,'BACKEND_UNAVAILABLE','CampusBus is temporarily unavailable.'); return; }
        res.writeHead(200,{'Content-Type':'application/json','Cache-Control':'no-store','X-CampusBus-Revision':opts.releaseRevision}).end('{"status":"ready"}');
      } catch { error(res,503,'BACKEND_UNAVAILABLE','CampusBus is temporarily unavailable.'); }
      finally { probes--; }
      return;
    }
    const supplied = req.headers['x-campusbus-proxy-key'];
    if (typeof supplied !== 'string' || !equal(supplied,opts.publicProxySecret)) { error(res,503,'BACKEND_UNAVAILABLE','CampusBus is temporarily unavailable.');return; }
    const release = await acquire(res);
    if (!release) {
      if (!res.destroyed) error(res,503,'BACKEND_UNAVAILABLE','CampusBus is temporarily unavailable.');
      return;
    }
    if (res.destroyed) { release(); return; }
    res.once('close',release); res.once('finish',release);
    try {
      let target: Target | undefined;
      let collegeId:number|undefined;
      if (path === '/config' || path === '/super-admin' || path.startsWith('/super-admin/') || isTenantBrokerRoute(method,path)) {
        target = opts.platform;
      } else if (!tenantRoots.has(path.split('/')[1] ?? '')) {
        error(res,404,'NOT_FOUND','Not found.'); return;
      } else {
        const token = parseCookie(req.headers.cookie ?? '').cb_session;
        if (typeof token !== 'string' || token.length < 20 || token.length > 200) { error(res,401,'UNAUTHENTICATED','Sign in to continue.');return; }
        const identity = await opts.routeSession(token);
        if (!identity) { error(res,401,'UNAUTHENTICATED','Sign in to continue.');return; }
        if (identity.scope !== 'college') { error(res,403,'FORBIDDEN_SCOPE','Use the college dashboard for this action.');return; }
        collegeId = identity.collegeId;
        target = opts.tenants.get(collegeId);
      }
      if (!target) { error(res,503,'BACKEND_UNAVAILABLE','CampusBus is temporarily unavailable.');return; }
      const data = await readBody(req);
      if(collegeId && opts.leaseTenant){
        const unpin=await opts.leaseTenant(collegeId);
        if(!unpin)throw new Error('Tenant unavailable');
        if(res.destroyed){unpin();return;}
        res.once('close',unpin);
      }
      const headers: OutgoingHttpHeaders = {};
      for (const [name,value] of Object.entries(req.headers)) if (TRUSTED_FORWARD.has(name) && value !== undefined) headers[name]=value;
      headers['x-campusbus-proxy-key'] = target.proxySecret;
      headers['content-length'] = data.length;
      const upstream = request({hostname:'127.0.0.1',port:target.port,path:url.pathname+url.search,method,headers,timeout:10_000}, pipe => {
        const responseHeaders: OutgoingHttpHeaders = {};
        const excluded = new Set((pipe.headers.connection ?? '').toLowerCase().split(',').map(x=>x.trim()));
        for (const [name,value] of Object.entries(pipe.headers)) if (!HOP.has(name) && !excluded.has(name) && value !== undefined) responseHeaders[name]=value;
        pipe.once('error',()=>res.destroy());
        res.writeHead(pipe.statusCode ?? 502,responseHeaders); pipe.pipe(res);
      });
      upstream.once('timeout',()=>upstream.destroy(new Error('worker timeout')));
      upstream.once('error',()=>error(res,503,'BACKEND_UNAVAILABLE','CampusBus is temporarily unavailable.'));
      res.once('close',()=>upstream.destroy());
      upstream.end(data);
    } catch (e) {
      if ((e as Error).message === 'PAYLOAD_TOO_LARGE') error(res,413,'PAYLOAD_TOO_LARGE','Request body is too large.');
      else error(res,503,'BACKEND_UNAVAILABLE','CampusBus is temporarily unavailable.');
    }
  });
}

/** Public HTTP and direct WSS share the single credential-free gateway.
 * Nothing in this process accepts a database URL; socket tickets retain the
 * existing origin, one-time consumption and subscription authorization rules.
 */
export function createRuntimeGatewayWithRealtime(opts: GatewayOptions & {
  allowedOrigins: string[];
  thresholds?: FreshnessThresholds;
  platformSocket: PrivateEndpoint;
  tenantSockets: ReadonlyMap<number, PrivateEndpoint>;
  hubPlatformSecret: string;
  hubTenantSecrets: ReadonlyMap<number,string>;
}) {
  if (!opts.allowedOrigins.length ||
      opts.tenantSockets.size !== opts.tenants.size ||
      opts.hubTenantSecrets.size !== opts.tenants.size ||
      [...opts.tenants.keys()].some(id => !opts.tenantSockets.has(id) || !opts.hubTenantSecrets.has(id))) {
    throw new Error('Gateway HTTP and realtime tenant bindings must match');
  }
  const keys = [opts.publicProxySecret, opts.platform.proxySecret, opts.platformSocket.secret,
    opts.hubPlatformSecret, ...[...opts.tenants.values()].map(t => t.proxySecret),
    ...[...opts.tenantSockets.values()].map(t => t.secret), ...opts.hubTenantSecrets.values()];
  if (new Set(keys).size !== keys.length) throw new Error('Gateway capabilities require distinct credentials');
  const server = createRuntimeGateway(opts);
  const authority = createRuntimeSocketAuthority(opts.platformSocket, opts.tenantSockets, opts.leaseTenant);
  const hub = attachRealtimeWithAuthority(server, { authority, allowedOrigins:opts.allowedOrigins, thresholds:opts.thresholds });
  const ingress = createRuntimeHubIngress(hub,opts.hubPlatformSecret,opts.hubTenantSecrets);
  return { server, hub, ingress };
}
