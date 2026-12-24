// Synthetic accounts, stops and loopback-only upstream. No network requests to real map providers.
import { randomBytes } from 'node:crypto';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { beforeAll, afterAll, describe, expect, it } from 'vitest';
import { createPool } from '../src/db.js';
import { loadConfig } from '../src/config.js';
import { migrate } from '../src/cli/migrate.js';
import { hashPassword } from '../src/lib/passwords.js';
import { attachRealtime, type LiveHub } from '../src/realtime/hub.js';
import { createApp } from '../src/app.js';

const dbUrl = process.env.TEST_DATABASE_URL ?? 'postgres://postgres:postgres@127.0.0.1:5432/campusbus_test';
const origin = 'http://localhost:5173';
const password = randomBytes(20).toString('hex');
const api = createServer();
const searches: string[] = [];
const upstream = createServer((req, res) => {
  searches.push(req.url!);
  res.setHeader('content-type', 'application/json');
  res.end(JSON.stringify(req.url!.startsWith('/search?') ? [{ display_name: 'Fixture A', lat: '10', lon: '20' }] :
    { code: 'Ok', routes: [{ distance: 1000, duration: 45, geometry: { type: 'LineString', coordinates: [[20,10],[21,11],[24,12]] } }] }));
});
const stops = [
  { position: 0, name: 'Synthetic A', lat: 10, lng: 20 },
  { position: 1, name: 'Synthetic B', lat: 12, lng: 24 },
  { position: 2, name: 'Synthetic C', lat: 14, lng: 26 }
];
let base: string;
let db: ReturnType<typeof createPool>;
let hub: LiveHub;
let admin: Session, otherAdmin: Session, student: Session, secondStudentId: number;
type Session = { id: number; cookie: string; csrf: string };
async function listen(server: Server) {
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  return `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
}
async function request(method: string, path: string, body?: unknown, session?: Partial<Session>) {
  const r = await fetch(base + path, { method, headers: { origin, 'content-type': 'application/json',
    ...(session?.cookie ? { cookie: session.cookie } : {}), ...(session?.csrf ? { 'x-csrf-token': session.csrf } : {}) },
  body: body === undefined ? undefined : JSON.stringify(body) });
  return { status: r.status, body: await r.json(), cookie: r.headers.get('set-cookie')?.split(';')[0] };
}
async function login(email: string, role: string): Promise<Session> {
  const r = await request('POST', '/api/auth/login', { email, role, password });
  expect(r.status).toBe(200);
  return { id: r.body.user.id, csrf: r.body.csrfToken, cookie: r.cookie! };
}
beforeAll(async () => {
  const u = new URL(dbUrl);
  if (!['127.0.0.1','localhost','[::1]'].includes(u.hostname) || !/test/i.test(u.pathname))
    throw new Error('Use a dedicated local test database for route builder integration tests.');
  const providerOrigin = await listen(upstream);
  const config = loadConfig({ NODE_ENV: 'test', DATABASE_URL: dbUrl, APP_ORIGINS: origin,
    ROUTE_BUILDER_GEOCODER_ORIGIN: providerOrigin, ROUTE_BUILDER_ROUTER_ORIGIN: providerOrigin });
  db = createPool(config);
  await db.query('DROP SCHEMA IF EXISTS campus_authz CASCADE; DROP SCHEMA IF EXISTS campus_tenant CASCADE; DROP SCHEMA public CASCADE; CREATE SCHEMA public;');
  await migrate(dbUrl, false, () => undefined);
  hub = attachRealtime(api, { db, allowedOrigins: [origin] });
  api.on('request', createApp({ config, db, hub }));
  base = await listen(api);
  const hash = await hashPassword(password);
  const college = (await db.query("INSERT INTO colleges (slug, name) VALUES ('map-beta', 'Fixture B') RETURNING id")).rows[0]!.id;
  await db.query(`INSERT INTO users(email,full_name,role,password_hash) VALUES
    ('route-admin@example.test','Alpha','admin',$1), ('route-student@example.test','Student','student',$1)`, [hash]);
  secondStudentId = (await db.query("INSERT INTO users(email,full_name,role,password_hash) VALUES ('route-student2@example.test','Student2','student',$1) RETURNING id", [hash])).rows[0]!.id;
  await db.query("INSERT INTO users(email,full_name,role,password_hash,college_id) VALUES ('route-admin2@example.test','Beta','admin',$1,$2)", [hash, college]);
  admin = await login('route-admin@example.test','admin');
  otherAdmin = await login('route-admin2@example.test','admin');
  student = await login('route-student@example.test','student');
});
afterAll(async () => {
  await hub?.close();
  if (api.listening) await new Promise<void>((resolve) => api.close(() => resolve()));
  if (upstream.listening) await new Promise<void>((resolve) => upstream.close(() => resolve()));
  await db?.end();
});

describe('college admin route builder', () => {
  it('authorizes both provider operations before sending anything and requires a session CSRF token', async () => {
    const before = searches.length;
    for (const [path, body] of [['geocode',{ query:'Synthetic address' }],['preview',{ stops }]] as const) {
      const uri = '/api/admin/route-builder/' + path;
      expect((await request('POST',uri,body)).status).toBe(401);
      expect((await request('POST',uri,body,student)).status).toBe(403);
      expect((await request('POST',uri,body,{cookie:admin.cookie})).status).toBe(403);
    }
    expect(searches).toHaveLength(before);
    const search = await request('POST','/api/admin/route-builder/geocode',{ query:'Synthetic address' },admin);
    expect(search).toMatchObject({ status:200, body:{ matches:[{ label:'Fixture A', lat:10, lng:20 }] } });
    const cached = await request('POST','/api/admin/route-builder/geocode',{ query:'Synthetic address' },admin);
    expect(cached).toMatchObject({ status:200, body:search.body });
    expect(searches).toHaveLength(before + 1);
    const road = await request('POST','/api/admin/route-builder/preview',{ stops:stops.slice(0,2).reverse() },admin);
    expect(road).toMatchObject({ status:200, body:{ geometry:[{ lat:10,lng:20 },{ lat:11,lng:21 },{ lat:12,lng:24 }], distanceM:1000,durationS:45 } });
    expect(searches).toHaveLength(before + 2);
  });

  it('persists a named route and ordered stops, generates unique codes and scopes reads and audit; no assignment is invented', async () => {
    const create = () => request('POST','/api/admin/routes',{ name:'Fixture outbound', stops:[...stops].reverse() },admin);
    const a = await create(), b = await create();
    expect(a.status).toBe(201);
    expect(b.status).toBe(201);
    const route = a.body.route;
    expect(route.code).toMatch(/^R-[A-F0-9]{20}$/);
    expect(route.code).not.toBe(b.body.route.code);
    expect(route.stops).toMatchObject(stops);
    expect((await request('GET',`/api/admin/routes/${route.id}`,undefined,admin)).body.route).toEqual(route);
    expect((await request('GET',`/api/admin/routes/${route.id}`,undefined,otherAdmin)).status).toBe(404);
    expect((await db.query('SELECT id FROM assignments WHERE route_id=$1',[route.id])).rowCount).toBe(0);
    expect((await db.query("SELECT actor_id FROM audit_events WHERE action='route.created' AND entity_id=$1",[String(route.id)])).rows).toEqual([{ actor_id:admin.id }]);
    const legacy = { name:'Legacy fixture', code:'FIXTURE' };
    expect((await request('POST','/api/admin/routes',legacy,admin))).toMatchObject({ status:201, body:{ route:{...legacy,stops:[]} } });
    expect((await request('POST','/api/admin/routes',legacy,admin)).status).toBe(409);
    expect((await request('POST','/api/admin/routes',legacy,otherAdmin)).status).toBe(201);
  });

  it('rolls route, stops and audit back together on a database failure', async () => {
    const count = async () => (await db.query("SELECT (SELECT count(*) FROM stops)::int AS stops,(SELECT count(*) FROM routes)::int AS routes,(SELECT count(*) FROM audit_events WHERE action='route.created')::int AS audit")).rows[0];
    const before = await count();
    await db.query("ALTER TABLE audit_events ADD CONSTRAINT fixture_fail_route_audit CHECK (action <> 'route.created') NOT VALID");
    try {
      expect((await request('POST','/api/admin/routes',{name:'Rollback',stops},admin)).status).toBeGreaterThanOrEqual(400);
      expect(await count()).toEqual(before);
    } finally { await db.query('ALTER TABLE audit_events DROP CONSTRAINT fixture_fail_route_audit'); }
  });

  it('preserves retained IDs and boarding preferences on reorder, renaming and coordinate edits; clears only a removed stop', async () => {
    const created = await request('POST','/api/admin/routes',{name:'Reorder', stops},admin);
    const r = created.body.route;
    const [a,b,c] = r.stops;
    await db.query('INSERT INTO boarding_preferences(user_id,route_id,stop_id) VALUES ($1,$2,$3),($4,$2,$5)',[student.id,r.id,a.id,secondStudentId,b.id]);
    const editor = { stops:[{...c,position:0},{...a,position:1,name:'Moved A',lat:10.2},{...stops[2],name:'Replacement C',lat:10.4}] };
    const edit = await request('PUT',`/api/admin/routes/${r.id}/stops`,editor,admin);
    expect(edit.status).toBe(200);
    expect(edit.body.route.stops).toMatchObject([{id:c.id,position:0},{id:a.id,position:1,name:'Moved A',lat:10.2},{position:2,name:'Replacement C'}]);
    expect((await db.query('SELECT user_id,stop_id FROM boarding_preferences WHERE user_id=ANY($1::bigint[]) ORDER BY user_id',[[student.id,secondStudentId]])).rows)
      .toEqual([{user_id:student.id,stop_id:a.id},{user_id:secondStudentId,stop_id:null}]);
    const next = edit.body.route.stops;
    const legacy = next.map(({ name,lat,lng }: { name:string;lat:number;lng:number }, i:number) => ({name,lat,lng,position:2-i}));
    const reordered = await request('PUT',`/api/admin/routes/${r.id}/stops`,{stops:legacy},admin);
    expect(reordered.status).toBe(200);
    expect(reordered.body.route.stops.map((s: {id:number}) => s.id)).toEqual([...next].reverse().map((s: {id:number}) => s.id));
    const invalid = await request('PUT',`/api/admin/routes/${r.id}/stops`,{stops:[{...a,position:0},{...a,position:1}]},admin);
    expect(invalid).toMatchObject({ status:400, body:{error:{ code:'INVALID_STOP_ID' } } });
    const other = await request('POST','/api/admin/routes',{ name:'Independent fixture', stops },otherAdmin);
    const wrongList = [{...a,position:0},{...b,id:other.body.route.stops[0].id,position:1}];
    const nonMember = await request('PUT',`/api/admin/routes/${r.id}/stops`,{stops:wrongList},admin);
    expect(nonMember).toMatchObject({ status:400, body:{error:{ code:'INVALID_STOP_ID' } } });
    expect((await request('GET',`/api/admin/routes/${r.id}`,undefined,admin)).body.route).toEqual(reordered.body.route);
  });

  it('shares the provider budget across endpoints, independently for each signed-in admin', async () => {
    const before = searches.length;
    for (let i=0;i<20;i++) {
      const useGeo = i%2===0;
      // Start with the first college's already-cached query: the second college
      // must make its own request. Subsequent searches exercise uncached traffic.
      const query = i === 0 ? 'Synthetic address' : `Synthetic address ${i}`;
      expect((await request('POST','/api/admin/route-builder/'+(useGeo ? 'geocode':'preview'),useGeo ? {query}:{stops},otherAdmin)).status).toBe(200);
    }
    expect((await request('POST','/api/admin/route-builder/geocode',{query:'Over limit'},otherAdmin)).status).toBe(429);
    expect(searches).toHaveLength(before+20);
    expect((await request('POST','/api/admin/route-builder/geocode',{query:'Other administrator'},admin)).status).toBe(200);
  });
});
