import { afterAll, describe, expect, it } from 'vitest';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { randomBytes } from 'node:crypto';
import { loopbackIpc } from '../src/lib/loopbackIpc.js';

const servers:Server[]=[];
const secret=randomBytes(32).toString('hex');
async function listen(server:Server){
  servers.push(server);
  await new Promise<void>(resolve=>server.listen(0,'127.0.0.1',resolve));
  return (server.address() as AddressInfo).port;
}
afterAll(async()=>{ await Promise.all(servers.map(s=>new Promise<void>(resolve=>s.close(()=>resolve())))); });
const get=(port:number,maxResponseBytes=1024,timeoutMs=2000)=>loopbackIpc({port,path:'/api/ready',method:'GET',timeoutMs,maxResponseBytes});
describe('bounded private native IPC',()=>{
  it('preserves private request headers, body, and reuses only an isolated loopback connection',async()=>{
    const remotePorts=new Set<number|undefined>();
    let received=0;
    const port=await listen(createServer(async(req,res)=>{
      remotePorts.add(req.socket.remotePort);received++;
      expect(req.headers.authorization).toBe('Bearer '+secret);
      expect(req.headers['content-type']).toBe('application/json');
      const chunks:Buffer[]=[];for await(const chunk of req)chunks.push(Buffer.from(chunk));
      const body=JSON.parse(Buffer.concat(chunks).toString('utf8'));
      expect(body).toEqual({token:'sample-token'});
      res.writeHead(200,{'content-type':'application/json'}).end('{"ok":true}');
    }));
    const call=()=>loopbackIpc({port,path:'/v1/session',method:'POST',secret,payload:{token:'sample-token'},timeoutMs:2000,maxResponseBytes:128});
    expect(JSON.parse((await call()).body.toString('utf8'))).toEqual({ok:true});
    await new Promise(resolve=>setTimeout(resolve,20));
    expect(JSON.parse((await call()).body.toString('utf8'))).toEqual({ok:true});
    expect(received).toBe(2);expect(remotePorts.size).toBe(1);
  });
  it('never follows redirects or accepts a caller-controlled host/path', async()=>{
    let forwarded=0;
    const sink=await listen(createServer((_req,res)=>{forwarded++;res.end('wrong');}));
    const port=await listen(createServer((_req,res)=>res.writeHead(302,{location:'http://127.0.0.1:'+sink+'/api/ready'}).end()));
    await expect(get(port)).rejects.toThrow();
    expect(forwarded).toBe(0);
    expect(()=>loopbackIpc({port,path:'//127.0.0.1:'+sink+'/api/ready',method:'GET',timeoutMs:1000,maxResponseBytes:32})).toThrow();
  });
  it('rejects oversized announced or streaming responses, even with no compression',async()=>{
    const announced=await listen(createServer((_req,res)=>res.writeHead(200,{'content-length':4096}).end(Buffer.alloc(4096))));
    const streamed=await listen(createServer((_req,res)=>{res.writeHead(200);res.write(Buffer.alloc(40));res.end(Buffer.alloc(40));}));
    const encoded=await listen(createServer((_req,res)=>res.writeHead(200,{'content-encoding':'gzip'}).end('encoded')));
    await expect(get(announced,64)).rejects.toThrow();
    await expect(get(streamed,64)).rejects.toThrow();
    await expect(get(encoded)).rejects.toThrow();
  });
  it('enforces the absolute deadline while a body is still incomplete',async()=>{
    const port=await listen(createServer((_req,res)=>{res.writeHead(200);res.write('unfinished');}));
    const start=Date.now();
    await expect(get(port,128,100)).rejects.toThrow();
    expect(Date.now()-start).toBeLessThan(2000);
  });
});
