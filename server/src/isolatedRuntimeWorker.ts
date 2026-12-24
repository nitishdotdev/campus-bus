import { createServer, type Server } from 'node:http';
import { parseCookie } from 'cookie';
import { announceRuntimeReady, verifyWorkerIdentity } from './runtimeProcessIsolation.js';
import { createRuntimeAuthBroker, runtimeAuthBrokerClient } from './runtimeAuthBroker.js';
import type { PrivateEndpoint } from './realtime/runtimeSocket.js';

const env=process.env;
const required=(name:string)=>{const value=env[name];if(!value)throw new Error('Missing isolated runtime setting');return value;};
const number=(name:string)=>{const v=Number(required(name));if(!Number.isSafeInteger(v)||v<1)throw new Error('Invalid isolated runtime setting');return v;};
const threshold=(name:string)=>{const v=Number(required(name));if(!Number.isFinite(v)||v<1)throw new Error('Invalid isolated tracking threshold');return v;};
const port=(name:string)=>{const v=number(name);if(v>65535)throw new Error('Invalid private port');return v;};
const map=<T>(name:string)=>new Map<number,T>(Object.entries(JSON.parse(required(name)) as Record<string,T>).map(([id,value])=>[Number(id),value]));
type Target={port:number;proxySecret:string};
const servers:Server[]=[];
const cleanups:(()=>void|Promise<void>)[]=[];
let stopping=false;
async function shutdown(code:number) {
  if(stopping)return;stopping=true;
  const timer=setTimeout(()=>process.exit(code||1),4000);timer.unref();
  for(const server of servers)server.close();
  await Promise.allSettled(cleanups.map(fn=>Promise.resolve().then(fn)));
  clearTimeout(timer);process.exit(code);
}
const listen=async(server:Server,p:number,host='127.0.0.1')=>{
  servers.push(server);
  await new Promise<void>((resolve,reject)=>{server.once('error',reject);server.listen(p,host,resolve);});
};
async function main() {
  verifyWorkerIdentity(Number(process.argv[3]));
  // EOF also arrives when the supervisor exits unexpectedly.
  process.stdin.once('end',()=>void shutdown(0));
  process.stdin.once('error',()=>void shutdown(1));
  process.stdin.resume();
  const releaseRevision=required('CB_RUNTIME_REVISION');
  if(!/^[a-f0-9]{40}$/.test(releaseRevision))throw new Error('Invalid release revision');
  const plane=process.argv[2];
  if(plane==='gateway'){
    const { gatewayTenantLeases }=await import('./runtimeTenantSlots.js');
    const { createRuntimeGatewayWithRealtime }=await import('./runtimeGateway.js');
    const auth=runtimeAuthBrokerClient(port('CB_AUTH_BROKER_PORT'),required('CB_AUTH_BROKER_KEY'));
    const {server,hub,ingress}=createRuntimeGatewayWithRealtime({
      leaseTenant:gatewayTenantLeases(),publicProxySecret:required('API_PROXY_SECRET'),platform:JSON.parse(required('CB_PLATFORM_WORKER')) as Target,
      tenants:map<Target>('CB_TENANT_WORKERS'),releaseRevision,routeSession:auth.route,
      allowedOrigins:required('APP_ORIGINS').split(','),
      thresholds:{liveMaxAgeS:threshold('TRACKING_LIVE_MAX_AGE_S'),staleAfterS:threshold('TRACKING_STALE_AFTER_S'),poorAccuracyM:50},
      platformSocket:{port:port('CB_PLATFORM_SOCKET_PORT'),secret:required('CB_PLATFORM_SOCKET_KEY')},
      tenantSockets:map<PrivateEndpoint>('CB_TENANT_SOCKET_WORKERS'),hubPlatformSecret:required('CB_GATEWAY_HUB_PLATFORM_KEY'),
      hubTenantSecrets:map<string>('CB_GATEWAY_HUB_TENANT_KEYS')
    });
    cleanups.push(()=>hub.close());
    await listen(ingress,port('CB_GATEWAY_HUB_PORT'));
    await listen(server,port('PORT'),'0.0.0.0');
  }else if(plane==='platform'){
    const { loadConfig }=await import('./config.js');
    const { createRuntimeSocketAuthorityBroker }=await import('./realtime/runtimeSocketBroker.js');
    const { createRuntimeHubClient,startRuntimeRevocationRelay }=await import('./realtime/runtimeSocket.js');
    const { openPlatformRuntime,openListenerClient }=await import('./db.js');
    const { createIsolatedPlatformApp }=await import('./appPlatform.js');
    const { findSession }=await import('./lib/sessions.js');
    const { observeMeaningfulActivity }=await import('./services/meaningfulActivity.js');
    const { createSearchIntelligence }=await import('./services/searchIntelligence.js');
    const { advanceFounderReportSchedule }=await import('./services/founderReportSchedule.js');
    const { purgeExpired }=await import('./services/retention.js');
    const config=loadConfig();
    const {db,close}=await openPlatformRuntime(config);cleanups.push(close);
    const expected=new Set<number>(JSON.parse(required('CB_EXPECTED_COLLEGES')) as number[]);
    const { assertCollegeRuntimeBindings }=await import('./runtimeCollegeBindings.js');
    const colleges=await db.query<{id:number;status:string}>('SELECT id,status FROM public.colleges');
    assertCollegeRuntimeBindings(colleges.rows,expected);
    const hub=createRuntimeHubClient({port:port('CB_GATEWAY_HUB_PORT'),secret:required('CB_GATEWAY_HUB_KEY')});cleanups.push(()=>hub.close());
    await listen(createRuntimeAuthBroker({gatewaySecret:required('CB_AUTH_GATEWAY_KEY'),tenantSecrets:map<string>('CB_AUTH_TENANT_KEYS'),
      findSession:token=>findSession(db,token),observeActivity:(actor,feature)=>observeMeaningfulActivity(db,config,actor,feature)}),port('CB_AUTH_BROKER_PORT'));
    await listen(createRuntimeSocketAuthorityBroker(required('CB_SOCKET_GATEWAY_KEY'),db,config.appOrigins,config.thresholds),port('CB_SOCKET_AUTHORITY_PORT'));
    const searchEnabled=env.RENDER==='true'&&env.SEARCH_SYNC_ENABLED==='true';
    const readSearch=createSearchIntelligence({env:searchEnabled?env:{}});
    const app=createIsolatedPlatformApp({config,db,hub,releaseRevision,readSearch,runtimeCollegeBindings:expected,
      limits:{windowMs:config.loginWindowMs,loginFailuresPerAccount:config.loginFailuresPerAccount,loginPerIp:config.loginFailuresPerAddress}});
    await listen(createServer(app),config.port);
    cleanups.push(startRuntimeRevocationRelay(()=>openListenerClient(config),hub));
    const periodic=(run:()=>Promise<unknown>)=>{
      let pending=false;const tick=()=>{if(pending)return;pending=true;void run().catch(()=>undefined).finally(()=>{pending=false;});};
      const timer=setInterval(tick,3600000);timer.unref();cleanups.push(()=>clearInterval(timer));tick();
    };
    periodic(()=>purgeExpired(db,config.telemetryRetentionDays));
    if(searchEnabled)periodic(()=>readSearch({}));
    if(config.founderReportScheduleEnabled&&config.analyticsExcludedAccountIds?.length)periodic(()=>advanceFounderReportSchedule(db));
  }else if(plane==='tenant'){
    const { loadTenantConfig }=await import('./config.js');
    const { createRuntimeTenantSocketBroker }=await import('./realtime/runtimeSocketBroker.js');
    const { createRuntimeHubClient }=await import('./realtime/runtimeSocket.js');
    const { openBoundTenantRuntime }=await import('./db.js');
    const { createIsolatedTenantApp }=await import('./appTenant.js');
    const { SESSION_COOKIE }=await import('./lib/sessions.js');
    const { fail }=await import('./lib/http.js');
    const config=loadTenantConfig(env),collegeId=number('CB_COLLEGE_ID');
    const {db,close}=await openBoundTenantRuntime(config,collegeId);cleanups.push(close);
    const auth=runtimeAuthBrokerClient(port('CB_AUTH_BROKER_PORT'),required('CB_AUTH_BROKER_KEY'));
    const hub=createRuntimeHubClient({port:port('CB_GATEWAY_HUB_PORT'),secret:required('CB_GATEWAY_HUB_KEY')});cleanups.push(()=>hub.close());
    await listen(createRuntimeTenantSocketBroker(required('CB_TENANT_SOCKET_KEY'),db,collegeId,config.thresholds),port('CB_TENANT_SOCKET_PORT'));
    const app=createIsolatedTenantApp({config,db,hub,releaseRevision,tenant:{collegeId,resolveSession:auth.session,
      readiness:async()=>{await db.query('SELECT 1');},
      observeActivity:(req,feature)=>{const token=parseCookie(req.headers.cookie??'')[SESSION_COOKIE];return token?auth.observeActivity(token,feature).catch(()=>undefined):undefined;},
      // Gateway routes all account capabilities directly to the private platform worker.
      broker:(_req,_res,next)=>next(fail(404,'NOT_FOUND','Not found.'))
    }});
    await listen(createServer(app),config.port);
  }else throw new Error('Invalid isolated runtime plane');
  announceRuntimeReady(port('PORT'));
}
process.once('SIGTERM',()=>void shutdown(0));process.once('SIGINT',()=>void shutdown(0));
main().catch(()=>{console.error('Isolated worker refused startup');void shutdown(1);});
