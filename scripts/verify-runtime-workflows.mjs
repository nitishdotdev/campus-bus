// Replayable exact production entrypoint integration proof. This script is
// destructive ONLY to its own random database/roles inside an explicitly
// attested, empty local disposable PostgreSQL cluster. Never use a tunnel,
// production credentials, hosted database, or an existing application DB.
// TEST_DATABASE_URL=postgres://... CB_TEST_PG_DATA_DIR=... CB_TEST_PG_MARKER=... node scripts/verify-runtime-workflows.mjs
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { once } from 'node:events';
import { existsSync, readFileSync, realpathSync } from 'node:fs';
import net from 'node:net';
import path from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { fileURLToPath, pathToFileURL } from 'node:url';
import pg from 'pg';
import { io } from 'socket.io-client';

const root=path.resolve(path.dirname(fileURLToPath(import.meta.url)),'..');
const host='127.0.0.1', origin='http://localhost:5173';
assert(/^v22\./.test(process.version),'Node 22 required');
assert(!existsSync(path.join(root,'.env')),'Refusing to launch against a checkout with an ambient .env file');
const clusterDir=realpathSync(process.env.CB_TEST_PG_DATA_DIR??'/no-disposable-cluster');
const marker=process.env.CB_TEST_PG_MARKER??'';
assert(/^[a-f0-9]{64}$/.test(marker),'Disposable cluster marker required');
assert(readFileSync(path.join(clusterDir,'.campusbus-disposable-marker'),'utf8').trim()===marker,'Cluster marker mismatch');
const url=new URL(process.env.TEST_DATABASE_URL??'');
assert(['postgres:','postgresql:'].includes(url.protocol)&&['localhost',host].includes(url.hostname)&&
  url.username&&!url.search&&!url.hash,'Use only a direct loopback PostgreSQL URL');
url.hostname=host;url.pathname='/postgres';
const admin=new pg.Client({connectionString:url.href,connectionTimeoutMillis:5000});
const database='campusbus_workflows_'+randomBytes(8).toString('hex');
const ownerURL=new URL(url);ownerURL.pathname='/'+database;
const backend=file=>import(pathToFileURL(path.join(root,'server/dist',file)));
const { migrate }=await backend('cli/migrate.js');
const { hashPassword }=await backend('lib/passwords.js');
const { issueEnrollmentAuthorization }=await backend('lib/platformMfa.js');
const { base32Decode, stepAt, totpAt }=await backend('lib/totp.js');
const release=readFileSync(path.join(root,'server/dist/release-revision'),'utf8').trim();
assert(/^[a-f0-9]{40}$/.test(release),'Valid built release revision required');
let created=false, db, child, exited;
const roles=[], sockets=[], checks=[];
const pass='Fixture-'+randomBytes(16).toString('hex');
const proxyKey=randomBytes(32).toString('hex'), mfaKey=randomBytes(32).toString('base64');
let base='';
const mark=name=>checks.push(name);
const sql=async(statement,values=[])=> (await db.query(statement,values)).rows;
const one=async(statement,values=[])=> (await sql(statement,values))[0];
const id=async(statement,values=[])=> Number((await one(statement,values)).id);

