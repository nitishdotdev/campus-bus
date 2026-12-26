import { createServer, type Server } from 'node:net';
import { randomBytes } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { startIsolatedWorker, type RuntimePlane } from './runtimeProcessIsolation.js';
import type { ChildProcess } from 'node:child_process';

import { serveTenantLeases, tenantSlots } from './runtimeTenantSlots.js';

const key = () => randomBytes(32).toString('hex');
const sharedNames = ['NODE_ENV','DATABASE_SSL','APP_ORIGINS','PUBLIC_SITE_ORIGIN','COOKIE_SECURE','SERVE_CLIENT','TRUST_PROXY','ALLOW_SIMULATED_GPS',
  'SESSION_TTL_HOURS','TRACKING_LIVE_MAX_AGE_S','TRACKING_STALE_AFTER_S','GEOFENCE_RADIUS_M','GEOFENCE_DWELL_MS','GEOFENCE_MAX_ACCURACY_M',
  'TELEMETRY_RETENTION_DAYS','LOGIN_FAILURES_PER_ACCOUNT','LOGIN_FAILURES_PER_ADDRESS','LOGIN_WINDOW_MINUTES',
  'ROUTE_BUILDER_PHOTON_ORIGIN','ROUTE_BUILDER_GEOCODER_ORIGIN','ROUTE_BUILDER_ROUTER_ORIGIN'];
const platformNames = ['DATABASE_DIRECT_URL','PLATFORM_MFA_KEY','PASSWORD_RECOVERY_KEY','ACCOUNT_MAIL_API_KEY','ACCOUNT_MAIL_FROM','ACCOUNT_MAIL_ORIGIN',
  'ANALYTICS_EXCLUDED_ACCOUNT_IDS','ANALYTICS_ACTIVITY_ENABLED','FOUNDER_REPORT_SCHEDULE_ENABLED','SEARCH_SYNC_ENABLED',
  'SEARCH_GOOGLE_SERVICE_ACCOUNT_EMAIL','SEARCH_GOOGLE_SERVICE_ACCOUNT_PRIVATE_KEY','SEARCH_GOOGLE_SERVICE_ACCOUNT_KEY_ID',
  'SEARCH_GOOGLE_CLIENT_ID','SEARCH_GOOGLE_CLIENT_SECRET','SEARCH_GOOGLE_REFRESH_TOKEN','RENDER'];
