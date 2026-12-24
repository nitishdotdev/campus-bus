import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { randomBytes } from 'node:crypto';
import type { AddressInfo } from 'node:net';
import { createRuntimeAuthBroker, runtimeAuthBrokerClient } from '../src/runtimeAuthBroker.js';
import type { SessionRecord } from '../src/lib/sessions.js';

const key = () => randomBytes(32).toString('hex');
const gateway = key(), tenantA = key(), tenantB = key();
const tokenA = key(), tokenB = key(), platform = key();
const activity: Array<{ id: number; feature: string }> = [];
const sessions = new Map<string, SessionRecord>();
const make = (userId: number, collegeId: number, scope: SessionRecord['scope'], role: SessionRecord['role']): SessionRecord => ({
  userId, collegeId, scope, role, email: `${userId}@example.test`, fullName: 'Synthetic', userStatus: 'active',
  collegeStatus: 'active', mustChangePassword: false, platformGranted: scope === 'platform',
  reauthenticatedAt: null, lastActiveAt: new Date(), absoluteExpiresAt: null, tokenHash: key(), csrfToken: key()
});
sessions.set(tokenA, make(1, 1, 'college', 'student'));
sessions.set(tokenB, make(2, 2, 'college', 'driver'));
sessions.set(platform, make(3, 1, 'platform', 'admin'));
const server = createRuntimeAuthBroker({ gatewaySecret: gateway, tenantSecrets: new Map([[1, tenantA],[2, tenantB]]),
  findSession: async token => sessions.get(token) ?? null,
  observeActivity: async (actor, feature) => { activity.push({id: actor.id, feature}); } });
let port: number;
beforeAll(async () => { await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve)); port = (server.address() as AddressInfo).port; });
afterAll(async () => { await new Promise<void>(resolve => server.close(() => resolve())); });

describe('fixed runtime auth broker protocol', () => {
  it('exposes only scope/college to the independently authenticated gateway', async () => {
    expect(await runtimeAuthBrokerClient(port,gateway).route(tokenA)).toEqual({scope:'college',collegeId:1});
    expect(await runtimeAuthBrokerClient(port,gateway).route(platform)).toEqual({scope:'platform',collegeId:1});
    await expect(runtimeAuthBrokerClient(port,gateway).session(tokenA)).rejects.toThrow('refused');
    await expect(runtimeAuthBrokerClient(port,tenantA).route(tokenA)).rejects.toThrow('refused');
  });
  it('returns only the immutable worker college’s real session claims', async () => {
    const a = runtimeAuthBrokerClient(port,tenantA);
    expect(await a.session(tokenA)).toEqual(sessions.get(tokenA));
    for (const foreign of [tokenB,platform,key()]) expect(await a.session(foreign)).toBeNull();
    expect(await runtimeAuthBrokerClient(port,tenantB).session(tokenA)).toBeNull();
  });
  it('denies forged activity role and foreign claims before executing a fixed capability', async () => {
    const a = runtimeAuthBrokerClient(port,tenantA);
    await a.observeActivity(tokenA,'route_saved');
    await expect(a.observeActivity(tokenA,'production_trip_started')).rejects.toThrow('refused');
    await a.observeActivity(tokenB,'production_trip_started');
    expect(activity).toEqual([{id:1,feature:'route_saved'}]);
  });
  it('does not expose arbitrary SQL, caller college, or a shared credential', async () => {
    const req = (path:string, payload:unknown) => fetch(`http://127.0.0.1:${port}${path}`,{method:'POST',headers:{authorization:`Bearer ${tenantA}`,'content-type':'application/json'},body:JSON.stringify(payload)});
    expect((await req('/v1/sql',{sql:'SELECT 1'})).status).toBe(403);
    expect((await req('/v1/session',{token:tokenA,collegeId:2})).status).toBe(400);
    expect(()=>createRuntimeAuthBroker({gatewaySecret:gateway,tenantSecrets:new Map([[1,gateway]]),findSession:async()=>null,observeActivity:()=>undefined})).toThrow('unique');
  });
});
