import { createServer, type IncomingMessage } from 'node:http';
import { timingSafeEqual } from 'node:crypto';
import { z } from 'zod';
import type { BusLive } from '@campusbus/shared';
import { REVOCATION_CHANNEL } from '../lib/sessions.js';
import { loopbackIpc } from '../lib/loopbackIpc.js';
import { assignedRecipient } from '../services/liveAudience.js';
import type { RealtimeAuthority, SocketData, LiveHub, ListenerHandle } from './hubCore.js';

export interface PrivateEndpoint { port: number; secret: string }
const loopback = new Set(['127.0.0.1', '::1', '::ffff:127.0.0.1']);
const secretShape = /^[a-f0-9]{64}$/;
const hash = z.string().regex(/^[a-f0-9]{64}$/);
const id = z.number().int().positive().max(Number.MAX_SAFE_INTEGER);
const role = z.enum(['student', 'driver', 'admin']);
const claim = z.strictObject({ userId: id, collegeId: id, role, expiresAt: id, sessionHash: hash, scope: z.enum(['college', 'platform']) });
export const list = z.array(hash).max(128);
const collegeSession = z.strictObject({ token_hash: hash, user_id: id, college_id: id, role });
export const ticket = z.strictObject({ ticket: z.string().regex(/^[A-Za-z0-9_-]{43}$/), origin: z.string().max(512) });
export const route = z.strictObject({ me: claim, routeId: id });
export const chat = z.strictObject({ me: claim, tripId: id });
export const fleet = z.strictObject({ me: claim });
export const projectionKeys = z.array(z.strictObject({collegeId:id,busId:id})).min(1).max(64);
const operation = z.enum(['announcements', 'incidents', 'transport']);
const iso = z.string().max(40);
const nullableId = id.nullable();
const forecastState = z.enum(['moving','stationary','stale','poor-accuracy','off-course','unavailable','completed','no-fix','inactive']);
const busSchema = z.strictObject({
  busId:id, busCode:z.string().max(300), busStatus:z.enum(['active','disabled']).optional(), capacity:z.number().int().nonnegative().optional(),
  registrationNumber:z.string().max(300).nullable().optional(), driverName:z.string().max(300).nullable().optional(), passengerCount:z.number().int().nonnegative().nullable().optional(),
  routeId:nullableId, routeCode:z.string().max(300).nullable(), tripId:nullableId, tripActive:z.boolean(), source:z.enum(['production','simulated']).nullable(),
  nextStopIndex:z.number().int().nonnegative(), stopCount:z.number().int().nonnegative(), nextStopName:z.string().max(300).nullable(), completed:z.boolean(), atStopPosition:z.number().int().nonnegative().nullable().optional(),
  forecastState:forecastState.optional(), forecast:z.strictObject({ generatedAt:iso, expiresAt:iso, method:z.literal('ordered-stops'), confidence:z.enum(['low','medium']),
    stops:z.array(z.strictObject({ position:z.number().int().nonnegative(), remainingM:z.number().nonnegative(), etaS:z.number().nonnegative(), arrivalAt:iso, uncertaintyS:z.number().nonnegative(), historyUsed:z.boolean().optional(), confidence:z.enum(['low','medium']).optional(), trend:z.enum(['earlier','later','steady']).optional() })).max(2048) }).nullable().optional(),
  etaToNextStopS:z.number().nullable(), etaUncertaintyS:z.number().nullable(), position:z.strictObject({ lat:z.number(), lng:z.number(), accuracyM:z.number(), headingDeg:z.number().nullable(), speedMps:z.number().nullable(), recordedAt:iso, receivedAt:iso }).nullable(),
  version:z.number().int().nonnegative(), serverTime:iso
});
const fleetResult = z.strictObject({ buses:z.array(busSchema).max(10000), serverTime:iso });
const credentialsEqual = (a: string, b: string) => secretShape.test(a) && secretShape.test(b) && timingSafeEqual(Buffer.from(a,'hex'), Buffer.from(b,'hex'));
const authorize = (req: IncomingMessage) => req.headers.authorization?.match(/^Bearer ([a-f0-9]{64})$/)?.[1] ?? '';

