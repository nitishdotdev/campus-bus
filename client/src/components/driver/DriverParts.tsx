import { arrivalLabel } from '../../lib/currentForecast';
import { type ReactNode } from 'react';
import { type TrackingStatus } from '@campusbus/shared';
import { Icon, type IconName } from '../student/Icons';
import type { TelemetryState } from '../../lib/driverTelemetry';

/** Shared panel heading. The colour class follows the reference: yellow, sky, green, pink. */
export function PanelHead({ tone, icon, title, id, right }: { tone: 'yellow' | 'sky' | 'green' | 'pink'; icon: IconName; title: string; id: string; right?: ReactNode }) {
  return (
    <header className={`nb-panel-head nb-${tone === "green" ? "green" : tone}`}>
      <Icon name={icon} />
      <h2 id={id}>{title}</h2>
      {right}
    </header>
  );
}

/** A feature that exists in the reference but is not available in CampusBus yet. Honest, labelled, never a success state. */
export function FeatureUnavailable({ title, reason, children }: { title: string; reason: string; children?: ReactNode }) {
  return (
    <section className="nb-unavailable" aria-labelledby={`${title.replace(/\W+/g, '-').toLowerCase()}-unavail`}>
      <span className="nb-unavailable-icon" aria-hidden="true">
        <Icon name="lock" size={26} />
      </span>
      <div>
        <h2 id={`${title.replace(/\W+/g, '-').toLowerCase()}-unavail`}>{title}</h2>
        <p className="nb-unavailable-status">
          <strong>Not available yet.</strong> {reason}
        </p>
        {children}
      </div>
    </section>
  );
}

export function TripBadge({ live, label }: { live: boolean; label: string }) {
  return <span className={`nb-trip-badge ${live ? 'on' : 'off'}`}>{label}</span>;
}

/** Plain-language sentence for the tracking status, so colour is never the only signal. */
export function trackingSentence(status: TrackingStatus): string {
  switch (status) {
    case 'LIVE':
      return 'A recent position was received.';
    case 'DEGRADED':
      return 'Position is older or less precise than usual.';
    case 'STALE':
      return 'No recent position. The marker shows the last known location.';
    case 'OFFLINE':
      return 'Live updates are disconnected. Positions may be out of date.';
    case 'SCHEDULED':
      return 'No trip is active for this bus.';
    default:
      return 'Tracking status is unknown.';
  }
}

export function permissionText(t: TelemetryState): string {
  if (t.standby) return 'Managed in another tab';
  switch (t.permission) {
    case 'unknown':
      return 'Checked when GPS starts';
    case 'prompt':
      return 'Not yet allowed. Your browser will ask.';
    case 'granted':
      return 'Allowed';
    case 'denied':
      return 'Blocked in browser settings';
    case 'unsupported':
      return 'Not supported by this browser';
    case 'insecure':
      return 'Unavailable on an insecure page';
  }
}

export function connectionText(t: TelemetryState): string {
  if (t.standby) return 'On standby in this tab';
  if (!t.online) return 'Offline. Location will resume when the connection returns.';
  if (t.connection === 'offline') return 'Server unreachable';
  if (t.connection === 'retrying') return 'Retrying…';
  if (t.connection === 'sending') return 'Sending…';
  return t.lastSuccessAgeS === null ? 'Awaiting receipt' : 'Connected · see last delivery';
}

/** Compact GPS summary for panels where space is tight. */
export function gpsSummary(t: TelemetryState): string {
  if (t.standby) return 'Other tab controls GPS';
  if (t.permission === 'denied') return 'Blocked';
  if (t.permission === 'unsupported' || t.permission === 'insecure') return 'Unavailable';
  if (t.fix === null) return 'Waiting for the first GPS fix';
  const acc = `±${Math.round(t.fix.accuracyM)} m${t.fix.accuracyM > 50 ? ' (weak)' : ''}`;
  const age = t.fixAgeS === null ? '' : `, fix ${t.fixAgeS}s ago${t.fixStale ? ' (may be stale)' : ''}`;
  return `${acc}${age}`;
}

export function shortEta(etaS: number | null | undefined): string {
  return arrivalLabel(etaS);
}

export function formatDuration(startIso: string, endIso: string | null, nowMs: number): string {
  const end = endIso ? Date.parse(endIso) : nowMs;
  const mins = Math.max(0, Math.round((end - Date.parse(startIso)) / 60000));
  if (mins < 60) return `${mins} min`;
  return `${Math.floor(mins / 60)} h ${mins % 60} min`;
}
