import { z } from 'zod';
import type { FreshnessThresholds } from '@campusbus/shared';
import { isLoginBoundCollegeDb, type Db } from '../db.js';
import { platformBusProjection } from '../services/live.js';
import { localRealtimeAuthority } from './localRealtimeAuthority.js';
import type { SocketData } from './hubCore.js';
import { fixedServer, ticket, list, projectionKeys, route, chat, fleet } from './runtimeSocket.js';

/** Platform process: fixed ticket consume, current session revalidation and global fleet reads. */
export function createRuntimeSocketAuthorityBroker(secret:string, db:Db, origins:readonly string[], thresholds?:FreshnessThresholds) {
  const a=localRealtimeAuthority(db,thresholds);
  return fixedServer(secret,new Set(['/v1/ticket','/v1/platform-valid','/v1/college-valid','/v1/platform-fleet','/v1/platform-live']),async(path,payload)=>{
    switch(path){
      case '/v1/ticket': {const p=ticket.parse(payload);if(!origins.includes(p.origin))return null;return await a.consume(p.ticket,p.origin);}
      case '/v1/platform-valid':return [...await a.validPlatform(list.parse(payload))];
      case '/v1/college-valid':return await a.validCollege(list.parse(payload));
      case '/v1/platform-fleet':z.strictObject({}).parse(payload);return await a.platformFleetSnapshot();
      case '/v1/platform-live':return await platformBusProjection(db,projectionKeys.parse(payload),thresholds);
      default:throw new Error('Invalid capability');
    }
  });
}

/** College process gets one immutable database login, only its own route/fleet/chat operations. */
export function createRuntimeTenantSocketBroker(secret:string,db:Db,collegeId:number,thresholds?:FreshnessThresholds) {
  if(!isLoginBoundCollegeDb(db,collegeId))throw new Error('Socket worker needs login-bound college database');
  const a=localRealtimeAuthority(db,thresholds);
  const bound=(me:SocketData)=>{if(me.scope!=='college'||me.collegeId!==collegeId||me.expiresAt<=Date.now())throw new Error('Socket scope denied');return me;};
  return fixedServer(secret,new Set(['/v1/route-authorize','/v1/route-snapshot','/v1/chat-authorize','/v1/fleet']),async(path,payload)=>{
    switch(path){
      case '/v1/route-authorize':{const p=route.parse(payload);return await a.authorizeRoute(bound(p.me),p.routeId);}
      case '/v1/route-snapshot':{const p=route.parse(payload);const me=bound(p.me);if(!await a.authorizeRoute(me,p.routeId))return null;return await a.routeSnapshot(me,p.routeId);}
      case '/v1/chat-authorize':{const p=chat.parse(payload);const me=bound(p.me);return me.role==='student'&&await a.authorizeChat(me,p.tripId);}
      case '/v1/fleet':{const p=fleet.parse(payload);const me=bound(p.me);if(me.role!=='admin')throw new Error('Fleet scope denied');return await a.fleetSnapshot(me);}
      default:throw new Error('Invalid capability');
    }
  });
}
