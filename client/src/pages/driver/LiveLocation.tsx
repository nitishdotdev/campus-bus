import { useIsDemo } from '../../lib/rolePath';
import { demoBusName } from '../../demo/fixtures';
import { STATUS_LABEL } from '@campusbus/shared';
import { useDriver, useLiveRoute } from '../../components/driver/DriverLayout';
import { FeatureUnavailable, PanelHead, connectionText, gpsSummary, permissionText, shortEta, trackingSentence } from '../../components/driver/DriverParts';
import { confirmedMapBus, LiveMap, type MapBus } from '../../components/LiveMap';
import { StatusBadge } from '../../components/StatusBadge';
import { useMemo } from 'react';
import { formatKolkataTime } from '@campusbus/shared';

/**
 * Live Location: the full-size map and the sharing status. It reads the same GPS state as the
 * dashboard, so opening this page never starts a second watcher.
 */
export function DriverLiveLocationPage() {
  const demo = useIsDemo();
  const d = useDriver();
  const live = useLiveRoute();
  const a = d.data?.assignment ?? null;
  const route = d.data?.route ?? null;
  const busName = demo && a ? demoBusName(a.busId, a.busCode) : undefined;
  const ownBus = a && live ? live.buses.find((b) => b.busId === a.busId && b.tripActive && b.tripId === d.trip?.id && (demo || (b.routeId === a.routeId && b.source === d.trip?.source))) ?? null : null;
  const status = ownBus && live ? live.statusOf(ownBus)
    : d.trip ? (!demo && (live?.connected === false || !d.telemetry.online) ? 'OFFLINE' : 'UNKNOWN') : 'SCHEDULED';
  const t = d.telemetry;
  const next = Math.max(d.trip?.nextStopIndex ?? 0, t.confirmedStopIndex ?? 0, ownBus?.nextStopIndex ?? 0);
  const complete = ownBus?.completed || (d.stops.length > 0 && next >= d.stops.length);
  const eta = !complete && status === 'LIVE' && ownBus?.nextStopIndex === next && ownBus.forecast
    ? ownBus.etaToNextStopS : null;

  const mapBuses: MapBus[] = useMemo(
    () => {
      if (demo) return ownBus?.position && status
        ? [{ id: ownBus.busId, label: ownBus.busCode, lat: ownBus.position.lat, lng: ownBus.position.lng, status }] : [];
      const marker = ownBus?.routeId === a?.routeId ? confirmedMapBus(ownBus, status) : null;
      return marker ? [marker] : [];
    },
    [ownBus, status, demo, a?.routeId]
  );

  return (
    <section className="nb-page" aria-labelledby="live-title">
      <div className="nb-page-head">
        <div>
          <h1 id="live-title" className="nb-page-title">Live Location</h1>
          {!demo && <p className="nb-muted">Your bus on its route, with GPS sharing status.</p>}
        </div>
        {status && <StatusBadge status={status} />}
      </div>

      {d.data === null && !d.loadError && <p className="nb-loading-line" role="status">Loading…</p>}
      {d.loadError && <p className="nb-alert nb-alert-error" role="alert">Location could not load: {d.loadError}</p>}
      {d.data !== null && !a && (
        <section className="nb-panel" aria-labelledby="no-bus-title">
          <div className="nb-panel-body">
            <h2 id="no-bus-title" className="nb-card-title">No bus assigned yet</h2>
            <p className="nb-empty">No bus is assigned, so there is no location to share.</p>
          </div>
        </section>
      )}

      {a && route && (
        <div className="nb-live-layout">
          <section className="nb-panel nb-map-panel" aria-labelledby="map-heading">
            <PanelHead tone="yellow" icon="pin" title={`${busName ?? a.busCode} · ${route.name}`} id="map-heading" />
            {live?.error && <p className="nb-alert nb-alert-error" role="alert">{live.error}</p>}
            <LiveMap key={demo ? undefined : a.id} stops={route.stops} buses={mapBuses} label={`Live map for ${route.name}`} selectedId={a.busId} recenterControl trackingControls={!demo} operationalTracking={!demo} />
            {!demo && <p className="nb-fineprint">
              {ownBus?.position
                ? status && trackingSentence(status)
                : 'No GPS position yet. The bus is not drawn until a valid location is shared.'}
            </p>}
          </section>

          <section className="nb-panel" aria-labelledby="gps-heading">
            <PanelHead tone="sky" icon="navigate" title={demo ? 'Simulated location' : 'GPS sharing'} id="gps-heading" />
            <div className="nb-panel-body">
              {demo ? (
                <>
                  <p className="nb-muted">This route runs in your browser. Your device GPS stays off.</p>
                  {d.trip && <dl className="nb-kv-grid">
                    <div><dt>Next stop</dt><dd>{ownBus?.completed ? 'Route complete' : ownBus?.nextStopName ?? 'Unavailable'}</dd></div>
                    <div><dt>ETA</dt><dd>{shortEta(status === 'LIVE' && !ownBus?.completed ? ownBus?.etaToNextStopS : null)}</dd></div>
                    <div><dt>Speed</dt><dd>{status === 'LIVE' && ownBus?.position?.speedMps != null ? `${Math.round(ownBus.position.speedMps * 3.6)} km/h` : 'Unavailable'}</dd></div>
                    <div><dt>Updated</dt><dd>{ownBus?.position ? `${formatKolkataTime(ownBus.position.receivedAt)} IST` : 'Waiting for a position'}</dd></div>
                  </dl>}
                </>
              ) : <>
              {!d.trip && (
                <p className="nb-empty">Location sharing starts with a trip. No position is sent while no trip is active.</p>
              )}
              <div className="telemetry">
              <dl className="nb-kv-grid">
                <div><dt>Trip</dt><dd>{d.trip ? `Active since ${formatKolkataTime(d.trip.startedAt)}` : 'No active trip'}</dd></div>
                <div><dt>Permission</dt><dd>{!d.trip && t.permission === 'unknown' ? 'Checked at start' : permissionText(t)}</dd></div>
                <div><dt>GPS accuracy</dt><dd>{d.trip ? gpsSummary(t) : 'Off'}</dd></div>
                <div><dt>Connection</dt><dd>{d.trip ? connectionText(t) : t.online ? 'Network online' : 'Offline'}</dd></div>
                {d.trip?.source === 'production' && <div><dt>Transmission</dt><dd>{!t.online ? 'Paused offline' : t.standby ? 'Other tab' : t.fixStale || t.gpsFault || !t.fix ? 'Awaiting GPS' : t.cadence ?? 'Awaiting update'}</dd></div>}
                <div><dt>Last successful update</dt><dd>{t.lastSuccessAgeS === null ? 'None yet' : `${t.lastSuccessAgeS}s ago`}</dd></div>
                <div><dt>Next stop</dt><dd>{!d.trip ? 'No active trip' : complete ? 'Route complete' : d.stops[next]?.name ?? 'Unavailable'}</dd></div>
                <div><dt>ETA</dt><dd>{d.trip ? shortEta(eta) : 'None'}</dd></div>
                <div><dt>Tracking status</dt><dd>{status ? STATUS_LABEL[status] : 'Loading'}</dd></div>
              </dl>
              </div>
              {d.trip && t.notice && <p className="nb-alert nb-alert-warn" role="status">{t.notice}</p>}
              {d.trip && <p className="nb-fineprint">
                GPS accuracy describes this device. Last successful update confirms server delivery.
                Set up sharing before departure. Background tabs and screen locks can pause sharing. Park safely before checking this screen.
                {eta !== null && ownBus?.forecast && ` ETA confidence is ${ownBus.forecast.confidence}.`}
                {status === 'LIVE' && ownBus?.forecastState === 'stationary' && ' ETA paused while stationary.'}
                {status === 'LIVE' && ownBus?.forecastState === 'off-course' && ' ETA unavailable away from the route.'}
              </p>}
              {d.trip && d.stops.length > 0 && <ol className="driver-stop-window" aria-label="Confirmed route progress">
                {next > 0 && d.stops[next - 1] && <li><span>Last reached</span><strong>{d.stops[next - 1]?.name}</strong></li>}
                {d.stops[next] && <li aria-current="step"><span>Next</span><strong>{d.stops[next]?.name}</strong></li>}
                {d.stops[next + 1] && <li><span>Then</span><strong>{d.stops[next + 1]?.name}</strong></li>}
              </ol>}
              <h3 className="nb-section-label">If sharing stops</h3>
              <ul className="nb-plain-list">
                <li>Allow location for this site in your browser settings, then retry GPS while parked.</li>
                <li>Move to an open area if GPS says the signal is unavailable.</li>
                <li>Keep this page open with the screen on. Browsers pause GPS when the screen locks.</li>
              </ul>
              </>}
              <div className="nb-inline-actions">
                {d.trip?.source === 'production' && !t.standby && <button type="button" className="nb-btn" onClick={t.retryGps}>Retry GPS</button>}
                {!d.trip ? (
                  <button type="button" className="nb-btn nb-btn-go" disabled={d.busy || (!demo && (!t.online || Boolean(d.loadError)))} onClick={() => void d.startTrip(demo ? 'simulated' : 'production')}>
                    {demo ? 'Start simulated trip' : 'Start Trip'}
                  </button>
                ) : (
                  <button type="button" className="nb-btn nb-btn-danger" disabled={d.busy} onClick={() => d.openDialog('end')}>
                    End Trip
                  </button>
                )}
              </div>
            </div>
          </section>
        </div>
      )}
      {!demo && <FeatureUnavailable title="Private live-location link"
        reason="Trip location is visible through CampusBus to authorized viewers. Private links are unavailable because the app has no recipient permissions or link expiry controls." />}
    </section>
  );
}