async function call(method,route,session,body,options={}){
  const headers={origin,'x-campusbus-proxy-key':proxyKey,'x-campusbus-client-ip':host};
  if(session){headers.cookie=session.cookie;if(options.csrf!==false)headers['x-csrf-token']=session.csrf;}
  if(body!==undefined)headers['content-type']='application/json';
  if(options.direct)delete headers['x-campusbus-proxy-key'];
  if(options.origin)headers.origin=options.origin;
  const response=await fetch(base+route,{method,headers,body:body===undefined?undefined:JSON.stringify(body),redirect:'error',signal:AbortSignal.timeout(10_000)});
  const text=await response.text();let payload=null;try{payload=text?JSON.parse(text):null;}catch{/* refusal reported without payload data */}
  return {status:response.status,body:payload,headers:response.headers,cookie:response.headers.getSetCookie()[0]?.split(';')[0]};
}
async function expectCall(expected,method,route,session,body,options){
  const result=await call(method,route,session,body,options);
  assert.equal(result.status,expected,`${method} ${route}: ${result.body?.error?.code??'unexpected status'}`);
  return result;
}
async function login(email,role){
  const r=await expectCall(200,'POST','/api/auth/login',undefined,{email,password:pass,role});
  assert(r.cookie?.startsWith('cb_session=')&&typeof r.body.csrfToken==='string'&&r.body.user.role===role,'Valid authenticated session required');
  assert(r.headers.get('set-cookie').includes('HttpOnly')&&r.headers.get('set-cookie').includes('Secure')&&r.headers.get('set-cookie').includes('SameSite=Strict'),'Secure session cookie required');
  return {cookie:r.cookie,csrf:r.body.csrfToken,id:r.body.user.id};
}
async function ticket(session,platform=false){
  const r=await expectCall(201,'POST',platform?'/api/super-admin/socket-ticket':'/api/auth/socket-ticket',session);
  assert(/^[A-Za-z0-9_-]{43}$/.test(r.body.ticket),'Opaque one-time ticket required');
  return r.body.ticket;
}
async function connect(t,site=origin){
  const socket=io(base,{transports:['websocket'],extraHeaders:{origin:site},auth:{ticket:t},reconnection:false,autoConnect:false,forceNew:true,timeout:5000});
  sockets.push(socket);
  try {
    await new Promise((resolve,reject)=>{
      socket.once('connect',resolve);socket.once('connect_error',reject);socket.connect();
    });
    assert.equal(socket.io.engine.transport.name,'websocket');
    return socket;
  } catch(error){socket.close();throw error;}
}
function waitFor(socket,event,predicate=()=>true,timeout=8000){
  const result=new Promise((resolve,reject)=>{
    const timer=setTimeout(()=>{socket.off(event,handler);reject(new Error('WebSocket event timeout: '+event));},timeout);
    const handler=value=>{if(predicate(value)){clearTimeout(timer);socket.off(event,handler);resolve(value);}};
    socket.on(event,handler);
  });
  // Failure of an intervening REST operation must not leave a detached rejection.
  result.catch(()=>undefined);
  return result;
}
async function subscribe(socket,event,payload){
  const ack=await socket.timeout(5000).emitWithAck(event,payload);
  assert(ack.ok,'Authenticated WebSocket subscription must succeed');
  return ack;
}