const select = (names: readonly string[]) => Object.fromEntries(names.flatMap(name => process.env[name] ? [[name,process.env[name]!]] : []));
type Reservation = { port:number; server:Server };
export async function reserveWorkerPort():Promise<Reservation> {
  // A port probe may arrive before handoff. A net.Server without a
  // connection listener leaves the socket open and close() waits forever.
  const server=createServer(socket=>socket.destroy());
  await new Promise<void>((resolve,reject)=>{server.once('error',reject);server.listen(0,'127.0.0.1',resolve);});
  const addr=server.address();
  if (!addr || typeof addr==='string') throw new Error('Private port allocation failed');
  return {server,port:addr.port};
}
const release = async (r:Reservation) => new Promise<void>((resolve,reject)=>r.server.close(err=>err?reject(err):resolve()));
// Parse the supervisor's own small control-plane contract without importing the
// app config/Zod/SQL graph. Each isolated worker independently validates the
// unchanged full production config before starting any listeners.
export function supervisorSettings(env:NodeJS.ProcessEnv) {
  if(env.MIGRATION_DATABASE_URL) throw new Error('Never supply migration credentials to the API');
  const integer=(name:string,fallback:number,min:number,max:number)=>{
    const value=Number(env[name]??fallback);
    if(!Number.isInteger(value)||value<min||value>max)throw new Error('Invalid isolated runtime setting');
    return value;
  };
  const positive=(name:string,fallback:number,min:number)=>{
    const value=Number(env[name]??fallback);
    if(!Number.isFinite(value)||value<min)throw new Error('Invalid isolated tracking threshold');
    return value;
  };
  if(env.NODE_ENV!=='production'||env.TENANT_DATABASE_URL||!env.DATABASE_URL||!env.API_PROXY_SECRET||
    env.API_PROXY_SECRET.length<32||env.DEMO_PASSWORD)throw new Error('Production isolation requires explicit tenant login bindings and proxy credentials');
  let tenantDatabaseUrls:Record<string,string>;
  try{
    const raw:unknown=JSON.parse(env.TENANT_DATABASE_URLS??'');
    if(!raw||typeof raw!=='object'||Array.isArray(raw))throw new Error();
    const entries=Object.entries(raw);
    if(!entries.length||entries.some(([id,url])=>!(/^[1-9]\d*$/.test(id))||!Number.isSafeInteger(Number(id))||
      typeof url!=='string'||!/^postgres(ql)?:\/\//.test(url)))throw new Error();
    tenantDatabaseUrls=Object.fromEntries(entries) as Record<string,string>;
  }catch{throw new Error('Invalid isolated tenant login map');}
  const appOrigins=(env.APP_ORIGINS??'http://localhost:5173,http://localhost:4000').split(',').map(s=>s.trim()).filter(Boolean);
  if(!appOrigins.length)throw new Error('Missing isolated runtime origins');
  const liveMaxAgeS=positive('TRACKING_LIVE_MAX_AGE_S',15,1),staleAfterS=positive('TRACKING_STALE_AFTER_S',60,2);
  if(staleAfterS<=liveMaxAgeS)throw new Error('Invalid isolated tracking thresholds');
  const config={databaseUrl:env.DATABASE_URL,databaseDirectUrl:env.DATABASE_DIRECT_URL||undefined,tenantDatabaseUrls,
    apiProxySecret:env.API_PROXY_SECRET,appOrigins,port:integer('PORT',4000,1,65535),
    databasePoolMax:integer('DATABASE_POOL_MAX',10,2,50),thresholds:{liveMaxAgeS,staleAfterS}};
  const reference=new URL(config.databaseUrl), roles=new Set<string>();
  for(const raw of [config.databaseUrl,...Object.values(config.tenantDatabaseUrls)]) {
    const url=new URL(raw); const role=decodeURIComponent(url.username);
    if(!['postgres:','postgresql:'].includes(url.protocol)||!role||roles.has(role)||
      url.hostname.replace(/-pooler(?=\.)/,'')!==reference.hostname.replace(/-pooler(?=\.)/,'')||
      (url.port||'5432')!==(reference.port||'5432')||url.pathname!==reference.pathname||
      ['user','host','port','database','options','service'].some(k=>url.searchParams.has(k))) throw new Error('Invalid isolated database endpoint or role');
    roles.add(role);
  }
  if(config.databaseDirectUrl) {
    const direct=new URL(config.databaseDirectUrl);
    if(!['postgres:','postgresql:'].includes(direct.protocol) ||
      decodeURIComponent(direct.username)!==decodeURIComponent(reference.username)||
      direct.hostname!==reference.hostname.replace(/-pooler(?=\.)/,'')||
      (direct.port||'5432')!==(reference.port||'5432')||direct.pathname!==reference.pathname||
      ['user','host','port','database','options','service'].some(k=>direct.searchParams.has(k))) {
      throw new Error('Direct listener must use the same restricted platform identity');
    }
  }
  if(Object.keys(config.tenantDatabaseUrls).length===0||config.databasePoolMax<2*(Object.keys(config.tenantDatabaseUrls).length+1)) throw new Error('Insufficient isolated runtime connection budget');
  return config;
}
/** Supervisor holds deployment credentials but never listens publicly, opens SQL or processes application requests. */
export async function startIsolatedRuntime():Promise<void> {
  const config=supervisorSettings(process.env);
  const file=new URL('./release-revision',import.meta.url);
  const revision=existsSync(file)?readFileSync(file,'utf8').trim():'';
  if(!/^[a-f0-9]{40}$/.test(revision)) throw new Error('The API build is missing a valid release revision.');
  const tenants=Object.entries(config.tenantDatabaseUrls).map(([id,url])=>({id:Number(id),url,proxy:key(),auth:key(),socket:key(),hub:key()}));
  const repositoryRoot=path.resolve(path.dirname(fileURLToPath(import.meta.url)),'../..');
  const children=new Set<ChildProcess>(),retiring=new Set<ChildProcess>();
  const reservations:Reservation[]=[];
  let stopping=false,gatewayReady=false;
  const stop=async(code:number)=>{
    if(stopping)return;stopping=true;
    for(const r of reservations) if(r.server.listening)r.server.close();
    for(const c of children)c.stdin?.end();
    const timer=setTimeout(()=>{process.exit(code);},5000);
    timer.unref();
    await Promise.all([...children].map(c=>c.exitCode!==null||c.signalCode!==null?Promise.resolve():new Promise<void>(resolve=>c.once('exit',()=>resolve()))));
    clearTimeout(timer);process.exit(code);
  };
  process.once('SIGTERM',()=>void stop(0));process.once('SIGINT',()=>void stop(0));
  const allocation=async()=>{const r=await reserveWorkerPort();reservations.push(r);return r;};
  const launch=async(plane:RuntimePlane,env:Record<string,string>,ports:Reservation[],expected:number,workerUid:number)=>{
    if(!gatewayReady)console.log(`CampusBus preparing ${plane} worker`);
    for(const r of ports)if(r.server.listening)await release(r);
    if(stopping)throw new Error('Runtime stopping');
    const result=await startIsolatedWorker({plane,repositoryRoot,env,workerUid}).catch(error=>{
      void stop(1);
      throw error;
    });
    children.add(result.child);
    result.child.once('exit',()=>{
      children.delete(result.child);
      if(!retiring.delete(result.child)&&!stopping)void stop(1);
    });
    if(stopping)result.child.stdin?.end();
    if(result.ready.port!==expected||result.child.exitCode!==null||result.child.signalCode!==null)throw new Error('Worker failed runtime readiness');
    return result.child;
  };
  try{
    const platformHttp=await allocation(),auth=await allocation(),platformSocket=await allocation(),hub=await allocation();
    const workers=await Promise.all(tenants.map(async t=>({...t,http:await allocation(),socketPort:await allocation()})));
    const privateKeys=(field:'auth'|'hub')=>JSON.stringify(Object.fromEntries(workers.map(t=>[t.id,t[field]])));
    const platformProxy=key(),gatewayAuth=key(),gatewaySocket=key(),platformHub=key();
    const base={...select(sharedNames),NODE_ENV:'production',SERVE_CLIENT:'false',CB_RUNTIME_REVISION:revision,CB_GATEWAY_HUB_PORT:String(hub.port)};
    const platformBudget=Math.max(2,Math.min(Math.floor(config.databasePoolMax/3),config.databasePoolMax-2));
    const tenantBudget=config.databasePoolMax-platformBudget;
    if(tenantBudget<2)throw new Error('Insufficient tenant pool capacity');
    await launch('platform',{...base,...select(platformNames),PORT:String(platformHttp.port),DATABASE_URL:config.databaseUrl,
      DATABASE_POOL_MAX:String(platformBudget),API_PROXY_SECRET:platformProxy,CB_AUTH_BROKER_PORT:String(auth.port),CB_AUTH_GATEWAY_KEY:gatewayAuth,
      CB_AUTH_TENANT_KEYS:privateKeys('auth'),CB_EXPECTED_COLLEGES:JSON.stringify(workers.map(t=>t.id)),
      CB_SOCKET_AUTHORITY_PORT:String(platformSocket.port),CB_SOCKET_GATEWAY_KEY:gatewaySocket,CB_GATEWAY_HUB_KEY:platformHub},
      [platformHttp,auth,platformSocket],platformHttp.port,20002);
    const slots=tenantSlots(async id=>{
      const i=workers.findIndex(t=>t.id===id);
      const t=workers[i];
      if(!t)throw new Error('Unknown college binding');
      const child=await launch('tenant',{...base,...select(['GEOAPIFY_API_KEY']),PORT:String(t.http.port),DATABASE_URL:t.url,
        DATABASE_POOL_MAX:String(tenantBudget),
        API_PROXY_SECRET:t.proxy,CB_COLLEGE_ID:String(t.id),CB_AUTH_BROKER_PORT:String(auth.port),CB_AUTH_BROKER_KEY:t.auth,
        CB_TENANT_SOCKET_PORT:String(t.socketPort.port),CB_TENANT_SOCKET_KEY:t.socket,CB_GATEWAY_HUB_KEY:t.hub},[t.http,t.socketPort],t.http.port,20003+i);
      return async()=>{
        retiring.add(child);
        await new Promise<void>(resolve=>{
          const timer=setTimeout(()=>void stop(1),5000);
          child.once('exit',()=>{clearTimeout(timer);resolve();});
          child.stdin?.end();
        });
      };
    });
    // Authenticate every binding before exposing the gateway. Never leave
    // more processes resident than the same bound used during traffic.
    for(const {id} of workers)(await slots.lease(id))!();
    const gateway=await launch('gateway',{NODE_ENV:'production',PORT:String(config.port),APP_ORIGINS:config.appOrigins.join(','),API_PROXY_SECRET:config.apiProxySecret,
      CB_RUNTIME_REVISION:revision,CB_AUTH_BROKER_PORT:String(auth.port),CB_AUTH_BROKER_KEY:gatewayAuth,
      CB_PLATFORM_WORKER:JSON.stringify({port:platformHttp.port,proxySecret:platformProxy}),
      CB_TENANT_WORKERS:JSON.stringify(Object.fromEntries(workers.map(t=>[t.id,{port:t.http.port,proxySecret:t.proxy}]))),
      CB_PLATFORM_SOCKET_PORT:String(platformSocket.port),CB_PLATFORM_SOCKET_KEY:gatewaySocket,
      CB_TENANT_SOCKET_WORKERS:JSON.stringify(Object.fromEntries(workers.map(t=>[t.id,{port:t.socketPort.port,secret:t.socket}]))),
      CB_GATEWAY_HUB_PORT:String(hub.port),CB_GATEWAY_HUB_PLATFORM_KEY:platformHub,CB_GATEWAY_HUB_TENANT_KEYS:privateKeys('hub'),
      TRACKING_LIVE_MAX_AGE_S:String(config.thresholds.liveMaxAgeS),TRACKING_STALE_AFTER_S:String(config.thresholds.staleAfterS)},[hub],config.port,20001);
    gatewayReady=true;
    serveTenantLeases(gateway,slots.lease,new Set(workers.map(t=>t.id)));
    setInterval(()=>void slots.sweep().catch(()=>stop(1)),15000).unref();
    console.log('CampusBus isolated production runtime ready');
  }catch{
    console.error('CampusBus isolated production runtime refused startup');
    await stop(1);
  }
}
