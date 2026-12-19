import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { formatKolkataDateTime } from '@campusbus/shared';
import { api, ApiError } from '../../lib/api';
import { usePlatformAuth } from '../../lib/platformAuth';
import { useGuard, type Pending } from '../../lib/platformGuard';
import { Modal } from '../../components/platform/Modal';
import { ReauthDialog } from '../../components/platform/ReauthDialog';

interface Health {
  database: string;
  databaseLatencyMs: number;
  migrationsApplied: number;
  migrationsExpected: number;
  uptimeSeconds: number;
  checkedAt: string;
  activeTrackedTrips: number;
  latestAcceptedGps: string | null;
  signals?: { live: number; degraded: number; stale: number; unknown: number; simulated: number };
  storage?: { databaseBytes: number; telemetryBytes: number; connections: number } | null;
  processBytes?: number;
  telemetryRetentionDays?: number;
}

interface Settings {
  idleMinutes: number;
  absoluteHours: number;
  telemetryRetentionDays: number;
  thresholds: { liveMaxAgeS: number; staleAfterS: number; poorAccuracyM: number };
}

function useSystemRead<T>(resource: 'settings' | 'system-health', refresh: number) {
  const { reportError } = usePlatformAuth();
  const [data, setData] = useState<T | null>(null);
  const [error, setError] = useState('');
  const [pending, setPending] = useState(true);
  useEffect(() => {
    const controller = new AbortController();
    let active = true;
    setPending(true);
    setError('');
    void api<T>('GET', `/api/super-admin/${resource}`, undefined, controller.signal).then((result) => {
      if (active) { setData(result); setError(''); }
    }).catch((err: unknown) => {
      if (active && !reportError(err)) setError(err instanceof ApiError ? err.message : 'Data could not be loaded.');
    }).finally(() => { if (active) setPending(false); });
    return () => { active = false; controller.abort(); };
  }, [resource, refresh, reportError]);
  return { data, error, pending };
}

function memorySize(bytes: number) {
  const unit = bytes >= 1024 ** 3 ? 'GiB' : 'MiB';
  const value = bytes / (unit === 'GiB' ? 1024 ** 3 : 1024 ** 2);
  return `${value > 0 && value < 0.1 ? '<0.1' : value.toFixed(1)} ${unit}`;
}

export function SystemHealthSection() {
  const [refresh, setRefresh] = useState(0);
  const { data, error, pending } = useSystemRead<Health>('system-health', refresh);
  const signals = data?.signals;
  return <section className="sa-platform-fleet" aria-labelledby="system-health-title">
    <div className="sa-section-head"><h2 id="system-health-title">System health</h2>
      <button className="btn" disabled={pending} onClick={() => setRefresh((n) => n + 1)}>Run checks</button>
    </div>
    {error && <p className="alert alert-error" role="alert">{error} {data && 'Showing the previous snapshot.'}</p>}
    <p role="status">{pending ? 'Checking system health…' : data && `Last checked ${formatKolkataDateTime(data.checkedAt)} IST`}</p>
    {data && <>
      <section className="sa-brief" aria-labelledby="sa-tracking-health">
        <header><h3 id="sa-tracking-health">{signals ? 'Production GPS' : 'Tracked trips'} · {data.activeTrackedTrips} active trips</h3>
          <Link className="btn" to="?view=fleet">Inspect fleet →</Link>
        </header>
        {signals && (data.activeTrackedTrips > 0 ? <dl className="sa-signal-grid">
          <div><dt>Live</dt><dd>{signals.live}</dd></div>
          <div><dt>Weak signal</dt><dd>{signals.degraded}</dd></div>
          <div><dt>Stale GPS</dt><dd>{signals.stale}</dd></div>
          <div><dt>Awaiting fix</dt><dd>{signals.unknown}</dd></div>
        </dl> : <p>No active production trips.</p>)}
        {signals && signals.simulated > 0 && <p>Excluded simulated trips · {signals.simulated}</p>}
        {data.latestAcceptedGps ? <p>Latest accepted GPS · {formatKolkataDateTime(data.latestAcceptedGps)} IST</p>
          : !signals && <p>Latest accepted GPS · No accepted fix</p>}
      </section>
      <div className="sa-two-col">
        <section className="card" aria-labelledby="sa-runtime">
          <h3 id="sa-runtime">Service checks</h3>
          {data.migrationsApplied !== data.migrationsExpected &&
            <p className="alert alert-error">Migration count differs from this API release.</p>}
          <dl className="sa-record">
            <div><dt>Database</dt><dd>{data.database}</dd></div>
            <div><dt>Database check time</dt><dd>{data.databaseLatencyMs} ms</dd></div>
            <div><dt>Migrations</dt><dd>{data.migrationsApplied} of {data.migrationsExpected} applied</dd></div>
            <div><dt>API process uptime</dt><dd>{Math.floor(data.uptimeSeconds / 3600)} h {Math.floor(data.uptimeSeconds % 3600 / 60)} min {data.uptimeSeconds % 60} s</dd></div>
            {data.processBytes !== undefined && <div><dt>API resident memory</dt><dd>{memorySize(data.processBytes)}</dd></div>}
          </dl>
        </section>
        <section className="card" aria-labelledby="sa-storage">
          <h3 id="sa-storage">Database footprint</h3>
          {data.storage ? <dl className="sa-record">
            <div><dt>Database size</dt><dd>{memorySize(data.storage.databaseBytes)}</dd></div>
            <div><dt>Telemetry including indexes</dt><dd>{memorySize(data.storage.telemetryBytes)}</dd></div>
            <div><dt>Database connections</dt><dd>{data.storage.connections}</dd></div>
            <div><dt>Raw GPS retention</dt><dd>{data.telemetryRetentionDays} days</dd></div>
          </dl> : <p>Storage and connection measurements unavailable.</p>}
        </section>
      </div>
    </>}
  </section>;
}