async function requestBody(req: IncomingMessage, max: number): Promise<unknown> {
  if (req.headers['content-type'] !== 'application/json') throw new Error('Expected JSON');
  const chunks: Buffer[] = []; let size=0;
  for await (const chunk of req) { const part=Buffer.isBuffer(chunk)?chunk:Buffer.from(chunk); size+=part.length; if(size>max) throw new Error('Body limit'); chunks.push(part); }
  return JSON.parse(Buffer.concat(chunks).toString('utf8'));
}
function endpoint(ep: PrivateEndpoint) {
  if (!Number.isInteger(ep.port)||ep.port<1||ep.port>65535||!secretShape.test(ep.secret)) throw new Error('Invalid realtime endpoint');
  return ep;
}
async function call(ep: PrivateEndpoint, path: string, payload: unknown, response: boolean=true): Promise<unknown> {
  const r=await loopbackIpc({port:ep.port,path,method:'POST',secret:ep.secret,payload,timeoutMs:5000,
    maxResponseBytes:response?16*1024*1024:1024});
  if(!response)return undefined;
  return JSON.parse(r.body.toString('utf8'));
}

type Dispatch=(path:string,payload:unknown)=>Promise<unknown>;
export function fixedServer(secret:string, paths:ReadonlySet<string>, dispatch:Dispatch) {
  if(!secretShape.test(secret)) throw new Error('Invalid realtime secret');
  let pending=0;
  return createServer({headersTimeout:5000, requestTimeout:5000},async(req,res)=>{
    res.setHeader('Cache-Control','private, no-store');res.setHeader('Content-Type','application/json');
    if(!loopback.has(req.socket.remoteAddress??'')||req.method!=='POST'||!paths.has(req.url??'')||!credentialsEqual(authorize(req),secret)){res.writeHead(403).end();return;}
    if(pending>=16){res.writeHead(503).end();return;}pending++;
    try{const body=await requestBody(req,16*1024);const result=await dispatch(req.url!,body);res.writeHead(200).end(JSON.stringify(result??null));}
    catch(error){if(!res.headersSent)res.writeHead(error instanceof z.ZodError?400:503).end();else res.destroy();}
    finally{pending--;}
  });
}

/** Gateway client. No database URL or SQL transport; worker selection derives only from ticket claims. */
export function createRuntimeSocketAuthority(platform:PrivateEndpoint,tenants:ReadonlyMap<number,PrivateEndpoint>,lease?:import('../runtimeTenantSlots.js').LeaseTenant):RealtimeAuthority {
  endpoint(platform);for(const ep of tenants.values())endpoint(ep);
  if(new Set([platform.secret,...Array.from(tenants.values(),v=>v.secret)]).size!==tenants.size+1)throw new Error('Realtime endpoints need unique secrets');
  const tenant=(me:SocketData)=>{if(me.scope!=='college'||me.expiresAt<=Date.now())throw new Error('Invalid college socket claim');const ep=tenants.get(me.collegeId);if(!ep)throw new Error('No bound college worker');return ep;};
  const tenantCall=async(me:SocketData,path:string,payload:unknown)=>{
    const ep=tenant(me);
    const release=await lease?.(me.collegeId);
    if(lease&&!release)throw new Error('Tenant unavailable');
    try{return await call(ep,path,payload);}finally{release?.();}
  };
  const chunks=async<T>(hashes:string[],path:string,schema:z.ZodType<T[]>)=>{
    const valid:T[]=[];for(let i=0;i<hashes.length;i+=128)valid.push(...schema.parse(await call(platform,path,hashes.slice(i,i+128))));return valid;
  };
  return {
    async consume(t,o){return claim.nullable().parse(await call(platform,'/v1/ticket',{ticket:t,origin:o}))??undefined;},
    async authorizeRoute(me,routeId){return z.boolean().parse(await tenantCall(me,'/v1/route-authorize',{me,routeId}));},
    async routeSnapshot(me,routeId){return z.array(busSchema).max(10000).nullable().parse(await tenantCall(me,'/v1/route-snapshot',{me,routeId}));},
    async authorizeChat(me,tripId){return z.boolean().parse(await tenantCall(me,'/v1/chat-authorize',{me,tripId}));},
    async fleetSnapshot(me){return fleetResult.parse(await tenantCall(me,'/v1/fleet',{me}));},
    async platformFleetSnapshot(){return fleetResult.parse(await call(platform,'/v1/platform-fleet',{}));},
    async platformBusSnapshots(keys){return z.array(busSchema).max(64).parse(await call(platform,'/v1/platform-live',projectionKeys.parse(keys)));},
    async validPlatform(hashes){return new Set(await chunks(hashes,'/v1/platform-valid',z.array(hash)));},
    async validCollege(hashes){return await chunks(hashes,'/v1/college-valid',z.array(collegeSession));}
  };
}

