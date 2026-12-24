import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { randomBytes } from 'node:crypto';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { readFile } from 'node:fs/promises';
import pg from 'pg';
import { migrate } from '../src/cli/migrate.js';
import { collegeDb, isLoginBoundCollegeDb, openBoundTenantRuntime, openPlatformRuntime, openRuntimePools } from '../src/db.js';
import { createApp, createIsolatedTenantApp } from '../src/app.js';
import { createIsolatedPlatformApp } from '../src/appPlatform.js';
import { assertCollegeRuntimeBindings } from '../src/runtimeCollegeBindings.js';
import { TENANT_PROVISIONING_REASON } from '../src/services/collegeLifecycle.js';
import { loadConfig } from '../src/config.js';
import { hashPassword } from '../src/lib/passwords.js';
import { createPlatformSession, findSession, SESSION_COOKIE } from '../src/lib/sessions.js';
import type { LiveHub } from '../src/realtime/hub.js';
import { platformBusProjection } from '../src/services/live.js';

// Actual distinct authenticated database connections, not SET ROLE from an
// owner session (which would leave session_user equal to the owner).
const base = new URL(process.env.TEST_DATABASE_URL ?? 'postgres://postgres:postgres@127.0.0.1:5432/campusbus_test');
if (!['127.0.0.1', 'localhost', '[::1]'].includes(base.hostname) || base.search || base.hash ||
    !['postgres:', 'postgresql:'].includes(base.protocol)) {
  throw new Error('Login-bound tenant tests require a disposable local PostgreSQL cluster');
}
const suffix = randomBytes(8).toString('hex');
const database = 'cb_identity_test_' + suffix;
const maintain = new URL(base);
maintain.pathname = '/postgres';
const target = new URL(base);
target.pathname = '/' + database;
const createdRoles: string[] = [];
const clients: pg.Client[] = [];
let createdDatabase = false;
let owner: pg.Client | undefined;
let a: pg.Client;
let b: pg.Client;
let platform: pg.Client;
let unmapped: pg.Client;
let tenantA: string;
let tenantB: string;
let platformName: string;
let platformUrl: string;
let tenantAUrl: string;
let tenantBUrl: string;
let collegeA: number;
let collegeB: number;
let busA: number;
let busB: number;

async function makeLogin(kind: string) {
  const name = `cb_${kind}_${suffix}`;
  const password = randomBytes(32).toString('hex');
  await owner!.query(`CREATE ROLE ${pg.escapeIdentifier(name)} LOGIN NOINHERIT NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS PASSWORD ${pg.escapeLiteral(password)}`);
  createdRoles.push(name);
  const url = new URL(target);
  url.username = name;
  url.password = password;
  const client = new pg.Client({ connectionString: url.href });
  clients.push(client);
  await client.connect();
  return { name, client, url: url.href };
}

async function grantTenant(tenant: string, id: number) {
  const script = await readFile(new URL('../runtime-grants.sql', import.meta.url), 'utf8');
  await owner!.query(script
    .replaceAll(':"tenant_role"', pg.escapeIdentifier(tenant))
    .replaceAll(':"platform_role"', pg.escapeIdentifier(platformName))
    .replaceAll(":'tenant_role'", pg.escapeLiteral(tenant))
    .replaceAll(":'platform_role'", pg.escapeLiteral(platformName))
    .replaceAll(":'tenant_college_id'", pg.escapeLiteral(String(id))));
}

const scope = async (client: pg.Client) => {
  const result = (await client.query('SELECT campus_tenant.college_id() AS college')).rows[0].college;
  return result === null ? null : Number(result);
};
const busIds = async (client: pg.Client) => (await client.query('SELECT id FROM campus_tenant.buses ORDER BY id')).rows.map(row => Number(row.id));
const denied = (client: pg.Client, statement: string, values: unknown[] = []) =>
  expect(client.query(statement, values)).rejects.toMatchObject({ code: '42501' });

async function forgedScope(client: pg.Client, id: number, statement: string, values: unknown[] = []) {
  await client.query('BEGIN');
  try {
    await client.query("SELECT set_config('campusbus.college_id',$1,true)", [String(id)]);
    await denied(client, statement, values);
  } finally {
    await client.query('ROLLBACK');
  }
}

