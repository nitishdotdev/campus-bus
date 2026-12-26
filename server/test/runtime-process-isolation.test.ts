import { describe, expect, it, vi } from 'vitest';
import { isolatedWorkerEnv, type RuntimePlane } from '../src/runtimeProcessIsolation.js';
import { once } from 'node:events';
import { connect } from 'node:net';
import { reserveWorkerPort, supervisorSettings } from '../src/runtimeSupervisor.js';

const platform='postgres://platform:fixture@127.0.0.1:1/none';
const tenantA='postgres://tenant_a:fixture@127.0.0.1:1/none';
const tenantB='postgres://tenant_b:fixture@127.0.0.1:1/none';
const proxy='p'.repeat(64);
const env:NodeJS.ProcessEnv={NODE_ENV:'production',DATABASE_URL:platform,API_PROXY_SECRET:proxy,
  TENANT_DATABASE_URLS:JSON.stringify({1:tenantA,2:tenantB}),DATABASE_POOL_MAX:'10'};

describe('isolated production process credential contract',()=>{
  it('constructs a minimal environment and does not inherit provider secrets',()=>{
    vi.stubEnv('RENDER_API_KEY','synthetic-provider-canary');
    try{
      const worker=isolatedWorkerEnv('tenant',{DATABASE_URL:tenantA,CB_COLLEGE_ID:'1',API_PROXY_SECRET:proxy});
      expect(worker).toEqual({PATH:'/usr/bin:/bin',LANG:'C.UTF-8',MALLOC_ARENA_MAX:'2',
        DATABASE_URL:tenantA,CB_COLLEGE_ID:'1',API_PROXY_SECRET:proxy});
      expect(worker.RENDER_API_KEY).toBeUndefined();
    }finally{vi.unstubAllEnvs();}
  });
  it.each<RuntimePlane>(['tenant','platform','gateway'])('rejects ambient provider or executable override in %s',plane=>{
    for(const name of ['RENDER_API_KEY','OPENAI_API_KEY','AWS_SECRET_ACCESS_KEY','MIGRATION_DATABASE_URL','NODE_OPTIONS','LD_PRELOAD','PATH','TENANT_DATABASE_URLS','TENANT_DATABASE_URL']){
      expect(()=>isolatedWorkerEnv(plane,{[name]:'synthetic-provider-canary'})).toThrow('Unexpected credential/config');
    }
  });
  it('passes the explicit map credential only to the tenant API', () => {
    const map = { GEOAPIFY_API_KEY: 'fixture' };
    expect(isolatedWorkerEnv('tenant', map)).toMatchObject(map);
    expect(() => isolatedWorkerEnv('gateway', map)).toThrow('Unexpected credential/config');
    expect(() => isolatedWorkerEnv('platform', map)).toThrow('Unexpected credential/config');
  });
  it('keeps all platform and gateway master credentials out of tenant workers',()=>{
    for(const name of ['PLATFORM_MFA_KEY','PASSWORD_RECOVERY_KEY','ACCOUNT_MAIL_API_KEY','ACCOUNT_MAIL_FROM','ACCOUNT_MAIL_ORIGIN',
      'DATABASE_DIRECT_URL','CB_AUTH_GATEWAY_KEY','CB_AUTH_TENANT_KEYS','CB_PLATFORM_WORKER','CB_TENANT_WORKERS','CB_GATEWAY_HUB_TENANT_KEYS','CB_SOCKET_GATEWAY_KEY','CB_PLATFORM_SOCKET_KEY']){
      expect(()=>isolatedWorkerEnv('tenant',{[name]:'synthetic-platform-canary'})).toThrow('Unexpected credential/config');
    }
    expect(isolatedWorkerEnv('tenant',{DATABASE_URL:tenantA,CB_AUTH_BROKER_KEY:proxy,CB_TENANT_SOCKET_KEY:proxy,CB_GATEWAY_HUB_KEY:proxy})).toMatchObject({DATABASE_URL:tenantA});
  });
  it('keeps all SQL credentials and platform account keys out of public gateway',()=>{
    for(const name of ['DATABASE_URL','DATABASE_DIRECT_URL','PLATFORM_MFA_KEY','PASSWORD_RECOVERY_KEY','ACCOUNT_MAIL_API_KEY','CB_COLLEGE_ID','CB_TENANT_SOCKET_KEY']){
      expect(()=>isolatedWorkerEnv('gateway',{[name]:'synthetic-credential-canary'})).toThrow('Unexpected credential/config');
    }
    expect(isolatedWorkerEnv('gateway',{CB_PLATFORM_WORKER:'{}',CB_TENANT_WORKERS:'{}',CB_AUTH_BROKER_KEY:proxy})).not.toHaveProperty('DATABASE_URL');
  });
  it('keeps tenant-specific raw credentials and capability out of platform runtime',()=>{
    for(const name of ['CB_COLLEGE_ID','CB_TENANT_SOCKET_KEY','CB_TENANT_SOCKET_PORT','CB_AUTH_BROKER_KEY']){
      expect(()=>isolatedWorkerEnv('platform',{[name]:'synthetic-tenant-canary'})).toThrow('Unexpected credential/config');
    }
    expect(isolatedWorkerEnv('platform',{DATABASE_URL:platform,PLATFORM_MFA_KEY:proxy,CB_AUTH_TENANT_KEYS:'{}'})).toMatchObject({DATABASE_URL:platform});
  });
});
describe('production supervisor rejects unsafe configuration before opening any workers',()=>{
  it('accepts a distinct same-database binding and retains fractional thresholds',()=>{
    expect(supervisorSettings({...env,TRACKING_LIVE_MAX_AGE_S:'15.5'})).toMatchObject({databaseUrl:platform,
      tenantDatabaseUrls:{1:tenantA,2:tenantB},thresholds:{liveMaxAgeS:15.5,staleAfterS:60}});
  });
  it.each([
    ['MIGRATION_DATABASE_URL',platform],['TENANT_DATABASE_URL',tenantA],['DEMO_PASSWORD','synthetic-canary'],
    ['API_PROXY_SECRET','short'],['NODE_ENV','development'],['DATABASE_POOL_MAX','5'],
    ['TENANT_DATABASE_URLS',JSON.stringify({1:tenantA,2:tenantA})],
    ['TENANT_DATABASE_URLS',JSON.stringify({1:platform})],
    ['TENANT_DATABASE_URLS',JSON.stringify({1:tenantA+'?host=external.invalid'})],
    ['TENANT_DATABASE_URLS',JSON.stringify({1:tenantA.replace('127.0.0.1','example.invalid')})],
    ['TENANT_DATABASE_URLS','{"01":"synthetic-credential-canary"}'],['TENANT_DATABASE_URLS','{"9007199254740992":"synthetic-canary"}'],
    ['DATABASE_DIRECT_URL',tenantA],['DATABASE_DIRECT_URL',platform+'?options=synthetic-canary']
  ])('fails closed for %s unsafe value', (name,value)=>{
    expect(()=>supervisorSettings({...env,[name!]:value})).toThrow();
  });
});

it('hands off a reserved port even when a scanner leaves its socket open',async()=>{
  const {server,port}=await reserveWorkerPort();
  const probe=connect(port,'127.0.0.1');
  try {
    await once(probe,'connect');
    const closed=once(server,'close');
    server.close();
    await closed;
    expect(server.listening).toBe(false);
  } finally {
    probe.destroy();
    if(server.listening)server.close();
  }
},3000);