const message = z.discriminatedUnion('kind',[
  z.strictObject({kind:z.literal('operation'), collegeIds:z.array(id).min(1).max(128), change:operation}),
  z.strictObject({kind:z.literal('bus'), collegeId:id, bus:busSchema, recipient:id.optional(), previousRouteId:nullableId.optional()}),
  z.strictObject({kind:z.literal('invalidate'), collegeId:id}),
  z.strictObject({kind:z.literal('notify'), userId:id, event:z.enum(['assignment:updated','assignment:assigned','assignment:acknowledged','trip:ended']), payload:z.strictObject({busId:id.optional(),routeId:id.optional()})}),
  z.strictObject({kind:z.literal('release'),userId:id,routeId:id}),
  z.strictObject({kind:z.literal('chat'),collegeId:id,tripId:id}),
  z.strictObject({kind:z.literal('disconnect-user'),userId:id}),
  z.strictObject({kind:z.literal('disconnect-session'),sessionHash:hash}),
  z.strictObject({kind:z.literal('revoke-college'),collegeId:id}),
  z.strictObject({kind:z.literal('revalidate')}),
]);
type Message=z.infer<typeof message>;

/** Worker-to-gateway events: the authenticated tenant capability, not its payload, bounds every room. */
export function createRuntimeHubIngress(hub:LiveHub,platformSecret:string,tenantSecrets:ReadonlyMap<number,string>){
  const all=[platformSecret,...tenantSecrets.values()];if(all.some(x=>!secretShape.test(x))||new Set(all).size!==all.length)throw new Error('Invalid realtime event credentials');
  let pending=0;
  return createServer({headersTimeout:5000,requestTimeout:5000},async(req,res)=>{
    const auth=authorize(req);const platform=credentialsEqual(auth,platformSecret);const college=[...tenantSecrets].find(([,s])=>credentialsEqual(auth,s))?.[0];
    if(!loopback.has(req.socket.remoteAddress??'')||req.method!=='POST'||req.url!=='/v1/event'||(!platform&&college===undefined)){res.writeHead(403).end();return;}
    if(pending>=32){res.writeHead(503).end();return;}pending++;
    try{
      const p=message.parse(await requestBody(req,256*1024));
      if(!platform&&(('collegeId' in p&&p.collegeId!==college)||('collegeIds' in p&&p.collegeIds.some(x=>x!==college))||p.kind==='revoke-college'||p.kind==='revalidate')){res.writeHead(403).end();return;}
      switch(p.kind){
        case 'operation':hub.publishOperation(p.collegeIds,p.change);break;
        case 'bus':hub.publishBus(p.bus,p.collegeId,undefined,p.previousRouteId,p.recipient);break;
        case 'invalidate':hub.invalidateStudentFleet(p.collegeId);break;
        case 'notify':hub.notifyUser(p.userId,p.event,p.payload,college);break;
        case 'release':hub.releaseDriverRoute(p.userId,p.routeId,college);break;
        case 'chat':hub.publishChat(p.collegeId,p.tripId);break;
        case 'disconnect-user':hub.disconnectUser(p.userId,college);break;
        case 'disconnect-session':hub.disconnectSession(p.sessionHash,college);break;
        case 'revoke-college':hub.revokeCollege?.(p.collegeId);break;
        case 'revalidate':hub.revalidateSessions?.();break;
      }
      res.writeHead(204).end();
    }catch(error){res.writeHead(error instanceof z.ZodError?400:503).end();}finally{pending--;}
  });
}