async function provision(){
  const collegeA=Number((await one("SELECT id FROM colleges WHERE slug='existing-campus'")).id);
  const collegeB=await id("INSERT INTO colleges(slug,name) VALUES ('fixture-north','Fixture North') RETURNING id");
  const h=await hashPassword(pass);
  const user=async(email,role,college)=>id('INSERT INTO users(email,full_name,role,password_hash,college_id) VALUES ($1,$2,$3,$4,$5) RETURNING id',[email,'Fixture '+role,role,h,college]);
  const studentA=await user('student-a@fixture.test','student',collegeA);
  const driverA=await user('driver-a@fixture.test','driver',collegeA);
  const adminA=await user('admin-a@fixture.test','admin',collegeA);
  const platform=await user('platform@fixture.test','admin',collegeA);
  const studentB=await user('student-b@fixture.test','student',collegeB);
  const driverB=await user('driver-b@fixture.test','driver',collegeB);
  await db.query('INSERT INTO platform_admins(user_id) VALUES ($1)',[platform]);
  const enrollment=(await issueEnrollmentAuthorization(db,platform,new Date())).token;
  async function transport(code,college){
    const bus=await id('INSERT INTO buses(code,capacity,college_id) VALUES($1,35,$2) RETURNING id',['BUS-'+code,college]);
    await db.query('INSERT INTO bus_live(bus_id,college_id) VALUES($1,$2)',[bus,college]);
    const route=await id('INSERT INTO routes(code,name,college_id) VALUES($1,$2,$3) RETURNING id',['ROUTE-'+code,'Fixture route '+code,college]);
    const stop=await id('INSERT INTO stops(route_id,position,name,lat,lng) VALUES($1,0,$2,28.60,77.40) RETURNING id',[route,'Synthetic stop '+code]);
    await db.query('INSERT INTO stops(route_id,position,name,lat,lng) VALUES($1,1,$2,28.61,77.41)',[route,'Synthetic terminal '+code]);
    return {bus,route,stop};
  }
  const a=await transport('A',collegeA), b=await transport('B',collegeB);
  await db.query('INSERT INTO assignments(driver_id,bus_id,route_id,college_id) VALUES($1,$2,$3,$4)',[driverB,b.bus,b.route,collegeB]);
  const grant=readFileSync(path.join(root,'server/runtime-grants.sql'),'utf8');
  async function loginRole(suffix){
    const role=new URL(ownerURL);role.username=database+'_'+suffix;role.password=randomBytes(32).toString('hex');
    const name=pg.escapeIdentifier(role.username);
    await db.query('CREATE ROLE '+name+' LOGIN NOINHERIT PASSWORD '+pg.escapeLiteral(role.password));
    roles.push(name);
    return role;
  }
  const platformURL=await loginRole('platform'), tenantA=await loginRole('tenant_a'), tenantB=await loginRole('tenant_b');
  for(const [tenant,college] of [[tenantA,collegeA],[tenantB,collegeB]])await db.query(grant
    .replaceAll(':"tenant_role"',pg.escapeIdentifier(tenant.username))
    .replaceAll(':"platform_role"',pg.escapeIdentifier(platformURL.username))
    .replaceAll(":'tenant_role'",pg.escapeLiteral(tenant.username))
    .replaceAll(":'platform_role'",pg.escapeLiteral(platformURL.username))
    .replaceAll(":'tenant_college_id'",pg.escapeLiteral(String(college))));
  return {studentA,studentB,driverA,adminA,platform,enrollment,a,b,collegeA,collegeB,platformURL,tenantA,tenantB};
}

async function start(f){
  const reserve=net.createServer();
  reserve.listen(0,host);await once(reserve,'listening');
  const port=reserve.address().port;
  await new Promise(resolve=>reserve.close(resolve));
  base='http://'+host+':'+port;
  child=spawn('npm',['start'],{cwd:root,detached:true,stdio:['ignore','ignore','ignore'],
    env:{PATH:process.env.PATH,NODE_ENV:'production',DATABASE_URL:f.platformURL.href,
      TENANT_DATABASE_URLS:JSON.stringify({[f.collegeA]:f.tenantA.href,[f.collegeB]:f.tenantB.href}),
      PORT:String(port),APP_ORIGINS:origin,DATABASE_POOL_MAX:'10',DATABASE_SSL:'disable',SERVE_CLIENT:'false',
      COOKIE_SECURE:'true',API_PROXY_SECRET:proxyKey,PLATFORM_MFA_KEY:mfaKey,
      PASSWORD_RECOVERY_KEY:randomBytes(32).toString('hex'),ALLOW_SIMULATED_GPS:'false'}});
  exited=once(child,'exit');
  for(let i=0;i<120;i++){
    if(child.exitCode!==null)throw new Error('Exact npm start exited before readiness');
    try{
      const r=await fetch(base+'/api/ready',{signal:AbortSignal.timeout(1000)});
      if(r.ok&&r.headers.get('x-campusbus-revision')===release){mark('exact production npm start and revision readiness');return;}
    }catch{/* startup */}
    await sleep(250);
  }
  throw new Error('Exact npm start readiness timeout');
}

