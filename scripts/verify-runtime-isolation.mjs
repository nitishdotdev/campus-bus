// Explicit Linux release-gate proof. Uses the same compiled bwrap launcher
// prefix as production and ONLY synthetic fixture values. Run after build:api.
// Failure (including missing bwrap/namespaces) is a gate failure, not a skip.
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { readlinkSync, realpathSync } from 'node:fs';
import { setTimeout as sleep } from 'node:timers/promises';
import { isolatedRuntimeInvocation, isolatedWorkerEnv } from '../server/dist/runtimeProcessIsolation.js';

const root=realpathSync(new URL('..',import.meta.url));
const marker=randomBytes(32).toString('hex');
const holderValue='postgres://synthetic:'+marker+'@127.0.0.1:1/fixture';
const namespaceScript=`
import fs from 'node:fs';
const namespaces=Object.fromEntries(['pid','mnt','user'].map(name=>[name,fs.readlinkSync('/proc/self/ns/'+name)]));
const status=fs.readFileSync('/proc/self/status','utf8');
const pids=fs.readdirSync('/proc').filter(x=>/^\\d+$/.test(x));
const capabilities=status.match(/^CapEff:\\s+([a-f0-9]+)/m)?.[1];
const noNewPrivs=status.match(/^NoNewPrivs:\\s+(\\d+)/m)?.[1];
if(!capabilities||!/^0+$/.test(capabilities)||noNewPrivs!=='1')throw Error('Worker privileged');
`;
const holderCode=namespaceScript+`
if(process.env.DATABASE_URL===undefined)throw Error('Synthetic fixture missing');
console.log(JSON.stringify({namespaces,capabilities,noNewPrivs,pids}));
setInterval(()=>{},1000);
`;
const spyCode=namespaceScript+`
const envs=[];
for(const pid of pids){
  try{envs.push(fs.readFileSync('/proc/'+pid+'/environ','utf8'));}catch(error){if(!['EACCES','EPERM','ENOENT'].includes(error.code))throw error;}
}
// Never print any environment values, even synthetic ones.
if(process.env.DATABASE_URL!==undefined||envs.some(value=>value.includes(${JSON.stringify(marker)})))throw Error('Foreign capability exposed');
if(fs.existsSync(${JSON.stringify(root)}))throw Error('Host checkout visible');
if(!fs.existsSync('/app/server/dist/isolatedRuntimeWorker.js'))throw Error('Worker mount absent');
console.log(JSON.stringify({namespaces,capabilities,noNewPrivs,pids,foreignCanaryExposed:false,hostCheckoutVisible:false}));
`;
const launch=(plane,env,code)=>{
  const {bwrap,args}=isolatedRuntimeInvocation(root,plane);
  return spawn(bwrap,[...args,'--input-type=module','-e',code],{
    cwd:root,env:isolatedWorkerEnv(plane,env),stdio:['ignore','pipe','ignore']
  });
};
function report(child){
  return new Promise((resolve,reject)=>{
    let data='';
    const fail=error=>{clearTimeout(timer);reject(error);};
    const timer=setTimeout(()=>fail(new Error('Runtime canary did not report')),5000);
    child.once('error',fail);
    child.once('exit',code=>{if(!data.trim())fail(new Error('Runtime canary failed with exit '+code));});
    child.stdout.on('data',part=>{
      data+=part;
      if(data.length>4096){clearTimeout(timer);reject(new Error('Unexpected worker report'));return;}
      if(data.includes('\n')){clearTimeout(timer);try{resolve(JSON.parse(data.split('\n')[0]));}catch(error){reject(error);}}
    });
  }); // no secret values ever logged
}
async function stop(child){
  if(child.exitCode!==null||child.signalCode!==null||child.pid===undefined)return;
  const exited=once(child,'exit');child.kill('SIGTERM');
  const exitedQuickly=await Promise.race([exited.then(()=>true),sleep(1500,false)]);
  if(!exitedQuickly){child.kill('SIGKILL');await exited;}
}
const host=Object.fromEntries(['pid','mnt','user'].map(name=>[name,readlinkSync('/proc/self/ns/'+name)]));
const holder=launch('tenant',{DATABASE_URL:holderValue,CB_COLLEGE_ID:'1'},holderCode);
let spy;
try{
  const a=await report(holder);
  spy=launch('gateway',{},spyCode);
  const b=await report(spy);
  for(const kind of ['pid','mnt','user']){
    assert.notEqual(a.namespaces[kind],host[kind]);
    assert.notEqual(b.namespaces[kind],host[kind]);
    assert.notEqual(a.namespaces[kind],b.namespaces[kind]);
  }
  assert.equal(b.foreignCanaryExposed,false);
  assert.equal(b.hostCheckoutVisible,false);
  console.log('Local process isolation PASS: distinct user/PID/mount namespaces, no effective capabilities, no new privileges, no sibling credential or host checkout exposure.');
}finally{
  if(spy)await stop(spy);
  await stop(holder);
}
