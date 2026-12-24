// Linux, Node 22, compiled backend. Run this same file against two separately
// built roots to compare commits. Only uses randomly named local databases.
// TEST_DATABASE_URL=... node scripts/bench-eta.mjs [path-to-built-repo]
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { once } from 'node:events';
import { readFileSync, readdirSync, realpathSync } from 'node:fs';
import net from 'node:net';
import path from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { pathToFileURL } from 'node:url';
import pg from 'pg';
import { io } from 'socket.io-client';

const root = path.resolve(process.argv[2] ?? '.');
const backend = file => import(pathToFileURL(path.join(root, 'server/dist', file)));
const { migrate } = await backend('cli/migrate.js');
const { openBoundTenantRuntime } = await backend('db.js');
const { getBusLive, studentFleetRows, fleetSetupSummary } = await backend('services/live.js');
const { createSession, SESSION_COOKIE } = await backend('lib/sessions.js');
const host = '127.0.0.1';
const url = new URL(process.env.TEST_DATABASE_URL);
assert(['localhost', host].includes(url.hostname) && !url.search && !url.hash && /^postgres(ql)?:$/.test(url.protocol));
url.hostname = host;
url.pathname = '/postgres';
const admin = new pg.Client({ connectionString: url.href });
const database = 'campusbus_bench_' + randomBytes(8).toString('hex');
url.pathname = '/' + database;

async function seed(db) {
  // Production source is required to exercise history eligibility. Everything
  // here is synthetic and confined to a new local disposable database.
  await db.query(`
    INSERT INTO users(email,full_name,role,password_hash) VALUES
      ('driver@bench.test','Test Driver','driver','unused'), ('student@bench.test','Test Student','student','unused');
    INSERT INTO buses(code,capacity) VALUES ('B1',40);
    INSERT INTO routes(code,name) VALUES ('R1','Test route');
    INSERT INTO stops(route_id,position,name,lat,lng)
      SELECT 1,n,'Stop '||n,28.6+n*0.001,77.4 FROM generate_series(0,199) n;
    INSERT INTO assignments(driver_id,bus_id,route_id) VALUES (1,1,1);
    INSERT INTO trips(assignment_id,driver_id,bus_id,route_id,source,status,next_stop_index)
      VALUES (1,1,1,1,'production','active',1);
    INSERT INTO trips(assignment_id,driver_id,bus_id,route_id,source,status,next_stop_index,started_at,ended_at,end_reason,all_stops_confirmed)
      SELECT 1,1,1,1,'production','ended',200,now()-d*interval '1 day'-interval '200 minutes',
             now()-d*interval '1 day','completed',true FROM generate_series(1,13) d;
    INSERT INTO trip_stop_arrivals(trip_id,route_id,position,stop_id,arrived_at,previous_stop_id,segment_seconds,previous_dwell_seconds)
      SELECT t.id,1,s.position,s.id,t.started_at+s.position*interval '1 minute',prior.id,
        CASE WHEN prior.id IS NOT NULL THEN 60 END, CASE WHEN prior.id IS NOT NULL THEN 5 END
        FROM trips t CROSS JOIN stops s LEFT JOIN stops prior ON prior.position=s.position-1 WHERE t.status='ended';
    INSERT INTO bus_live(bus_id,route_id,trip_id,trip_active,source,lat,lng,accuracy_m,speed_mps,recorded_at,received_at,next_stop_index)
      VALUES (1,1,1,true,'production',28.6,77.4,5,6,date_trunc('second',now()),date_trunc('second',now()),1);
    INSERT INTO telemetry_samples(trip_id,seq,lat,lng,speed_mps,accuracy_m,recorded_at,source)
      SELECT trip_id,1,lat,lng,speed_mps,accuracy_m,recorded_at,'production' FROM bus_live;
    ANALYZE;
  `);
}

async function listen(server) {
  server.listen(0, host);
  await once(server, 'listening');
  return server.address().port;
}