describe('immutable college identity under actual PostgreSQL runtime logins', () => {
  beforeAll(async () => {
    const admin = new pg.Client({ connectionString: maintain.href });
    await admin.connect();
    try {
      await admin.query(`CREATE DATABASE ${pg.escapeIdentifier(database)}`);
      createdDatabase = true;
    } finally {
      await admin.end();
    }
    await migrate(target.href, false, () => undefined);
    owner = new pg.Client({ connectionString: target.href });
    await owner.connect();
    collegeA = Number((await owner.query("SELECT id FROM public.colleges WHERE slug='existing-campus'")).rows[0].id);
    collegeB = Number((await owner.query("INSERT INTO public.colleges(slug,name) VALUES ('binding-test-b','Binding fixture B') RETURNING id")).rows[0].id);
    busA = Number((await owner.query("INSERT INTO public.buses(college_id,code,capacity) VALUES ($1,'BOUND-A',30) RETURNING id", [collegeA])).rows[0].id);
    busB = Number((await owner.query("INSERT INTO public.buses(college_id,code,capacity) VALUES ($1,'BOUND-B',30) RETURNING id", [collegeB])).rows[0].id);
    await owner.query("INSERT INTO public.bus_live(college_id,bus_id) VALUES ($1,$2),($3,$4)", [collegeA,busA,collegeB,busB]);

    ({ name: platformName, client: platform, url: platformUrl } = await makeLogin('platform'));
    ({ name: tenantA, client: a, url: tenantAUrl } = await makeLogin('a'));
    ({ name: tenantB, client: b, url: tenantBUrl } = await makeLogin('b'));
    const unregistered = await makeLogin('unmapped');
    unmapped = unregistered.client;
    await grantTenant(tenantA, collegeA);
    await grantTenant(tenantB, collegeB);
    const u = pg.escapeIdentifier(unregistered.name);
    await owner.query(`GRANT USAGE ON SCHEMA campus_tenant TO ${u}; GRANT EXECUTE ON FUNCTION campus_tenant.college_id() TO ${u};`);
  });

  afterAll(async () => {
    await Promise.allSettled(clients.map(client => client.end()));
    await owner?.end();
    if (!createdDatabase) return;
    const admin = new pg.Client({ connectionString: maintain.href });
    await admin.connect();
    try {
      // Only resources that this invocation actually created are dropped.
      await admin.query(`DROP DATABASE ${pg.escapeIdentifier(database)} WITH (FORCE)`);
      for (const name of createdRoles) await admin.query(`DROP ROLE ${pg.escapeIdentifier(name)}`);
    } finally {
      await admin.end();
    }
  });

  it('binds each login with no mutable setting and isolates scoped reads and writes', async () => {
    expect((await a.query('SELECT session_user AS login')).rows[0].login).toBe(tenantA);
    expect((await b.query('SELECT session_user AS login')).rows[0].login).toBe(tenantB);
    expect(await scope(a)).toBe(collegeA);
    expect(await scope(b)).toBe(collegeB);
    expect(await busIds(a)).toEqual([busA]);
    expect(await busIds(b)).toEqual([busB]);
    expect((await a.query('UPDATE campus_tenant.buses SET capacity=capacity+1 WHERE id=$1 RETURNING id',[busA])).rowCount).toBe(1);
    const before = (await owner!.query('SELECT capacity FROM public.buses WHERE id=$1',[busB])).rows[0].capacity;
    expect((await a.query('UPDATE campus_tenant.buses SET capacity=capacity+1 WHERE id=$1 RETURNING id',[busB])).rowCount).toBe(0);
    await expect(a.query("INSERT INTO campus_tenant.buses(college_id,code,capacity) VALUES ($1,'BOUND-ATTACK',30)", [collegeB])).rejects.toMatchObject({ code: '44000' });
    expect((await owner!.query('SELECT capacity FROM public.buses WHERE id=$1',[busB])).rows[0].capacity).toBe(before);
    expect(await busIds(b)).toEqual([busB]);
  });

  it('rejects forged context from either actual login, including cached live projections', async () => {
    await forgedScope(a,collegeB,'SELECT id FROM campus_tenant.buses');
    await forgedScope(b,collegeA,'SELECT id FROM campus_tenant.buses');
    const projection = 'SELECT (p.payload).bus_id FROM campus_tenant.live_bus_projection_cached_v2($1,NULL,NULL,NULL,NULL,NULL,NULL) p';
    expect((await a.query(projection,[busB])).rows).toEqual([]);
    await forgedScope(a,collegeB,projection,[busB]);
    await forgedScope(b,collegeA,projection,[busA]);
    await a.query("SELECT set_config('campusbus.college_id','',false)");
    expect(await busIds(a)).toEqual([busA]);
    expect(await busIds(b)).toEqual([busB]);
  });

  it('denies base-table access, scope-map manipulation, identity escalation and unauthorized DDL', async () => {
    await denied(a,'SELECT * FROM public.buses');
    await denied(a,'SELECT password_hash FROM campus_tenant.users');
    await denied(a,'SELECT token_hash FROM campus_tenant.sessions');
    await denied(a,'SELECT * FROM campus_authz.runtime_identities');
    await denied(a,'SELECT campus_authz.bind_runtime($1::name,$2,$3::bigint)',[tenantA,'tenant',collegeB]);
    await denied(a,`SET ROLE ${pg.escapeIdentifier(platformName)}`);
    await denied(a,`SET SESSION AUTHORIZATION ${pg.escapeIdentifier(tenantB)}`);
    await denied(a,'CREATE TABLE public.cb_attack(id int)');
    await denied(a,'CREATE TEMP TABLE cb_attack(id int)');
    await denied(a,'ALTER TABLE public.buses ADD COLUMN cb_attack int');
    await denied(a,'DELETE FROM public.schema_migrations WHERE false');
    await denied(unmapped,'SELECT campus_tenant.college_id()');
    expect(await scope(a)).toBe(collegeA);
  });

  it('canonicalizes global fleet hints from actual restricted platform SQL and rejects forged foreign bus pairs', async () => {
    expect(await platformBusProjection(platform,[{collegeId:collegeA,busId:busB}])).toEqual([]);
    expect(await platformBusProjection(platform,[{collegeId:collegeB,busId:busA}])).toEqual([]);
    const accepted = await platformBusProjection(platform,[{collegeId:collegeA,busId:busA},{collegeId:collegeB,busId:busB}]);
    expect(accepted.map(bus=>[bus.busId,bus.busCode])).toEqual([[busA,'BOUND-A'],[busB,'BOUND-B']]);
    await expect(platformBusProjection(a,[{collegeId:collegeB,busId:busB}])).rejects.toMatchObject({code:'42501'});
  });

  it('keeps owner-controlled bindings immutable while preserving authorized platform scope', async () => {
    await owner!.query('SELECT campus_authz.bind_runtime($1::name,$2,$3::bigint)',[tenantA,'tenant',collegeA]);
    await denied(owner!, 'SELECT campus_authz.bind_runtime($1::name,$2,$3::bigint)',[tenantA,'tenant',collegeB]);
    expect(await scope(a)).toBe(collegeA);
    expect(await scope(platform)).toBeNull();
    await platform.query('BEGIN');
    try {
      await platform.query("SELECT set_config('campusbus.college_id',$1,true)",[String(collegeB)]);
      expect(await scope(platform)).toBe(collegeB);
      expect(await busIds(platform)).toEqual([busB]);
    } finally {
      await platform.query('ROLLBACK');
    }
    expect(await scope(platform)).toBeNull();
    await denied(platform, 'SELECT * FROM campus_authz.runtime_identities');
  });


  it('attests actual multi-college runtime logins at startup and rejects missing or swapped mappings', async () => {
    const config = {
      env: 'production' as const, databaseUrl: platformUrl,
      databasePoolMax: 4, databaseSsl: false
    };
    const runtime = await openRuntimePools({ ...config,
      tenantDatabaseUrls: { [String(collegeA)]: tenantAUrl, [String(collegeB)]: tenantBUrl }
    });
    try {
      const aDb = collegeDb(runtime.db, collegeA);
      const bDb = collegeDb(runtime.db, collegeB);
      expect(isLoginBoundCollegeDb(aDb, collegeA)).toBe(true);
      expect(isLoginBoundCollegeDb(aDb, collegeB)).toBe(false);
      expect(isLoginBoundCollegeDb(runtime.db, collegeA)).toBe(false);
      expect((await aDb.query('SELECT id FROM buses ORDER BY id')).rows.map(row => row.id)).toEqual([busA]);
      expect((await bDb.query('SELECT id FROM buses ORDER BY id')).rows.map(row => row.id)).toEqual([busB]);
      expect(() => collegeDb(aDb, collegeB)).toThrow(/Cannot change college scope/);
    } finally {
      await runtime.close();
    }
    await expect(openRuntimePools({ ...config, tenantDatabaseUrls: { [String(collegeA)]: tenantAUrl } }))
      .rejects.toThrow(/no authorized tenant database login/);
    await expect(openRuntimePools({ ...config,
      tenantDatabaseUrls: { [String(collegeA)]: tenantBUrl, [String(collegeB)]: tenantAUrl }
    })).rejects.toThrow(/does not match authenticated database login binding/);
  });

  it('opens a standalone tenant worker with only its immutable login and rejects platform or mismatched logins', async () => {
    const opts = { databaseSsl: false, databasePoolMax: 1 };
    const runtime = await openBoundTenantRuntime({ ...opts, databaseUrl: tenantAUrl }, collegeA);
    try {
      expect(isLoginBoundCollegeDb(runtime.db, collegeA)).toBe(true);
      expect((await runtime.db.query('SELECT session_user AS login')).rows[0].login).toBe(tenantA);
      expect((await runtime.db.query('SELECT id FROM buses ORDER BY id')).rows.map(row => row.id)).toEqual([busA]);
      expect(() => collegeDb(runtime.db, collegeB)).toThrow(/Cannot change college scope/);
      await expect(runtime.db.query('SELECT * FROM public.buses')).rejects.toMatchObject({ code: '42501' });
      await expect(runtime.db.query('CREATE TEMP TABLE buses(id bigint)')).rejects.toMatchObject({ code: '42501' });
    } finally {
      await runtime.close();
    }
    await expect(openBoundTenantRuntime({ ...opts, databaseUrl: tenantAUrl }, collegeB))
      .rejects.toThrow(/does not match authenticated database login binding/);
    await expect(openBoundTenantRuntime({ ...opts, databaseUrl: platformUrl }, collegeA))
      .rejects.toThrow(/Unsafe or incomplete runtime database grants/);
  });


  it('isolated tenant HTTP constructor accepts real signed-in same-college sessions and rejects foreign and platform scope', async () => {
    const opts = { databaseSsl: false, databasePoolMax: 1 };
    const password = randomBytes(20).toString('hex');
    const passwordHash = await hashPassword(password);
    const emailA = 'bound-student-a@example.test';
    const emailB = 'bound-student-b@example.test';
    const adminEmail = 'bound-admin@example.test';
    const students = await owner!.query<{ id: string }>(
      "INSERT INTO public.users(college_id,email,full_name,role,password_hash) VALUES ($1,$2,'Bound A','student',$3),($4,$5,'Bound B','student',$3),($1,$6,'Bound admin','admin',$3) RETURNING id",
      [collegeA,emailA,passwordHash,collegeB,emailB,adminEmail]
    );
    const adminId = Number(students.rows[2]!.id);
    const platformRuntime = await openPlatformRuntime({ ...opts, databaseUrl: platformUrl });
    const tenantRuntime = await openBoundTenantRuntime({ ...opts, databaseUrl: tenantAUrl }, collegeA);
    const hub: LiveHub = {
      publishOperation() {}, publishBus() {}, invalidateStudentFleet() {}, notifyUser() {},
      releaseDriverRoute() {}, publishChat() {}, disconnectUser() {}, disconnectSession() {}, async close() {}
    };
    const authApp = createApp({ config: loadConfig({ NODE_ENV:'test', DATABASE_URL:platformUrl }), db: platformRuntime.db, hub });
    let forwarded = 0;
    const tenantApp = createIsolatedTenantApp({
      config: loadConfig({ NODE_ENV:'test', DATABASE_URL:tenantAUrl }), db: tenantRuntime.db, hub,
      tenant: { collegeId: collegeA, resolveSession: token => findSession(platformRuntime.db, token),
        readiness: async () => undefined,
        broker: (_req,res) => { forwarded++; res.status(204).end(); } }
    });
    const authServer = createServer(authApp);
    const tenantServer = createServer(tenantApp);
    try {
      await Promise.all([authServer, tenantServer].map(server => new Promise<void>(resolve => server.listen(0,'127.0.0.1',resolve))));
      const authOrigin = 'http://127.0.0.1:' + (authServer.address() as AddressInfo).port;
      const tenantOrigin = 'http://127.0.0.1:' + (tenantServer.address() as AddressInfo).port;
      async function login(email: string) {
        const res = await fetch(authOrigin + '/api/auth/login', {
          method:'POST', headers:{ 'Content-Type':'application/json' },
          body:JSON.stringify({ email, password, role:'student' })
        });
        expect(res.status).toBe(200);
        const cookie = res.headers.get('set-cookie')?.split(';')[0];
        expect(cookie).toMatch(/^cb_session=/);
        return cookie!;
      }
      const cookieA = await login(emailA);
      const cookieB = await login(emailB);
      const campusA = await fetch(tenantOrigin + '/api/campus', { headers: {Cookie:cookieA} });
      expect(campusA.status).toBe(200);
      const expected = await owner!.query('SELECT name FROM public.colleges WHERE id=$1',[collegeA]);
      expect((await campusA.json()).campus.name).toBe(expected.rows[0].name);
      const campusB = await fetch(tenantOrigin + '/api/campus', { headers: {Cookie:cookieB} });
      expect(campusB.status).toBe(403);
      expect((await campusB.json()).error.code).toBe('FORBIDDEN_SCOPE');

      // This synthetic scope fixture only tests rejection of a platform session.
      // MFA issuance itself is covered by the independent full auth suite.
      const platformSession = await createPlatformSession(platformRuntime.db,adminId,new Date());
      const deniedPlatform = await fetch(tenantOrigin + '/api/campus', {
        headers:{Cookie:SESSION_COOKIE + '=' + platformSession.token}
      });
      expect(deniedPlatform.status).toBe(403);
      expect((await deniedPlatform.json()).error.code).toBe('FORBIDDEN_SCOPE');
      expect((await fetch(tenantOrigin + '/api/super-admin/colleges', { headers: {Cookie:cookieA} })).status).toBe(404);
      expect((await fetch(tenantOrigin + '/api/auth/me', { headers:{Cookie:cookieA} })).status).toBe(204);
      expect(forwarded).toBe(1);
    } finally {
      await Promise.all([authServer,tenantServer].map(server => new Promise<void>(resolve => server.close(() => resolve()))));
      await Promise.all([platformRuntime.close(), tenantRuntime.close()]);
    }
  });
  it('stages new institutions suspended and only activates after owner-provisioned exact worker identity', async () => {
    const passwordHash=await hashPassword(randomBytes(20).toString('hex'));
    const {rows:[operator]}=await owner!.query<{id:string}>(
      "INSERT INTO public.users(college_id,email,full_name,role,password_hash) VALUES ($1,'bound-operator@example.test','Operator','admin',$2) RETURNING id",
      [collegeA,passwordHash]);
    await owner!.query('INSERT INTO public.platform_admins(user_id) VALUES ($1)',[operator!.id]);
    const platformRuntime=await openPlatformRuntime({databaseUrl:platformUrl,databaseSsl:false,databasePoolMax:2});
    const hub:LiveHub={
      publishOperation(){},publishBus(){},invalidateStudentFleet(){},notifyUser(){},
      releaseDriverRoute(){},publishChat(){},disconnectUser(){},disconnectSession(){},async close(){}
    };
    const config=loadConfig({NODE_ENV:'test',DATABASE_URL:platformUrl});
    const session=await createPlatformSession(platformRuntime.db,Number(operator!.id),new Date());
    const headers={Cookie:SESSION_COOKIE+'='+session.token,'X-CSRF-Token':session.csrfToken,'Content-Type':'application/json'};
    const listen=async(bindings:ReadonlySet<number>)=>{
      const app=createIsolatedPlatformApp({config,db:platformRuntime.db,hub,runtimeCollegeBindings:bindings});
      const server=createServer(app);
      await new Promise<void>(resolve=>server.listen(0,'127.0.0.1',resolve));
      return {server,base:'http://127.0.0.1:'+(server.address() as AddressInfo).port};
    };
    const oldIds=new Set([collegeA,collegeB]);
    const first=await listen(oldIds);
    let second:Awaited<ReturnType<typeof listen>>|undefined;
    let bound:Awaited<ReturnType<typeof openBoundTenantRuntime>>|undefined;
    try {
      const created=await fetch(first.base+'/api/super-admin/colleges',{method:'POST',headers,
        body:JSON.stringify({slug:'binding-staged',name:'Binding staged fixture'})});
      expect(created.status).toBe(201);
      const createResult=await created.json();
      expect(createResult.college).toMatchObject({status:'suspended',statusReason:TENANT_PROVISIONING_REASON,runtimeProvisioned:false});
      const id=Number(createResult.college.id);
      const colleges=async()=> (await owner!.query<{id:number;status:string}>('SELECT id,status FROM public.colleges ORDER BY id')).rows;
      assertCollegeRuntimeBindings(await colleges(),oldIds); // staged college does not break boot
      expect(()=>assertCollegeRuntimeBindings([{id:collegeA,status:'active'},{id:collegeB,status:'active'}],new Set([collegeA,collegeB,id]))).toThrow(/Incomplete/);
      const deniedActivation=await fetch(first.base+`/api/super-admin/colleges/${id}/lifecycle`,{method:'POST',headers,body:JSON.stringify({action:'reactivate'})});
      expect(deniedActivation.status).toBe(409);
      expect((await deniedActivation.json()).error.code).toBe('COLLEGE_RUNTIME_PROVISIONING_REQUIRED');
      const staged=await owner!.query('SELECT status,public_student_enrollment,status_reason FROM public.colleges WHERE id=$1',[id]);
      expect(staged.rows[0]).toMatchObject({status:'suspended',public_student_enrollment:false,status_reason:TENANT_PROVISIONING_REASON});
      const enrollment=await fetch(first.base+`/api/super-admin/colleges/${id}/public-enrollment`,{method:'PUT',headers,body:JSON.stringify({enabled:true})});
      expect(enrollment.status).toBe(409);
      const detail=await fetch(first.base+`/api/super-admin/colleges/${id}`,{headers});
      expect((await detail.json()).college.runtimeProvisioned).toBe(false);

      // Only the fixture owner may bind a new login. The app still refuses
      // activation until a freshly deployed immutable map includes the worker.
      const stagedLogin=await makeLogin('staged');
      await grantTenant(stagedLogin.name,id);
      bound=await openBoundTenantRuntime({databaseUrl:stagedLogin.url,databaseSsl:false,databasePoolMax:1},id);
      expect(isLoginBoundCollegeDb(bound.db,id)).toBe(true);
      const complete=new Set([...oldIds,id]);
      assertCollegeRuntimeBindings(await colleges(),complete);
      const stillDenied=await fetch(first.base+`/api/super-admin/colleges/${id}/lifecycle`,{method:'POST',headers,body:JSON.stringify({action:'reactivate'})});
      expect(stillDenied.status).toBe(409);
      second=await listen(complete);
      const boundDetail=await fetch(second.base+`/api/super-admin/colleges/${id}`,{headers});
      expect((await boundDetail.json()).college).toMatchObject({status:'suspended',runtimeProvisioned:true});
      const activation=await fetch(second.base+`/api/super-admin/colleges/${id}/lifecycle`,{method:'POST',headers,body:JSON.stringify({action:'reactivate'})});
      expect(activation.status).toBe(200);
      expect((await activation.json()).college).toMatchObject({status:'active',statusReason:null,runtimeProvisioned:true,publicStudentEnrollment:false});
      const current=await colleges();
      expect(()=>assertCollegeRuntimeBindings(current,oldIds)).toThrow(/Incomplete/);
      assertCollegeRuntimeBindings(current,complete);
      expect(current.find(c=>c.id===collegeA)?.status).toBe('active');
      expect(current.find(c=>c.id===collegeB)?.status).toBe('active');
    }finally{
      await Promise.all([first,second].filter(item=>item!==undefined).map(item=>new Promise<void>(resolve=>item!.server.close(()=>resolve()))));
      await bound?.close();
      await platformRuntime.close();
    }
  });

});