export function PlatformSettingsSection() {
  const { data, error } = useSystemRead<Settings>('settings', 0);
  const { expire } = usePlatformAuth();
  const [pending, setPending] = useState<Pending | null>(null);
  const [action, setAction] = useState<'codes' | 'sessions' | null>(null);
  const [failure, setFailure] = useState('');
  const [codes, setCodes] = useState<string[] | null>(null);
  const guard = useGuard(setPending);

  function submit() {
    void guard(async () => {
      if (action === 'codes') {
        const value = await api<{ recoveryCodes: string[] }>('POST', '/api/super-admin/mfa/recovery-codes');
        setCodes(value.recoveryCodes);
      } else if (action === 'sessions') {
        await api('POST', '/api/super-admin/sessions/revoke-all');
        expire('All of your sessions were signed out.');
      }
      setAction(null);
    }, setFailure);
  }

  return <section className="sa-platform-fleet" aria-labelledby="platform-settings-title">
    <h2 id="platform-settings-title">Platform settings</h2>
    {error && <p className="alert alert-error" role="alert">{error}</p>}
    {!data && !error && <p role="status">Loading platform settings…</p>}
    {data && <section className="card" aria-labelledby="platform-policy-title">
      <h3 id="platform-policy-title">Runtime policy</h3>
      <dl className="sa-record">
        <div><dt>Inactivity limit</dt><dd>{data.idleMinutes} minutes</dd></div>
        <div><dt>Absolute session lifetime</dt><dd>{data.absoluteHours} hours</dd></div>
        <div><dt>Telemetry retention</dt><dd>{data.telemetryRetentionDays} days</dd></div>
        <div><dt>Live GPS threshold</dt><dd>{data.thresholds.liveMaxAgeS} s</dd></div>
        <div><dt>Stale GPS threshold</dt><dd>{data.thresholds.staleAfterS} s</dd></div>
        <div><dt>GPS accuracy threshold</dt><dd>{data.thresholds.poorAccuracyM} m</dd></div>
      </dl>
    </section>}
    <section className="card" aria-labelledby="platform-security-title">
      <h3 id="platform-security-title">Account security</h3>
      <div className="sa-actions">
        <button className="btn" onClick={() => { setFailure(''); setAction('codes'); }}>Regenerate recovery codes</button>
        <button className="btn" onClick={() => { setFailure(''); setAction('sessions'); }}>Sign out all my sessions</button>
      </div>
    </section>
    {action && <Modal title={action === 'codes' ? 'Regenerate recovery codes' : 'Sign out all my sessions'} onClose={() => setAction(null)}>
      <p>{action === 'codes' ? 'This replaces your existing recovery codes. Save the new codes when they appear.' : 'This signs you out on this device and all other devices.'}</p>
      {failure && <p className="alert alert-error" role="alert">{failure}</p>}
      <button className="btn btn-primary" onClick={submit}>Confirm</button>
    </Modal>}
    {codes && <Modal title="New recovery codes" onClose={() => setCodes(null)}>
      <ul className="sa-codes">{codes.map((code) => <li key={code}><code>{code}</code></li>)}</ul>
      <button className="btn" onClick={() => setCodes(null)}>I saved the codes</button>
    </Modal>}
    {pending && <ReauthDialog onCancel={() => setPending(null)} onConfirmed={async () => {
      setPending(null);
      await guard(pending.run, pending.onError);
    }} />}
  </section>;
}