async function workflows(f){
  const student=await login('student-a@fixture.test','student');
  const studentB=await login('student-b@fixture.test','student');
  const driver=await login('driver-a@fixture.test','driver');
  const collegeAdmin=await login('admin-a@fixture.test','admin');
  assert(student.id===f.studentA&&studentB.id===f.studentB&&driver.id===f.driverA&&collegeAdmin.id===f.adminA,'Fixture account IDs match');
  const p1=await expectCall(200,'POST','/api/super-admin/login',undefined,{email:'platform@fixture.test',password:pass,enrollmentToken:f.enrollment});
  assert(!p1.cookie&&p1.body.mfa.purpose==='enroll','No cookie before successful MFA');
  const secret=base32Decode(p1.body.mfa.enrollment.manualKey);
  const currentStep=stepAt(Date.now());
  const invalids=new Set([-1,0,1].map(delta=>totpAt(secret,currentStep+delta)));
  const wrongCode=Array.from({length:10},(_,i)=>String(i).padStart(6,'0')).find(code=>!invalids.has(code));
  await expectCall(401,'POST','/api/super-admin/login/mfa',undefined,{challenge:p1.body.mfa.challenge,code:wrongCode});
  const enrolledStep=stepAt(Date.now());
  const p2=await expectCall(200,'POST','/api/super-admin/login/mfa',undefined,{challenge:p1.body.mfa.challenge,code:totpAt(secret,enrolledStep)});
  assert(p2.cookie&&p2.body.scope==='platform'&&p2.body.recoveryCodes?.length===10,'MFA and one-time recovery codes');
  const verified=await one('SELECT verified_at,secret_sealed FROM platform_mfa_factors WHERE user_id=$1',[f.platform]);
  assert(verified.verified_at&&verified.secret_sealed.startsWith('v1.')&&!verified.secret_sealed.includes(p1.body.mfa.enrollment.manualKey),'Encrypted verified authenticator');
  const p3=await expectCall(200,'POST','/api/super-admin/login',undefined,{email:'platform@fixture.test',password:pass});
  assert(!p3.cookie&&p3.body.mfa.purpose==='verify','Established factor required');
  const verifyStep=Math.max(enrolledStep+1,stepAt(Date.now()));
  const p4=await expectCall(200,'POST','/api/super-admin/login/mfa',undefined,{challenge:p3.body.mfa.challenge,code:totpAt(secret,verifyStep)});
  assert(p4.cookie&&p4.body.scope==='platform'&&!p4.body.recoveryCodes,'Existing factor login verified');
  const platform={cookie:p4.cookie,csrf:p4.body.csrfToken};
  mark('all four roles password sign-in, MFA enroll, wrong-code denial and existing-factor verification');

  for(const session of [student,studentB,driver,collegeAdmin])assert.equal((await expectCall(200,'GET','/api/auth/me',session)).body.scope,'college');
  assert.equal((await expectCall(200,'GET','/api/auth/me',platform)).body.scope,'platform');
  await expectCall(503,'GET','/api/config',undefined,undefined,{direct:true});
  await expectCall(401,'GET','/api/routes');
  await expectCall(403,'GET','/api/admin/stats',student);
  await expectCall(403,'GET','/api/super-admin/overview',collegeAdmin);
  await expectCall(403,'GET','/api/routes',platform);
  await expectCall(403,'GET','/api/buses',driver);
  assert.deepEqual((await expectCall(200,'GET','/api/routes',student)).body.routes.map(r=>r.id),[f.a.route]);
  assert.deepEqual((await expectCall(200,'GET','/api/routes',studentB)).body.routes.map(r=>r.id),[f.b.route]);
  await expectCall(404,'GET','/api/routes/'+f.b.route,student);
  await expectCall(404,'PUT','/api/saved-routes/'+f.b.route,student);
  await expectCall(403,'PUT','/api/saved-routes/'+f.a.route,student,undefined,{csrf:false});
  await expectCall(403,'PUT','/api/saved-routes/'+f.a.route,student,undefined,{origin:'https://wrong.invalid'});
  await expectCall(204,'PUT','/api/saved-routes/'+f.a.route,student);
  assert.deepEqual((await expectCall(200,'GET','/api/saved-routes',student)).body.routeIds,[f.a.route]);
  await expectCall(204,'PUT','/api/boarding-preference',student,{routeId:f.a.route,stopId:f.a.stop});
  assert.deepEqual((await expectCall(200,'GET','/api/boarding-preference',student)).body.preference,{routeId:f.a.route,stopId:f.a.stop});
  assert.deepEqual((await expectCall(200,'GET','/api/saved-routes',studentB)).body.routeIds,[]);
  mark('Student dashboard routes, boarding, saved routes, cross-college denial and CSRF');

  await expectCall(200,'GET','/api/admin/stats',collegeAdmin);
  const assignment=(await expectCall(201,'POST','/api/admin/assignments',collegeAdmin,{driverId:f.driverA,busId:f.a.bus,routeId:f.a.route})).body.assignmentId;
  assert(Number.isSafeInteger(assignment)&&assignment>0,'Admin assignment created');
  const announcement=(await expectCall(201,'POST','/api/admin/announcements',collegeAdmin,{title:'Fixture notice',body:'Fixture schedule update',severity:'info'})).body.announcement;
  assert((await expectCall(200,'GET','/api/announcements',student)).body.items.some(a=>a.id===announcement.id));
  assert(!(await expectCall(200,'GET','/api/announcements',studentB)).body.items.some(a=>a.id===announcement.id));
  mark('College Admin stats, assignment mutation, institution-scoped announcement');

  const driverAssignment=(await expectCall(200,'GET','/api/driver/assignment',driver)).body.assignment;
  assert.equal(driverAssignment.id,assignment);
  await expectCall(200,'POST','/api/driver/assignments/'+assignment+'/acknowledge',driver,{});
  await expectCall(200,'GET','/api/driver/notifications',driver);
  assert.deepEqual((await expectCall(200,'GET','/api/buses',student)).body.buses.map(b=>b.busId),[f.a.bus]);
  const fleet=(await expectCall(200,'GET','/api/super-admin/fleet',platform)).body.buses;
  assert.deepEqual(fleet.map(b=>b.busId).sort((a,b)=>a-b),[f.a.bus,f.b.bus].sort((a,b)=>a-b));
  await expectCall(200,'GET','/api/super-admin/overview',platform);
  await expectCall(200,'GET','/api/super-admin/colleges',platform);
  mark('Driver assigned dashboard and notifications, Super Admin global fleet and institution dashboard');

  const stuTicket=await ticket(student);
  await assert.rejects(connect(stuTicket,'https://wrong.invalid'));
  const stuWs=await connect(stuTicket);
  await assert.rejects(connect(stuTicket));
  const [otherWs,driverWs,adminWs,superWs]=await Promise.all([ticket(studentB).then(t=>connect(t)),ticket(driver).then(t=>connect(t)),
    ticket(collegeAdmin).then(t=>connect(t)),ticket(platform,true).then(t=>connect(t))]);
  await subscribe(stuWs,'route:subscribe',{routeId:f.a.route});
  await subscribe(otherWs,'route:subscribe',{routeId:f.b.route});
  assert.equal((await otherWs.timeout(5000).emitWithAck('route:subscribe',{routeId:f.a.route})).ok,false);
  await subscribe(driverWs,'route:subscribe',{routeId:f.a.route});
  await subscribe(adminWs,'fleet:subscribe',{});
  await subscribe(superWs,'platform:fleet:subscribe',{});
  let leaked=false;
  otherWs.on('bus:update',b=>{if(b.busId===f.a.bus)leaked=true;});
  const trip=(await expectCall(201,'POST','/api/driver/trips',driver,{source:'production'})).body.trip;
  const sample={seq:1,lat:28.60,lng:77.40,accuracyM:5,recordedAt:new Date().toISOString(),speedMps:6,source:'production'};
  // Synthetic coordinates deliberately exercise the production telemetry contract
  // only in this disposable fixture. This is NOT a physical GPS device test.
  const broadcasts=[stuWs,driverWs,adminWs,superWs].map(s=>waitFor(s,'bus:update',b=>b.busId===f.a.bus&&b.position?.recordedAt===sample.recordedAt));
  const telemetryPath='/api/driver/trips/'+trip.id+'/telemetry';
  await expectCall(403,'POST',telemetryPath,student,sample);
  const accepted=(await expectCall(200,'POST',telemetryPath,driver,sample)).body;
  assert.equal(accepted.accepted,true);
  const updates=await Promise.all(broadcasts);
  assert(updates.every(b=>b.position.lat===sample.lat&&b.source==='production'&&b.version===updates[0].version),'Exact synthetic GPS event across four roles');
  await sleep(150);
  assert.equal(leaked,false,'No foreign-campus update');
  const live=(await expectCall(200,'GET','/api/routes/'+f.a.route+'/live',student)).body.buses.find(b=>b.busId===f.a.bus);
  assert.equal(live.position.recordedAt,sample.recordedAt);
  assert.equal(live.stopCount,2);
  mark('Driver trip, synthetic accepted GPS, live REST, all four role WebSocket updates, replay/origin/cross-college denial');

  await expectCall(200,'POST','/api/driver/trips/'+trip.id+'/end',driver,{});
  assert.equal((await expectCall(200,'GET','/api/driver/assignment',driver)).body.activeTrip,null);
  assert.equal((await expectCall(200,'GET','/api/admin/fleet',collegeAdmin)).body.activeTrips,0);
  const unused=await ticket(student);
  const disconnected=waitFor(stuWs,'disconnect');
  await expectCall(204,'POST','/api/auth/logout',student);
  assert.equal(await disconnected,'io server disconnect');
  await expectCall(401,'GET','/api/auth/me',student);
  await assert.rejects(connect(unused));
  assert(otherWs.connected,'Unrelated college session must not be revoked');
  const platformDisconnected=waitFor(superWs,'disconnect');
  await expectCall(204,'POST','/api/super-admin/logout',platform);
  assert.equal(await platformDisconnected,'io server disconnect');
  await expectCall(401,'GET','/api/super-admin/overview',platform);
  assert(otherWs.connected,'Platform logout preserves other active accounts');
  mark('trip end, college logout, platform logout, ticket revocation, unrelated campus preserved');
}

