import { afterAll, describe, expect, it } from 'vitest';
import { createServer, type Server } from 'node:http';
import { randomBytes } from 'node:crypto';
import { EventEmitter } from 'node:events';
import type { AddressInfo } from 'node:net';
import { io, type Socket } from 'socket.io-client';
import { createRuntimeGatewayWithRealtime } from '../src/runtimeGateway.js';
import { createRuntimeHubClient, startRuntimeRevocationRelay } from '../src/realtime/runtimeSocket.js';
import type { BusLive } from '@campusbus/shared';
import type { ListenerHandle, SocketData } from '../src/realtime/hub.js';
import { REVOCATION_CHANNEL } from '../src/lib/sessions.js';

const key=()=>randomBytes(32).toString('hex');
const token=()=>randomBytes(32).toString('base64url');
const revision=randomBytes(20).toString('hex');
const origin='https://example.invalid';
const sockets:Socket[]=[];
const servers:Server[]=[];
const closes:Array<()=>void|Promise<void>>=[];
const sleep=(ms:number)=>new Promise<void>(resolve=>setTimeout(resolve,ms));
async function serve(server:Server) {
  servers.push(server);
  await new Promise<void>(resolve=>server.listen(0,'127.0.0.1',resolve));
  return (server.address() as AddressInfo).port;
}
async function until(check:()=>boolean) {
  for(let i=0;i<100;i++){if(check())return; await sleep(50);}
  throw new Error('Socket state did not converge');
}
async function connect(base:string,ticket:string,site=origin){
  const socket=io(base,{autoConnect:false,transports:['websocket'],reconnection:false,forceNew:true,
    auth:{ticket},extraHeaders:{origin:site},timeout:3000});
  sockets.push(socket);
  await new Promise<void>((resolve,reject)=>{
    socket.once('connect',resolve);socket.once('connect_error',reject);socket.connect();
  });
  return socket;
}
afterAll(async()=>{
  sockets.forEach(s=>s.disconnect());
  for(const close of closes.reverse())await close();
  await Promise.all(servers.map(s=>new Promise<void>(resolve=>s.close(()=>resolve()))));
});
describe('isolated gateway realtime authority',()=>{
  it('admits one-time origin-bound WSS tickets and treats untrusted DB notifications only as dirty hints',async()=>{
    const aHash=key(), bHash=key(), pHash=key(), aTicket=token(), bTicket=token(), pTicket=token();
    const aClaim={scope:'college' as const,collegeId:1,userId:101,role:'student' as const,expiresAt:Date.now()+60000,sessionHash:aHash};
    const bClaim={scope:'college' as const,collegeId:2,userId:202,role:'student' as const,expiresAt:Date.now()+60000,sessionHash:bHash};
    const valid=new Map([[aHash,aClaim],[bHash,bClaim]]);
    const pClaim:SocketData={scope:'platform',collegeId:1,userId:303,role:'admin',expiresAt:Date.now()+60000,sessionHash:pHash};
    const tickets=new Map<string,SocketData>([[aTicket,aClaim],[bTicket,bClaim],[pTicket,pClaim]]);
    const canonical:BusLive={busId:500,busCode:'REAL C2',routeId:null,routeCode:null,tripId:null,tripActive:false,
      source:null,nextStopIndex:0,stopCount:0,nextStopName:null,completed:false,etaToNextStopS:null,etaUncertaintyS:null,
      position:null,version:7,serverTime:new Date().toISOString()};
    let projections=0;
    let routeChecks=0, rechecks=0;
    const authoritySecret=key();
    const authorityPort=await serve(createServer(async(req,res)=>{
      expect(req.headers.authorization).toBe('Bearer '+authoritySecret);
      const parts:Buffer[]=[];for await(const c of req)parts.push(Buffer.from(c));
      const body=JSON.parse(Buffer.concat(parts).toString());
      let answer:unknown;
      if(req.url==='/v1/ticket'){
        answer=body.origin===origin?tickets.get(body.ticket)??null:null;
        if(answer)tickets.delete(body.ticket);
      } else if(req.url==='/v1/college-valid'){
        rechecks++;
        answer=(body as string[]).flatMap(hash=>{
          const c=valid.get(hash);return c?[{token_hash:hash,user_id:c.userId,college_id:c.collegeId,role:c.role}]:[];
        });
      } else if(req.url==='/v1/platform-valid')answer=(body as string[]).filter(h=>h===pHash);
      else if(req.url==='/v1/platform-fleet')answer={buses:[canonical],serverTime:canonical.serverTime};
      else if(req.url==='/v1/platform-live'){
        projections++;
        answer=(body as {collegeId:number;busId:number}[]).some(k=>k.collegeId===2&&k.busId===500)?[canonical]:[];
      }
      else {res.writeHead(404).end();return;}
      res.writeHead(200,{'content-type':'application/json'}).end(JSON.stringify(answer));
    }));
    const tenantEndpoint=async(collegeId:number)=>{
      const secret=key();
      const port=await serve(createServer(async(req,res)=>{
        expect(req.headers.authorization).toBe('Bearer '+secret);
        const parts:Buffer[]=[];for await(const c of req)parts.push(Buffer.from(c));
        const body=JSON.parse(Buffer.concat(parts).toString());
        expect(body.me.collegeId).toBe(collegeId);
        if(req.url==='/v1/route-authorize'){routeChecks++;res.end('true');}
        else if(req.url==='/v1/route-snapshot')res.end('[]');
        else res.writeHead(404).end();
      }));
      return {port,secret};
    };
    const [aSocket,bSocket]=await Promise.all([tenantEndpoint(1),tenantEndpoint(2)]);
    const httpTarget=async()=>({port:await serve(createServer((_req,res)=>res.writeHead(200,{'x-campusbus-revision':revision}).end())),proxySecret:key()});
    const [platform,a,b]=await Promise.all([httpTarget(),httpTarget(),httpTarget()]);
    const hubPlatformSecret=key(), hubA=key(), hubB=key();
    const gw=createRuntimeGatewayWithRealtime({publicProxySecret:key(),platform,tenants:new Map([[1,a],[2,b]]),releaseRevision:revision,
      routeSession:async()=>null,allowedOrigins:[origin],platformSocket:{port:authorityPort,secret:authoritySecret},
      tenantSockets:new Map([[1,aSocket],[2,bSocket]]),hubPlatformSecret,hubTenantSecrets:new Map([[1,hubA],[2,hubB]])});
    closes.push(()=>gw.hub.close());
    const base='http://127.0.0.1:'+await serve(gw.server);
    const ingressPort=await serve(gw.ingress);
    await expect(connect(base,aTicket,'https://forged.invalid')).rejects.toThrow();
    const [sa,sb,sp]=await Promise.all([connect(base,aTicket),connect(base,bTicket),connect(base,pTicket)]);
    await expect(connect(base,aTicket)).rejects.toThrow();
    const ack=await sa.timeout(2000).emitWithAck('route:subscribe',{routeId:1});
    expect(ack).toMatchObject({ok:true,buses:[]});expect(routeChecks).toBeGreaterThan(0);

    const platformAck=await sp.timeout(2000).emitWithAck('platform:fleet:subscribe',{});
    expect(platformAck).toMatchObject({ok:true,buses:[canonical]});
    const platformEvents:BusLive[]=[];
    sp.on('bus:update',(bus:BusLive)=>platformEvents.push(bus));
    const event=(secret:string,collegeId:number)=>fetch('http://127.0.0.1:'+ingressPort+'/v1/event',{method:'POST',
      headers:{authorization:'Bearer '+secret,'content-type':'application/json'},body:JSON.stringify({
        kind:'bus',collegeId,bus:{...canonical,busCode:'FORGED',version:99999}
      })});
    // College A cannot inject an event for College B's bus into the platform fleet.
    expect((await event(hubA,1)).status).toBe(204);
    await until(()=>projections===1);await sleep(100);
    expect(platformEvents).toHaveLength(0);
    // A legitimate College B hint still sends the platform DB's actual payload.
    expect((await event(hubB,2)).status).toBe(204);
    await until(()=>platformEvents.length===1);
    expect(platformEvents).toEqual([canonical]);
    const forbidden=await fetch('http://127.0.0.1:'+ingressPort+'/v1/event',{method:'POST',
      headers:{authorization:'Bearer '+hubA,'content-type':'application/json'},body:JSON.stringify({kind:'revoke-college',collegeId:2})});
    expect(forbidden.status).toBe(403);
    const forbiddenDirty=await fetch('http://127.0.0.1:'+ingressPort+'/v1/event',{method:'POST',
      headers:{authorization:'Bearer '+hubA,'content-type':'application/json'},body:JSON.stringify({kind:'revalidate'})});
    expect(forbiddenDirty.status).toBe(403);

    // Simulate a PostgreSQL tenant forging an arbitrary cross-college NOTIFY.
    // The platform treats it only as a coalesced hint; actual session validity
    // is determined by the fixed authority, not by the notification payload.
    const publisher=createRuntimeHubClient({port:ingressPort,secret:hubPlatformSecret});
    const pgListener=Object.assign(new EventEmitter(),{query:async()=>({rows:[]})});
    const stop=startRuntimeRevocationRelay(async()=>({client:pgListener,close:()=>undefined} as unknown as ListenerHandle),publisher);
    closes.push(stop,()=>publisher.close());
    await sleep(50);
    for(let i=0;i<30;i++)pgListener.emit('notification',{channel:REVOCATION_CHANNEL,payload:JSON.stringify({userId:bClaim.userId,collegeId:2,sessionHash:bHash})});
    await until(()=>rechecks>0);
    await sleep(100);
    expect(sa.connected).toBe(true);expect(sb.connected).toBe(true);
    expect(rechecks).toBe(1);
    valid.delete(aHash);
    pgListener.emit('notification',{channel:REVOCATION_CHANNEL,payload:JSON.stringify({userId:bClaim.userId,collegeId:2})});
    await until(()=>!sa.connected);
    expect(sb.connected).toBe(true);
  },15000);
});
