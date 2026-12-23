import { spawn, type ChildProcess } from 'node:child_process';
import { readlinkSync, realpathSync, existsSync } from 'node:fs';
import { createInterface } from 'node:readline';
import path from 'node:path';

export type RuntimePlane = 'gateway' | 'platform' | 'tenant';
type Ready = Readonly<{ port: number; pidNamespace: string; mountNamespace: string }>;
const harmlessConfig = new Set(['NODE_ENV','PORT','DATABASE_SSL','APP_ORIGINS','PUBLIC_SITE_ORIGIN','COOKIE_SECURE','SERVE_CLIENT','TRUST_PROXY',
  'API_PROXY_SECRET','ALLOW_SIMULATED_GPS','SESSION_TTL_HOURS','TRACKING_LIVE_MAX_AGE_S','TRACKING_STALE_AFTER_S',
  'GEOFENCE_RADIUS_M','GEOFENCE_DWELL_MS','GEOFENCE_MAX_ACCURACY_M','DATABASE_POOL_MAX','TELEMETRY_RETENTION_DAYS',
  'LOGIN_FAILURES_PER_ACCOUNT','LOGIN_FAILURES_PER_ADDRESS','LOGIN_WINDOW_MINUTES','ROUTE_BUILDER_PHOTON_ORIGIN',
  'ROUTE_BUILDER_GEOCODER_ORIGIN','ROUTE_BUILDER_ROUTER_ORIGIN','CB_RUNTIME_REVISION','CB_GATEWAY_HUB_PORT','CB_GATEWAY_HUB_KEY']);
const allowed: Record<RuntimePlane, ReadonlySet<string>> = {
  tenant: new Set([...harmlessConfig,'DATABASE_URL','CB_COLLEGE_ID','CB_AUTH_BROKER_PORT','CB_AUTH_BROKER_KEY','CB_TENANT_SOCKET_PORT','CB_TENANT_SOCKET_KEY']),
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

/** Exact fixed sandbox launch prefix; the independent synthetic canary reuses
 * these same mounts and namespace flags without ever receiving real credentials. */
export function isolatedRuntimeInvocation(repositoryRoot:string, plane:RuntimePlane) {
  const root = realpathSync(repositoryRoot);
  const node = realpathSync(process.execPath);
  const bwrap='/usr/bin/bwrap';
  if (!existsSync(bwrap)) throw new Error('Host does not provide the required process isolation runtime');
  const sources = ['server/dist','server/migrations','server/package.json','shared/dist','shared/package.json','node_modules'];
  const mounts: string[] = [];
  for (const source of sources) {
    const absolute = realpathSync(path.join(root,source));
    mounts.push('--ro-bind',absolute,`/app/${source}`);
  }
  const systemMounts = ['/usr','/lib','/lib64','/etc/ld.so.cache','/etc/ssl/certs','/etc/resolv.conf','/etc/hosts','/etc/nsswitch.conf'];
  for (const source of systemMounts) if (existsSync(source)) mounts.push('--ro-bind',source,source);
  const args = ['--die-with-parent','--unshare-user','--unshare-pid','--unshare-ipc','--unshare-uts','--disable-userns','--new-session','--cap-drop','ALL',
    '--proc','/proc','--dev','/dev','--tmpfs','/tmp','--dir','/app','--dir','/app/server','--dir','/app/shared','--dir','/runtime',
    ...mounts,'--ro-bind',node,'/runtime/node','--chdir','/app','--','/runtime/node',plane==='gateway'?'--max-old-space-size=64':'--max-old-space-size=96','--max-semi-space-size=2','--optimize-for-size'];
  return {root,bwrap,args};
}

/** Launch only compiled CampusBus runtime code in an empty-root private PID/user/mount/IPC namespace.
 * The namespace keeps same-UID platform/gateway environments and inherited host file descriptors out of tenant workers.
 * This is deliberately fail-closed; there is no unsandboxed child fallback when a host disallows user namespaces. */
export function startIsolatedWorker(opts: {
  plane: RuntimePlane; repositoryRoot: string; env: Record<string,string>;
  seenPidNamespaces: Set<string>; seenMountNamespaces: Set<string>;
}): Promise<{child:ChildProcess;ready:Ready}> {
  const {root,bwrap,args:prefix}=isolatedRuntimeInvocation(opts.repositoryRoot,opts.plane);
  const args=[...prefix,'/app/server/dist/isolatedRuntimeWorker.js',opts.plane];
  const child = spawn(bwrap,args,{cwd:root,env:isolatedWorkerEnv(opts.plane,opts.env),stdio:['ignore','pipe','pipe']});
  child.stderr?.resume(); // No child error or connection string is emitted to provider logs.
  return new Promise((resolve,reject) => {
    const done = (error: Error) => { clearTimeout(timer); child.kill('SIGTERM'); reject(error); };
    const timer = setTimeout(()=>done(new Error('Isolated worker did not become ready')),20_000);
    child.once('error',()=>done(new Error('Could not launch isolated runtime worker')));
    child.once('exit',()=>done(new Error('Isolated runtime worker exited')));
    createInterface({input:child.stdout!}).on('line',line=>{
      const match=/^CB_RUNTIME_READY (\d+) (pid:\[\d+\]) (mnt:\[\d+\])$/.exec(line);
      if(!match)return;
      const port=Number(match[1]), pidNamespace=match[2]!,mountNamespace=match[3]!;
      const hostPid=readlinkSync('/proc/self/ns/pid'), hostMount=readlinkSync('/proc/self/ns/mnt');
      if (!Number.isInteger(port)||port<1||port>65535||pidNamespace===hostPid||mountNamespace===hostMount||
          opts.seenPidNamespaces.has(pidNamespace)||opts.seenMountNamespaces.has(mountNamespace)) {
        done(new Error('Worker failed independent PID/mount namespace attestation'));return;
      }
      opts.seenPidNamespaces.add(pidNamespace); opts.seenMountNamespaces.add(mountNamespace);
      clearTimeout(timer); resolve({child,ready:{port,pidNamespace,mountNamespace}});
    });
  });
}

/** Only report a port and namespace identity, never credentials. */
export function announceRuntimeReady(port:number) {
  if (!Number.isInteger(port)||port<1||port>65535) throw new Error('Invalid runtime worker port');
  console.log(`CB_RUNTIME_READY ${port} ${readlinkSync('/proc/self/ns/pid')} ${readlinkSync('/proc/self/ns/mnt')}`);
}
