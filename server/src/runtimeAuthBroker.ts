import { createServer, type IncomingMessage } from 'node:http';
import { timingSafeEqual } from 'node:crypto';
import { z } from 'zod';
import { loopbackIpc } from './lib/loopbackIpc.js';
import type { SessionRecord } from './lib/sessions.js';
import type { ActivityFeature } from './services/meaningfulActivity.js';

const tokenSchema = z.string().min(20).max(200);
const features = ['route_saved', 'live_route_requested', 'production_trip_started', 'assignment_created'] as const;
const featureRole: Record<ActivityFeature, SessionRecord['role']> = {
  route_saved: 'student', live_route_requested: 'student', production_trip_started: 'driver', assignment_created: 'admin'
};
const bodySchema = z.strictObject({ token: tokenSchema });
const activitySchema = bodySchema.extend({ feature: z.enum(features) });
const loopback = new Set(['127.0.0.1', '::1', '::ffff:127.0.0.1']);
const secretShape = /^[a-f0-9]{64}$/;

const equalSecret = (a: string, b: string) => secretShape.test(a) && secretShape.test(b) &&
  timingSafeEqual(Buffer.from(a, 'hex'), Buffer.from(b, 'hex'));

async function body(req: IncomingMessage): Promise<unknown> {
  if (req.headers['content-type'] !== 'application/json') throw new Error('Expected JSON');
  let size = 0;
  const chunks: Buffer[] = [];
  for await (const chunk of req) {
    const bytes = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    size += bytes.length;
    if (size > 2048) throw new Error('Body exceeds broker limit');
    chunks.push(bytes);
  }
  return JSON.parse(Buffer.concat(chunks).toString('utf8'));
}

type BrokerOptions = {
  gatewaySecret: string;
  tenantSecrets: ReadonlyMap<number, string>;
  findSession(token: string): Promise<SessionRecord | null>;
  observeActivity(actor: { id: number; role: SessionRecord['role'] }, feature: ActivityFeature): Promise<void> | undefined;
};

/** Fixed private broker protocol: token resolution and consent-gated activity only; never SQL or caller-selected roles. */
export function createRuntimeAuthBroker(opts: BrokerOptions) {
  const secrets = [...opts.tenantSecrets];
  if (!secretShape.test(opts.gatewaySecret) || secrets.some(([collegeId, secret]) => !Number.isSafeInteger(collegeId) || collegeId < 1 || !secretShape.test(secret)) ||
      new Set([opts.gatewaySecret, ...secrets.map(([, secret]) => secret)]).size !== secrets.length + 1) {
    throw new Error('Runtime broker requires unique high-entropy gateway and tenant credentials');
  }
  let pending = 0;
  return createServer({ headersTimeout: 5_000, requestTimeout: 5_000 }, async (req, res) => {
    res.setHeader('Cache-Control', 'private, no-store');
    res.setHeader('Content-Type', 'application/json');
    if (!loopback.has(req.socket.remoteAddress ?? '') || req.method !== 'POST') { res.writeHead(403).end(); return; }
    const authorization = req.headers.authorization?.match(/^Bearer ([a-f0-9]{64})$/)?.[1] ?? '';
    const gateway = equalSecret(authorization, opts.gatewaySecret);
    const college = secrets.find(([, secret]) => equalSecret(authorization, secret))?.[0];
    const path = req.url;
    if ((path === '/v1/route' && !gateway) || ((path === '/v1/session' || path === '/v1/activity') && college === undefined) ||
        !['/v1/route', '/v1/session', '/v1/activity'].includes(path ?? '')) { res.writeHead(403).end(); return; }
    if (pending >= 16) { res.writeHead(503).end(); return; }
    pending++;
    try {
      const payload = await body(req);
      const parsed = (path === '/v1/activity' ? activitySchema : bodySchema).safeParse(payload);
      if (!parsed.success) { res.writeHead(400).end(); return; }
      const session = await opts.findSession(parsed.data.token);
      if (!session || session.userStatus !== 'active') { res.writeHead(200).end('null'); return; }
      if (path === '/v1/route') {
        if (session.scope === 'platform' && !session.platformGranted) { res.writeHead(200).end('null'); return; }
        res.writeHead(200).end(JSON.stringify({ scope: session.scope, collegeId: session.collegeId }));
        return;
      }
      if (session.scope !== 'college' || session.collegeId !== college) { res.writeHead(200).end('null'); return; }
      if (path === '/v1/session') {
        res.writeHead(200).end(JSON.stringify(session));
        return;
      }
      const activity = activitySchema.parse(payload);
      if (session.collegeStatus !== 'active' || session.mustChangePassword || session.platformGranted ||
          featureRole[activity.feature] !== session.role) { res.writeHead(403).end(); return; }
      await opts.observeActivity({ id: session.userId, role: session.role }, activity.feature);
      res.writeHead(204).end();
    } catch {
      // Never expose tokens, raw SQL, privileges, identity records or internal database errors.
      if (!res.headersSent) res.writeHead(503).end(); else res.destroy();
    } finally { pending--; }
  });
}

type Route = { scope: 'college' | 'platform'; collegeId: number };

/** The endpoint is selected by trusted launch configuration and must stay on loopback. */
export function runtimeAuthBrokerClient(port: number, secret: string) {
  if (!Number.isInteger(port) || port < 1 || port > 65535 || !secretShape.test(secret)) throw new Error('Invalid private runtime broker config');
  const call = async (route: 'route' | 'session' | 'activity', payload: unknown) => {
    const result=await loopbackIpc({port,path:'/v1/'+route,method:'POST',secret,payload,timeoutMs:5000,
      maxResponseBytes:route==='activity'?1024:16*1024});
    return result.body;

  };
  return {
    async route(token: string): Promise<Route | null> {
      return JSON.parse((await call('route',{token})).toString('utf8')) as Route|null;
    },
    async session(token: string): Promise<SessionRecord | null> {
      const raw=JSON.parse((await call('session',{token})).toString('utf8')) as SessionRecord|null;
      if (!raw) return null;
      return { ...raw, lastActiveAt: new Date(raw.lastActiveAt),
        absoluteExpiresAt: raw.absoluteExpiresAt ? new Date(raw.absoluteExpiresAt) : null,
        reauthenticatedAt: raw.reauthenticatedAt ? new Date(raw.reauthenticatedAt) : null };
    },
    async observeActivity(token: string, feature: ActivityFeature): Promise<void> {
      await call('activity', {token, feature});
    }
  };
}
