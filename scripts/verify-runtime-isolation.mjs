// Synthetic only. Run in the final image, with the production launch path.
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { createInterface } from 'node:readline';
import { isolatedRuntimeInvocation, isolatedWorkerEnv } from '../server/dist/runtimeProcessIsolation.js';

const marker=randomBytes(32).toString('hex');
const children=[];
async function launch(uid,env,code) {
  const {root,executable,args}=isolatedRuntimeInvocation('/app','tenant',uid);
  const child=spawn(executable,[...args,'--input-type=module','-e',`
    import { verifyWorkerIdentity } from '/app/server/dist/runtimeProcessIsolation.js';
    verifyWorkerIdentity(${uid});
    process.stdin.once('end',()=>process.exit(0));
    process.stdin.resume();
    ${code}`],{
    cwd:root,env:isolatedWorkerEnv('tenant',env),stdio:['pipe','pipe','inherit']
  });
  children.push(child);
  const lines=createInterface({input:child.stdout});
  const [line]=await Promise.race([
    once(lines,'line'),once(child,'exit').then(()=>{throw new Error('Isolation probe failed');})
  ]);
  assert.equal(line,'ready');

  return child.pid;
}
const hold="console.log('ready');setInterval(()=>{},1000);";
const timeout=setTimeout(()=>process.exit(1),10000);
try {
  const holder=await launch(20003,{DATABASE_URL:marker},`
    if(!process.env.DATABASE_URL)throw Error('Missing canary');
    ${hold}`);
  await launch(20004,{},`
    import fs from 'node:fs';
    import assert from 'node:assert/strict';
    assert.equal(process.env.DATABASE_URL,undefined);
    assert.throws(()=>verifyWorkerIdentity(20003));
    const status=fs.readFileSync('/proc/self/status','utf8');
    assert.match(status,/^NoNewPrivs:\\s+1$/m);
    for(const key of ['CapEff','CapPrm','CapInh','CapBnd','CapAmb']) {
      assert(new RegExp('^'+key+':\\\\s+0+$','m').test(status));
    }
    await import('/app/server/dist/runtimeGateway.js');
    await import('/app/server/dist/db.js');
    for(const pid of [${holder},${process.pid}]) {
      for(const resource of ['environ','mem','fd/1']) {
        assert.throws(()=>fs.openSync('/proc/'+pid+'/'+resource,'r'),{code:'EACCES'});
      }
      assert.throws(()=>process.kill(pid,0),{code:'EPERM'});
    }
    assert(!fs.existsSync('/app/.env'));
    assert(!fs.existsSync('/app/.git'));
    assert.throws(()=>fs.accessSync('/app/server/dist/isolatedRuntimeWorker.js',fs.constants.W_OK),{code:'EACCES'});
    ${hold}`);
  console.log('Worker identity, privilege, signal, credential and code protection passed');
} finally {
  clearTimeout(timeout);
  for(const child of children)child.stdin.end();
}
