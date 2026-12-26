import { spawn, type ChildProcess } from 'node:child_process';
import { openSync, closeSync, realpathSync } from 'node:fs';
import { createInterface } from 'node:readline';

export type RuntimePlane = 'gateway' | 'platform' | 'tenant';
type Ready = Readonly<{ port: number; uid: number }>;
const harmlessConfig = new Set(['NODE_ENV','PORT','DATABASE_SSL','APP_ORIGINS','PUBLIC_SITE_ORIGIN','COOKIE_SECURE','SERVE_CLIENT','TRUST_PROXY',
  'API_PROXY_SECRET','ALLOW_SIMULATED_GPS','SESSION_TTL_HOURS','TRACKING_LIVE_MAX_AGE_S','TRACKING_STALE_AFTER_S',
  'GEOFENCE_RADIUS_M','GEOFENCE_DWELL_MS','GEOFENCE_MAX_ACCURACY_M','DATABASE_POOL_MAX','TELEMETRY_RETENTION_DAYS',
  'LOGIN_FAILURES_PER_ACCOUNT','LOGIN_FAILURES_PER_ADDRESS','LOGIN_WINDOW_MINUTES','ROUTE_BUILDER_PHOTON_ORIGIN',
  'ROUTE_BUILDER_GEOCODER_ORIGIN','ROUTE_BUILDER_ROUTER_ORIGIN','CB_RUNTIME_REVISION','CB_GATEWAY_HUB_PORT','CB_GATEWAY_HUB_KEY']);
const allowed: Record<RuntimePlane, ReadonlySet<string>> = {
  tenant: new Set([...harmlessConfig,'GEOAPIFY_API_KEY','DATABASE_URL','CB_COLLEGE_ID','CB_AUTH_BROKER_PORT','CB_AUTH_BROKER_KEY','CB_TENANT_SOCKET_PORT','CB_TENANT_SOCKET_KEY']),
  platform: new Set([...harmlessConfig,'DATABASE_URL','DATABASE_DIRECT_URL','PLATFORM_MFA_KEY','PASSWORD_RECOVERY_KEY',
    'ACCOUNT_MAIL_API_KEY','ACCOUNT_MAIL_FROM','ACCOUNT_MAIL_ORIGIN','CB_AUTH_BROKER_PORT','CB_AUTH_GATEWAY_KEY','CB_AUTH_TENANT_KEYS','CB_EXPECTED_COLLEGES','CB_SOCKET_AUTHORITY_PORT','CB_SOCKET_GATEWAY_KEY',
    'ANALYTICS_EXCLUDED_ACCOUNT_IDS','ANALYTICS_ACTIVITY_ENABLED','FOUNDER_REPORT_SCHEDULE_ENABLED','SEARCH_SYNC_ENABLED',
    'SEARCH_GOOGLE_SERVICE_ACCOUNT_EMAIL','SEARCH_GOOGLE_SERVICE_ACCOUNT_PRIVATE_KEY','SEARCH_GOOGLE_SERVICE_ACCOUNT_KEY_ID',
    'SEARCH_GOOGLE_CLIENT_ID','SEARCH_GOOGLE_CLIENT_SECRET','SEARCH_GOOGLE_REFRESH_TOKEN','RENDER']),
  gateway: new Set(['NODE_ENV','PORT','APP_ORIGINS','API_PROXY_SECRET','CB_RUNTIME_REVISION','CB_AUTH_BROKER_PORT','CB_AUTH_BROKER_KEY',
    'CB_PLATFORM_WORKER','CB_TENANT_WORKERS','CB_GATEWAY_HUB_PORT','CB_GATEWAY_HUB_PLATFORM_KEY','CB_GATEWAY_HUB_TENANT_KEYS',
    'CB_PLATFORM_SOCKET_PORT','CB_PLATFORM_SOCKET_KEY','CB_TENANT_SOCKET_WORKERS','TRACKING_LIVE_MAX_AGE_S','TRACKING_STALE_AFTER_S'])
};

/** Build explicit role-specific environments; never inherit ambient provider secrets or migration credentials. */
export function isolatedWorkerEnv(plane: RuntimePlane, requested: Record<string, string>): Record<string,string> {
  for (const key of Object.keys(requested)) if (!allowed[plane].has(key)) throw new Error('Unexpected credential/config for isolated runtime plane');
  return { PATH:'/usr/bin:/bin', LANG:'C.UTF-8', MALLOC_ARENA_MAX:'2', ...requested };
}