await admin.connect();
try{
  assert.equal(realpathSync((await admin.query('SHOW data_directory')).rows[0].data_directory),clusterDir,'Disposable cluster data directory mismatch');
  const attested=(await admin.query('SELECT current_database() AS db, host(inet_server_addr()) AS host, pg_is_in_recovery() AS recovery')).rows[0];
  assert(attested.db==='postgres'&&attested.host===host&&!attested.recovery,'Expected direct disposable cluster on loopback');
  assert.deepEqual((await admin.query('SELECT datname FROM pg_database WHERE NOT datistemplate ORDER BY datname')).rows.map(r=>r.datname),['postgres'],'Refusing a cluster containing application databases');
  await admin.query('CREATE DATABASE '+pg.escapeIdentifier(database));created=true;
  const applied=await migrate(ownerURL.href,false,()=>{});
  assert(applied.length===45&&applied.at(-1)==='045_login_bound_tenants.sql','Expected migrations through 045');mark('attested empty local cluster and 045 migrations');
  db=new pg.Client({connectionString:ownerURL.href,connectionTimeoutMillis:5000});
  await db.connect();
  const fixture=await provision();
  await start(fixture);
  await workflows(fixture);
  console.log(JSON.stringify({status:'PASS',release,checks,physicalGpsVerified:false,hostedTlsVerified:false,syntheticOnly:true}));
}catch(error){
  console.error(JSON.stringify({status:'FAIL',checks,message:error instanceof Error?error.message.split('\n')[0]:'workflow failure'}));
  process.exitCode=1;
}finally{
  sockets.forEach(s=>s.close());
  if(child?.pid){
    // Signal the exact process group spawned by this script, including npm and
    // isolated worker descendants; never search for or kill other processes.
    try{process.kill(-child.pid,'SIGTERM');}catch{/* exited */}
    await Promise.race([exited,sleep(12_000,undefined,{ref:false})]).catch(()=>{});
    try{process.kill(-child.pid,'SIGKILL');}catch{/* exited */}
  }
  await db?.end().catch(()=>{});
  if(created){
    await admin.query('DROP DATABASE '+pg.escapeIdentifier(database)+' WITH (FORCE)');
    for(const role of roles)await admin.query('DROP ROLE '+role);
  }
  await admin.end();
}
