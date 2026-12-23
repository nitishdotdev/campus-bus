import { Agent, request, type IncomingHttpHeaders, type IncomingMessage } from 'node:http';

/** All private calls share a bounded process-local connection pool. There is no
 * discovery, URL override, redirect, cookie jar, decompression, or auth cache. */
const agent = new Agent({keepAlive:true,maxSockets:16,maxTotalSockets:64,maxFreeSockets:2,timeout:5_000,scheduling:'lifo'});
type PrivateRequest={
  port:number;
  path:string;
  method:'GET'|'POST';
  secret?:string;
  payload?:unknown;
  timeoutMs:number;
  maxResponseBytes:number;
};
type PrivateResponse={status:number;headers:IncomingHttpHeaders;body:Buffer};

export function loopbackIpc(opts:PrivateRequest):Promise<PrivateResponse>{
  if(!Number.isInteger(opts.port)||opts.port<1||opts.port>65535||
      !/^\/(?:v1\/[a-z-]+|api\/ready)$/.test(opts.path)||
      !Number.isInteger(opts.timeoutMs)||opts.timeoutMs<1||opts.timeoutMs>5_000||
      !Number.isInteger(opts.maxResponseBytes)||opts.maxResponseBytes<0||opts.maxResponseBytes>16*1024*1024||
      (opts.method==='POST'&&(!opts.secret||!/^[a-f0-9]{64}$/.test(opts.secret)))||
      (opts.method==='GET'&&(opts.secret!==undefined||opts.payload!==undefined))){
    throw new Error('Invalid private IPC request');
  }
  const payload=opts.method==='POST'?Buffer.from(JSON.stringify(opts.payload)):undefined;
  if(payload&&payload.length>256*1024)throw new Error('Private IPC request limit');
  return new Promise((resolve,reject)=>{
    let settled=false;
    let response:IncomingMessage|undefined;
    const fail=()=>{
      if(settled)return;
      settled=true;
      clearTimeout(timer);
      response?.destroy();
      req.destroy();
      reject(new Error('Private IPC request refused or incomplete'));
    };
    const req=request({hostname:'127.0.0.1',port:opts.port,path:opts.path,method:opts.method,agent,
      headers:payload?{authorization:'Bearer '+opts.secret,'content-type':'application/json','content-length':payload.length}:undefined
    },res=>{
      response=res;
      const status=res.statusCode??0;
      const size=res.headers['content-length'];
      if(status<200||status>=300||
          (res.headers['content-encoding']!==undefined&&res.headers['content-encoding']!=='identity')||
          (typeof size==='string'&&(!/^\d+$/.test(size)||Number(size)>opts.maxResponseBytes))){
        fail();return;
      }
      const chunks:Buffer[]=[];let total=0;
      res.on('data',(chunk:Buffer)=>{
        if(settled)return;
        total+=chunk.length;
        if(total>opts.maxResponseBytes){fail();return;}
        chunks.push(chunk);
      });
      res.once('aborted',fail);
      res.once('error',fail);
      res.once('end',()=>{
        if(settled)return;
        if(!res.complete){fail();return;}
        settled=true;clearTimeout(timer);
        resolve({status,headers:res.headers,body:Buffer.concat(chunks,total)});
      });
    });
    // Absolute deadline starts before socket assignment, not merely on inactivity.
    const timer=setTimeout(fail,opts.timeoutMs);
    timer.unref();
    req.once('error',fail);
    req.end(payload);
  });
}
