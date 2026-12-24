import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createServer, type Server } from 'node:http';
import { randomBytes } from 'node:crypto';
import type { AddressInfo } from 'node:net';
import { createRuntimeGateway } from '../src/runtimeGateway.js';

const key = () => randomBytes(32).toString('hex');
const revision = randomBytes(20).toString('hex');
const publicKey = key(), platformKey = key(), aKey = key(), bKey = key();
const tokenA=key(), tokenB=key(), tokenP=key();
const workers: Server[] = [];
let base='';
let activeRoutes=0, peakRoutes=0, routeCalls=0;
async function serve(server: Server) {
  workers.push(server);
  await new Promise<void>(resolve=>server.listen(0,'127.0.0.1',resolve));
  return (server.address() as AddressInfo).port;
}
async function worker(id:string,secret:string){
  const port = await serve(createServer((req,res)=>{
    if(req.url==='/api/ready'){res.writeHead(200,{'x-campusbus-revision':revision}).end();return;}
    if(req.headers['x-campusbus-proxy-key']!==secret){res.writeHead(403).end();return;}
    res.writeHead(200,{'content-type':'application/json'}).end(JSON.stringify({id,path:req.url}));
  }));
  return {port,proxySecret:secret};
}
beforeAll(async()=>{
  const [platform,a,b] = await Promise.all([worker('platform',platformKey),worker('A',aKey),worker('B',bKey)]);
  const server=createRuntimeGateway({publicProxySecret:publicKey,platform,tenants:new Map([[1,a],[2,b]]),releaseRevision:revision,
    routeSession:async token=>{
      routeCalls++;activeRoutes++;peakRoutes=Math.max(peakRoutes,activeRoutes);
      try { await new Promise(resolve=>setTimeout(resolve,5));
        return token===tokenA?{scope:'college',collegeId:1}:token===tokenB?{scope:'college',collegeId:2}:token===tokenP?{scope:'platform',collegeId:1}:null;
      } finally { activeRoutes--; }
    }});
  base=`http://127.0.0.1:${await serve(server)}`;
});
afterAll(async()=>{await Promise.all(workers.map(server=>new Promise<void>(resolve=>server.close(()=>resolve()))));});
const hit=(path:string,token?:string,method='GET',proxy=publicKey)=>fetch(base+path,{method,headers:{'x-campusbus-proxy-key':proxy,...(token?{cookie:`cb_session=${token}`}:{})}});
describe('credential-free fixed HTTP runtime gateway',()=>{
  it('verifies all private readiness revisions and refuses direct API use',async()=>{
    const ready=await hit('/api/ready');expect(ready.status).toBe(200);expect(ready.headers.get('x-campusbus-revision')).toBe(revision);
    expect((await hit('/api/config',undefined,'GET','invalid')).status).toBe(503);
  });
  it('returns JSON 404 for unknown API roots without consulting the auth broker',async()=>{
    const before=routeCalls;
    for(const token of [undefined,tokenA]){
      const response=await hit('/api/unknown-resource',token);
      expect(response.status).toBe(404);
      expect(await response.json()).toMatchObject({error:{code:'NOT_FOUND'}});
    }
    expect(routeCalls).toBe(before);
  });
  it('routes tenant data solely by broker-derived identity, not requested college',async()=>{
    expect(await (await hit('/api/routes?collegeId=2',tokenA)).json()).toEqual({id:'A',path:'/api/routes?collegeId=2'});
    expect(await (await hit('/api/routes',tokenB)).json()).toEqual({id:'B',path:'/api/routes'});
    expect((await hit('/api/routes')).status).toBe(401);
    expect((await hit('/api/routes',tokenP)).status).toBe(403);
  });
  it('admits 300 concurrent authenticated reads without reusing authentication decisions',async()=>{
    const previous=routeCalls;
    const responses=await Promise.all(Array.from({length:300},()=>hit('/api/buses',tokenA)));
    expect(responses.every(r=>r.status===200)).toBe(true);
    await Promise.all(responses.map(r=>r.json()));
    expect(routeCalls-previous).toBe(300);
    expect(peakRoutes).toBeLessThanOrEqual(12);
  },15000);
  it('routes only exact broker operations to platform, never unknown auth paths',async()=>{
    expect(await (await hit('/api/auth/login',undefined,'POST')).json()).toEqual({id:'platform',path:'/api/auth/login'});
    expect(await (await hit('/api/analytics-consent',tokenA)).json()).toEqual({id:'platform',path:'/api/analytics-consent'});
    expect((await hit('/api/auth/unknown',tokenA)).status).toBe(404);
    expect((await hit('/api/auth/login',tokenA)).status).toBe(404);
  });
});