async function benchmark() {
  let bytes = 0;
  const proxy = net.createServer(client => {
    const postgres = net.connect(Number(url.port || 5432), host);
    for (const [source, target] of [[client, postgres], [postgres, client]]) {
      source.setNoDelay(true);
      source.on('error', () => target.destroy());
      source.on('data', data => { bytes += data.length; });
      source.pipe(target);
    }
  });
  const proxied = new URL(url);
  proxied.port = String(await listen(proxy));
  const pool = new pg.Pool({ connectionString: proxied.href, max: 1 });
  const scoped = new URL(tenantURL);
  scoped.port = proxied.port;
  let tenantRuntime;
  let tenant;
  const result = {};
  async function measure(name, n, operation, prepare) {
    const times = [];
    let total = 0;
    for (let i = 0; i < n; i++) {
      if (prepare) await prepare();
      const before = bytes;
      const start = performance.now();
      await operation(i);
      times.push(performance.now() - start);
      total += bytes-before;
    }
    times.sort((a,b) => a-b);
    const quantile = q => +times[Math.ceil(q*n)-1].toFixed(2);
    result[name] = { ...(process.env.ETA_SAMPLES === '1' ? { times } : {}), p50: quantile(.5), p95: quantile(.95), bytes: total, meanBytes: total/n };
  }
  let stop = 1;
  async function read() {
    const bus = await getBusLive(tenant, 1);
    assert.equal(bus.stopCount, 200);
    assert.equal(bus.nextStopIndex, stop);
    assert(bus.forecast?.stops.some(s => s.historyUsed), bus.forecastState);
  }
  // The report measures projection and bus_live writes. Refresh the matching
  // synthetic velocity sample separately, outside both timing and byte counts.
  let captured;
  async function sample(advance = false) {
    captured = new Date(Math.floor(Date.now()/1000)*1000 + 123);
    await pool.query('UPDATE telemetry_samples SET lat=28.6+($1::int-1)*0.001,recorded_at=$2 WHERE trip_id=1', [stop+Number(advance), captured]);
  }
  async function update(advance = false, fix = false) {
    if (advance) stop++;
    if (fix) {
      await pool.query('UPDATE bus_live SET recorded_at=$6, received_at=$6, lat=$1, lng=$2, speed_mps=$3, accuracy_m=$4, heading_deg=$5, version=version+1 WHERE bus_id=1', [28.6+(stop-1)*.001,77.4,6,5,0,captured]);
    } else {
      await pool.query('UPDATE bus_live SET next_stop_index=$1,lat=28.6+($1::int-1)*0.001,recorded_at=$2,received_at=$2 WHERE bus_id=1', [stop,captured]);
    }
  }
  try {
    await sample();
    await update();
    // Measure exact production login-bound query path. The previous manually
    // wrapped pg.Pool used the legacy mutable college setting, even though its
    // real PostgreSQL login was restricted. Connection and role attestation
    // traffic is separate from the comparable per-workload byte measurements.
    const before = bytes;
    tenantRuntime = await openBoundTenantRuntime({
      databaseUrl: scoped.href, databaseSsl:false, databasePoolMax:1
    }, 1);
    tenant = tenantRuntime.db;
    console.log(JSON.stringify({ tenantConnectionAndAttestationBytes: bytes - before }));
    await measure('cold', 1, read);
    await measure('warm40_incl_update', 40, async () => { await update(); await read(); }, () => sample());
    await measure('warm10_pure', 10, read);
    await measure('advance20_incl_update', 20, async () => { await update(true); await read(); }, () => sample(true));
    await measure('advance10_pure', 10, read, async () => { await sample(true); await update(true); });
    await measure('allFix40', 40, async () => { await update(false, true); await read(); }, () => sample());
    await measure('fleetSetupSummary20', 20, async () => assert.equal((await fleetSetupSummary(tenant)).studentVisibleBuses, 1));
    await measure('studentFleetRows10', 10, async () => assert.equal((await studentFleetRows(tenant)).length, 1));
    return result;
  } finally {
    await Promise.all([tenantRuntime?.close(), pool.end()]);
    proxy.close();
  }
}