/** The image contains only root-owned application files and no deployment
 * secrets. Drop all groups and capabilities before executing any worker code. */
export function isolatedRuntimeInvocation(repositoryRoot:string, plane:RuntimePlane, uid:number) {
  if (process.getuid?.() !== 0 || !Number.isSafeInteger(uid) || uid>60000 ||
      (plane==='gateway' ? uid!==20001 : plane==='platform' ? uid!==20002 : uid<20003)) {
    throw new Error('Invalid isolated runtime identity');
  }
  const args = [`--reuid=${uid}`,`--regid=${uid}`,'--clear-groups','--no-new-privs',
    '--bounding-set=-all','--',realpathSync(process.execPath),
    plane==='gateway'?'--max-old-space-size=64':'--max-old-space-size=96',
    '--no-opt','--no-sparkplug','--no-maglev','--max-semi-space-size=1','--optimize-for-size'];
  return {root:realpathSync(repositoryRoot), executable:'/usr/bin/setpriv', args};
}

// setpriv exits before exec if clearing groups, dropping the bounding set
// or setting no-new-privileges fails. Verify the resulting IDs by syscall.
// Some providers deliberately hide other processes' /proc status fields.
export function verifyWorkerIdentity(uid:number) {
  if (!Number.isSafeInteger(uid) || uid<20001 || uid>60000 ||
      process.getuid?.()!==uid || process.geteuid?.()!==uid ||
      process.getgid?.()!==uid || process.getegid?.()!==uid ||
      !process.getgroups?.().every(group=>group===uid)) {
    throw new Error('Unexpected worker identity');
  }
  // Probe permission only. Never read the supervisor's environment.
  try {
    closeSync(openSync(`/proc/${process.ppid}/environ`,'r'));
  } catch(error) {
    if (['EACCES','EPERM','ENOENT'].includes((error as NodeJS.ErrnoException).code??'')) return;
    throw error;
  }
  throw new Error('Supervisor credentials accessible to worker');
}

export function startIsolatedWorker(opts: {
  plane: RuntimePlane; repositoryRoot: string; env: Record<string,string>;
  workerUid: number;
}): Promise<{child:ChildProcess;ready:Ready}> {
  const {root,executable,args:prefix}=isolatedRuntimeInvocation(opts.repositoryRoot,opts.plane,opts.workerUid);
  const args=[...prefix,'/app/server/dist/isolatedRuntimeWorker.js',opts.plane,String(opts.workerUid)];
  const child = spawn(executable,args,{cwd:root,env:isolatedWorkerEnv(opts.plane,opts.env),stdio:opts.plane==='gateway'?['pipe','pipe','pipe','ipc']:['pipe','pipe','pipe']});
  child.stderr?.resume(); // No child error or connection string is emitted to provider logs.
  return new Promise((resolve,reject) => {
    const done = (error: Error) => { clearTimeout(timer); child.stdin?.end(); reject(error); };
    const timer = setTimeout(()=>done(new Error('Isolated worker did not become ready')),20_000);
    child.on('error',()=>done(new Error('Could not launch isolated runtime worker')));
    child.once('exit',()=>done(new Error('Isolated runtime worker exited')));
    createInterface({input:child.stdout!}).on('line',line=>{
      const match=/^CB_RUNTIME_READY (\d+) (\d+)$/.exec(line);
      if(!match)return;
      const port=Number(match[1]);
      try {
        if (!child.pid || !Number.isInteger(port)||port<1||port>65535) throw new Error();
        if(Number(match[2])!==opts.workerUid)throw new Error();
      } catch {
        done(new Error('Worker failed identity verification'));
        return;
      }
      clearTimeout(timer);
      resolve({child,ready:{port,uid:opts.workerUid}});
    });
  });
}

export function announceRuntimeReady(port:number) {
  if (!Number.isInteger(port)||port<1||port>65535) throw new Error('Invalid runtime worker port');
  console.log(`CB_RUNTIME_READY ${port} ${process.getuid!()}`);
}
