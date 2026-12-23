/** Legacy/local API compatibility. Production gateway imports hubCore directly. */
import type { Server as HttpServer } from 'node:http';
import type pg from 'pg';
import type { FreshnessThresholds } from '@campusbus/shared';
import type { Db } from '../db.js';
import { localRealtimeAuthority } from './localRealtimeAuthority.js';
import { attachRealtimeWithAuthority, type LiveHub, type RealtimeAuthority, type ListenerHandle } from './hubCore.js';
export { localRealtimeAuthority };
export type { LiveHub, RealtimeAuthority, ListenerHandle, SocketData, OperationChange } from './hubCore.js';

export function attachRealtime(httpServer:HttpServer,deps:{
  db?:Db & Pick<pg.Pool,'connect'>;
  authority?:RealtimeAuthority;
  allowedOrigins:string[];
  thresholds?:FreshnessThresholds;
  listener?:()=>Promise<ListenerHandle>;
}):LiveHub {
  if(!deps.authority&&!deps.db)throw new Error('Missing realtime authority');
  const authority=deps.authority??localRealtimeAuthority(deps.db!,deps.thresholds);
  const listener=deps.listener??(deps.db?async()=>{
    const pooled=await deps.db!.connect();
    return {client:pooled,close:()=>pooled.release(true)};
  }:undefined);
  return attachRealtimeWithAuthority(httpServer,{authority,allowedOrigins:deps.allowedOrigins,thresholds:deps.thresholds,listener});
}