async function memory(db) {
  const socketPort = net.createServer();
  const port = await listen(socketPort);
  await new Promise(resolve => socketPort.close(resolve));
  const origin = 'http://localhost:5173';
  const base = 'http://' + host + ':' + port;
  const session = await createSession(db, 2, 600000);
  const proxySecret = randomBytes(32).toString('hex');
  const headers = { cookie: SESSION_COOKIE+'='+session.token, origin, 'x-csrf-token': session.csrfToken,
    'x-campusbus-proxy-key': proxySecret, 'x-campusbus-client-ip': host };
  const sockets = [];
  const result = {};
  const started = performance.now();
  // Launch the real production start command, including npm wrapper and supervisor.
  const child = spawn('npm', ['start'], {
    cwd: root, detached: true, stdio: ['ignore','ignore','inherit'],
    env: { PATH: process.env.PATH, NODE_OPTIONS: '--max-old-space-size=32 --max-semi-space-size=1', NODE_ENV: 'production', DATABASE_URL: platformURL.href,
      TENANT_DATABASE_URLS: JSON.stringify({1: tenantURL.href}), PORT: String(port), APP_ORIGINS: origin,
      DATABASE_POOL_MAX: '10', DATABASE_SSL: 'disable', SERVE_CLIENT: 'false', COOKIE_SECURE:'true',
      API_PROXY_SECRET:proxySecret, PLATFORM_MFA_KEY: randomBytes(32).toString('base64'),
      PASSWORD_RECOVERY_KEY: randomBytes(32).toString('hex'), ALLOW_SIMULATED_GPS:'false' }
  });
  const exited = once(child, 'exit');
  const highs = new Map();
  let peakAggregateRSS = 0;
  const mib = kb => +(Number(kb)/1024).toFixed(2);
  function sample(includePss=false) {
    // Root-visible procfs includes nested namespaces: traverse PPid rather than
    // sampling only the supervisor or the first worker.
    const procs = new Map();
    for (const pid of readdirSync('/proc').filter(name => /^\d+$/.test(name))) {
      try {
        const status = readFileSync('/proc/'+pid+'/status','utf8');
        procs.set(Number(pid), { ppid:Number(status.match(/PPid:\s+(\d+)/)?.[1]),
          comm:status.match(/^Name:\s+(.*)$/m)?.[1] ?? "unknown", rss:Number(status.match(/VmRSS:\s+(\d+)/)?.[1] ?? 0),
          hwm:Number(status.match(/VmHWM:\s+(\d+)/)?.[1] ?? 0) });
      } catch { /* Process exited during the snapshot. */ }
    }
    const descendants = new Set([child.pid]);
    let previous = 0;
    while (previous !== descendants.size) {
      previous = descendants.size;
      for (const [pid,p] of procs) if (descendants.has(p.ppid)) descendants.add(pid);
    }
    let rss=0,pss=0,readable=0;
    const processes=[];
    for (const pid of descendants) {
      const p = procs.get(pid);
      if (!p) continue;
      rss += p.rss;
      highs.set(pid,Math.max(highs.get(pid) ?? 0,p.hwm));
      if (includePss) {
        try {
          const rollup = readFileSync('/proc/'+pid+'/smaps_rollup','utf8');
          const privatePss=Number(rollup.match(/^Pss:\s+(\d+)/m)?.[1] ?? 0);
          pss+=privatePss;
          // Only record role labels, PID and memory from this synthetic process tree.
          const args=readFileSync('/proc/'+pid+'/cmdline','utf8').split('\0');
          let role=p.comm;
          if (args.includes('gateway') || args.includes('platform') || args.includes('tenant')) role=args.findLast(x=>['gateway','platform','tenant'].includes(x)) ?? role;
          else if(args.some(x=>x.endsWith('dist/index.js'))) role='supervisor';
          processes.push({pid,role,rssMiB:mib(p.rss),hwmMiB:mib(p.hwm),pssMiB:mib(privatePss)});
          readable++;
        } catch { /* Report complete coverage only. */ }
      }
    }
    peakAggregateRSS=Math.max(peakAggregateRSS,rss);
    return { processCount:descendants.size, rssMiB:mib(rss), peakAggregateRSSMiB:mib(peakAggregateRSS),
      conservativeSumOfProcessHighWaterMiB:mib([...highs.values()].reduce((a,b)=>a+b,0)),
      ...(includePss ? { processes } : {}),
      ...(includePss && readable===descendants.size ? { pssMiB:mib(pss) } : {}) };
  }
  const sampler=setInterval(()=>sample(),100);
  sampler.unref();
  try {
    while (true) {
      assert(child.exitCode === null && performance.now()-started < 90000, 'API failed to become ready');
      const ready = await fetch(base+'/api/ready', {signal:AbortSignal.timeout(2000)}).catch(() => null);
      if (ready?.ok) break;
      await sleep(25);
    }
    result.startupMs = Math.round(performance.now()-started);
    result.idle = sample(true);
    for (const [name, connections, requests] of [['normal',12,100],['peak',25,300]]) {
      while (sockets.length < connections) {
        const response = await fetch(base+'/api/auth/socket-ticket', { method: 'POST', headers });
        assert.equal(response.status, 201);
        const { ticket } = await response.json();
        const socket = io(base, { auth: { ticket }, transports: ['websocket'], extraHeaders: { origin }, reconnection: false, forceNew: true });
        sockets.push(socket);
        await new Promise((resolve,reject) => {
          socket.once('connect',resolve);
          socket.once('connect_error',reject);
        });
        assert((await socket.timeout(10000).emitWithAck('route:subscribe',{routeId:1})).ok);
      }
      const t = performance.now();
      await Promise.all(Array.from({length: requests}, async () => {
        const response = await fetch(base+'/api/buses',{headers});
        assert.equal(response.status,200);
        assert.equal((await response.json()).buses.length,1);
      }));
      assert(sockets.every(s => s.connected));
      result[name] = { connections, requests, elapsedMs: Math.round(performance.now()-t), ...sample(true) };
    }
    sockets.forEach(s => s.close());
    await sleep(1500);
    result.settled = sample(true);
    assert(result.settled.processCount >= 3, 'Production runtime descendant topology was not observed');
    result.peakAggregateRSSMiB = mib(peakAggregateRSS);
    result.conservativeSumOfProcessHighWaterMiB=mib([...highs.values()].reduce((a,b)=>a+b,0));
    result.memoryGate = result.peakAggregateRSSMiB <= 400 && result.conservativeSumOfProcessHighWaterMiB <= 400;
    return result;
  } finally {
    sockets.forEach(s => s.close());
    clearInterval(sampler);
    // Signal exact spawned process group, not an unrelated server.
    try { process.kill(-child.pid,'SIGTERM'); } catch { /* Process group already stopped. */ }
    await Promise.race([exited,sleep(30000,undefined,{ref:false})]);
    try { process.kill(-child.pid,'SIGKILL'); } catch { /* Process group already stopped. */ }
  }
}