/** Worker event publisher. Preserve versioned bus audience from the SQL snapshot, not old driver arguments. */
export function createRuntimeHubClient(ep:PrivateEndpoint,onFailure:()=>void=()=>undefined):LiveHub {
  endpoint(ep);let running:Promise<void>|undefined,closed=false;const queue:Message[]=[];
  const flush=async()=>{
    try{
      while(queue.length){
        const item=queue.shift()!;
        try{await call(ep,'/v1/event',item,false);}catch{onFailure();}
      }
    }finally{running=undefined;}
  };
  const publish=(item:Message)=>{if(closed)return;if(queue.length>=256){onFailure();return;}queue.push(item);running??=flush();};
  return {
    publishOperation:(collegeId,change)=>publish({kind:'operation',collegeIds:Array.isArray(collegeId)?collegeId:[collegeId],change}),
    publishBus:(bus:BusLive,collegeId,_driverId,previousRouteId)=>publish({kind:'bus',bus,collegeId,previousRouteId,recipient:assignedRecipient(bus)}),
    invalidateStudentFleet:collegeId=>publish({kind:'invalidate',collegeId}),
    notifyUser:(userId,event,payload)=>{const p=message.safeParse({kind:'notify',userId,event,payload});if(p.success)publish(p.data);else onFailure();},
    releaseDriverRoute:(userId,routeId)=>publish({kind:'release',userId,routeId}),
    publishChat:(collegeId,tripId)=>publish({kind:'chat',collegeId,tripId}),
    disconnectUser:userId=>publish({kind:'disconnect-user',userId}),
    disconnectSession:sessionHash=>publish({kind:'disconnect-session',sessionHash}),
    revokeCollege:collegeId=>publish({kind:'revoke-college',collegeId}),
    revalidateSessions:()=>publish({kind:'revalidate'}),
    // Retirement can follow the HTTP response immediately. Drain committed
    // updates before exiting (worker shutdown has its own hard deadline).
    async close(){closed=true;await running;}
  };
}

/** Platform-owned listener forwards cross-process DB revocations; gateway keeps periodic fallback. */
export function startRuntimeRevocationRelay(acquire:()=>Promise<ListenerHandle>,hub:LiveHub){
  let stopped=false,handle:ListenerHandle|undefined,timer:ReturnType<typeof setTimeout>|undefined,dirty:ReturnType<typeof setTimeout>|undefined,delay=1000;
  const drop=()=>{const old=handle;handle=undefined;old?.client.removeAllListeners();old?.close();};
  const reconnect=()=>{if(stopped)return;drop();if(timer)return;timer=setTimeout(()=>{timer=undefined;void listen();},delay);timer.unref();delay=Math.min(delay*2,30000);};
  const listen=async()=>{try{const h=await acquire();if(stopped){h.close();return;}handle=h;
    // PostgreSQL NOTIFY is not an authenticated sender channel. Even a
    // restricted tenant login can publish arbitrary payloads. Coalesce it
    // into a dirty hint; the gateway checks each socket's real DB authority.
    h.client.on('notification',(n:{channel:string;payload?:string})=>{
      if(stopped||n.channel!==REVOCATION_CHANNEL||dirty)return;
      dirty=setTimeout(()=>{dirty=undefined;if(!stopped)hub.revalidateSessions?.();},500);
      dirty.unref();
    });
    h.client.on('error',reconnect);h.client.on('end',reconnect);await h.client.query(`LISTEN ${REVOCATION_CHANNEL}`);delay=1000;
  }catch{reconnect();}};
  void listen();return()=>{stopped=true;clearTimeout(timer);clearTimeout(dirty);drop();};
}