const tenantURL = new URL(url);
const platformURL = new URL(url);
tenantURL.username = database + '_tenant';
platformURL.username = database + '_platform';
const createdRoles = [];
await admin.connect();
try {
  // A localhost TCP endpoint alone could be a production tunnel. Only a
  // freshly initialized disposable cluster whose data directory and marker
  // match the caller's local filesystem may be modified by this harness.
  const clusterDir=realpathSync(process.env.CB_TEST_PG_DATA_DIR ?? '/no-disposable-cluster');
  const marker=process.env.CB_TEST_PG_MARKER ?? '';
  assert(/^[a-f0-9]{64}$/.test(marker));
  assert.equal(readFileSync(path.join(clusterDir,'.campusbus-disposable-marker'),'utf8').trim(),marker);
  assert.equal(realpathSync((await admin.query('SHOW data_directory')).rows[0].data_directory),clusterDir);
  const names=(await admin.query("SELECT datname FROM pg_database WHERE NOT datistemplate ORDER BY datname")).rows.map(r=>r.datname);
  assert.deepEqual(names,['postgres'],'Expected a fresh cluster with no application database');
  await admin.query('CREATE DATABASE '+database);
  const db = new pg.Client({ connectionString: url.href });
  try {
    const migrations = await migrate(url.href, false, () => {});
    await db.connect();
    await seed(db);
    for (const login of [tenantURL, platformURL]) {
      login.password = randomBytes(32).toString('hex');
      const role = pg.escapeIdentifier(login.username);
      await db.query(`CREATE ROLE ${role} LOGIN NOINHERIT PASSWORD ${pg.escapeLiteral(login.password)}`);
      createdRoles.push(role);
    }
    await db.query(readFileSync(path.join(root, 'server/runtime-grants.sql'), 'utf8')
      .replaceAll(':"tenant_role"', pg.escapeIdentifier(tenantURL.username))
      .replaceAll(':"platform_role"', pg.escapeIdentifier(platformURL.username))
      .replaceAll(":'tenant_role'", pg.escapeLiteral(tenantURL.username))
      .replaceAll(":'platform_role'", pg.escapeLiteral(platformURL.username))
      .replaceAll(":'tenant_college_id'", '1'));
    console.log(JSON.stringify({ root, migrations: migrations.length, eta: await benchmark() }));
    console.log(JSON.stringify({ root, memory: await memory(db) }));
  } finally {
    await db.end();
    await admin.query('DROP DATABASE '+database);
    for (const role of createdRoles) await admin.query('DROP ROLE ' + role);
  }
} finally {
  await admin.end();
}
