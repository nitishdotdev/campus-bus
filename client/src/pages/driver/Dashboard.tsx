import { DutyPass } from '../../components/driver/DutyPass';
import { demoBusName } from '../../demo/fixtures';
import { useIsDemo, usePath } from '../../lib/rolePath';
import { ServiceNotices } from '../../components/ServiceNotices';
import { useEffect, useMemo, useState } from 'react';
import { Link, useLocation } from 'react-router-dom';
import { formatKolkataTime, STATUS_LABEL, type BusLive, type TrackingStatus } from '@campusbus/shared';
import { api } from '../../lib/api';
import type { DriverNotificationDto } from '../../lib/driverNotifications';
import { useAuth } from '../../lib/auth';
import { type AnnouncementDto } from '../../lib/studentData';
import { useDriver, useLiveRoute } from '../../components/driver/DriverLayout';
import { confirmedMapBus, LiveMap, type MapBus } from '../../components/LiveMap';
import { TripActions } from '../../components/driver/TripActions';
import { PanelHead, connectionText, shortEta } from '../../components/driver/DriverParts';

/**
 * Operational driver dashboard. The order is the order of a trip: which bus and route are assigned and
 * whether a trip is running, then the one primary action, then the live map and stop progress, then GPS and
 * passenger details. Secondary items (notifications, quick actions, announcements) follow. Every value comes
 * from the server or the browser's own GPS; nothing is estimated when the data is missing.
 */
export function DriverDashboard() {
  const demo = useIsDemo();
  const { user } = useAuth();
  const location = useLocation();
  useEffect(() => {
    if (location.hash === '#driver-notifications') document.getElementById('driver-notifications')?.focus();
  }, [location]);
  const d = useDriver();
  const live = useLiveRoute();
  const a = d.data?.assignment ?? null;
  const route = d.data?.route ?? null;
  const busName = demo && a ? demoBusName(a.busId, a.busCode) : undefined;
  const firstName = user?.fullName.split(' ')[0] ?? 'Driver';

  const ownBus = a && live ? live.buses.find((b) => b.busId === a.busId && (demo || (b.routeId === a.routeId && b.tripActive && b.source === d.trip?.source))) ?? null : null;
  const currentBus = d.trip && ownBus && ownBus.tripId === d.trip.id && ownBus.tripActive ? ownBus : null;
  const ownStatus: TrackingStatus = !d.trip ? 'SCHEDULED' : currentBus && live
    ? live.statusOf(currentBus) : live?.connected === false ? 'OFFLINE' : 'UNKNOWN';
  const cursor = d.trip ? Math.max(d.trip.nextStopIndex, currentBus?.nextStopIndex ?? 0, demo ? 0 : d.telemetry.confirmedStopIndex ?? 0) : null;
  const dataReady = d.data !== null;


  const p = usePath();
  const stopBus = currentBus?.nextStopIndex === cursor ? currentBus : null;
  const nextStop = d.trip
    ? stopBus?.completed || (!demo && d.stops.length > 0 && cursor === d.stops.length) ? 'Route complete' : d.stops[cursor ?? 0]?.name ?? stopBus?.nextStopName ?? (live?.loaded ? 'Unavailable' : 'Loading')
    : 'None';
  const forecast = ownStatus === 'LIVE' && stopBus && !stopBus.completed ? stopBus.forecast : null;
  const eta = d.trip ? shortEta(forecast ? currentBus?.etaToNextStopS : null) : 'None';

  const mapBuses: MapBus[] = useMemo(
    () => {
      if (demo) return currentBus?.position
        ? [{ id: currentBus.busId, label: currentBus.busCode, lat: currentBus.position.lat, lng: currentBus.position.lng, status: ownStatus }]
        : [];
      const marker = currentBus?.routeId === a?.routeId ? confirmedMapBus(currentBus, ownStatus) : null;
      return marker ? [marker] : [];
    },
    [currentBus, ownStatus, demo, a?.routeId]
  );

  return (
    <div className="nb-dashboard nb-driver-ops">
      <h1 className="nb-page-title">Driver Dashboard</h1>
      {!demo && <section className="nb-welcome nb-welcome-driver" aria-labelledby="driver-welcome-heading">
        <div className="nb-welcome-text">
          <h2 id="driver-welcome-heading">Welcome back, {firstName}!</h2>
          <span className="driver-connectivity" data-online={d.telemetry.online}>{d.telemetry.online ? 'Network online' : 'Offline'}</span>
        </div>
      </section>}

      {d.loadError && (
        <div className="nb-alert nb-alert-error" role="alert">
          <p>Your assignment could not load: {d.loadError}</p>
          <button type="button" className="nb-btn" onClick={d.reload}>Try again</button>
        </div>
      )}
      {!dataReady && !d.loadError && (
        <div className="nb-loading-line" role="status">
          <p>Loading your assignment…</p>
          {d.slow && <p className="nb-muted">The server may be waking up. This can take up to a minute.</p>}
        </div>
      )}

      {dataReady && !a && (
        <section className="nb-panel nb-ops-hero nb-ops-hero-empty" aria-labelledby="no-bus-title">
          <div className="nb-panel-body">
            <h2 id="no-bus-title" className="nb-card-title">No bus assigned yet</h2>
            <p className="nb-empty" role="status">
              You have no bus assigned, so there is no trip to run. Contact the transport office.
            </p>
          </div>
        </section>
      )}

      {dataReady && a && (
        <div className={d.trip ? "nb-duty is-running" : "nb-duty"}>
          <DutyPass busName={busName} status={ownStatus} cursor={cursor} nextStop={nextStop}
            eta={forecast ? eta + (demo || forecast.confidence === 'low' ? ' · Low confidence' : ' · Medium confidence')
              : !demo && ownStatus === 'LIVE' && stopBus?.forecastState === 'stationary' ? 'Stationary'
              : !demo && ownStatus === 'LIVE' && stopBus?.forecastState === 'off-course' ? 'Off route' : eta} />
          <TripActions key={a.id} />
        </div>
      )}

      {a && route && <div className="nb-ops-grid">
        <section className="nb-panel nb-map-panel nb-ops-map" aria-labelledby="live-heading">
          <PanelHead
            tone="yellow"
            icon="pin"
            title="Live Trip & Location"
            id="live-heading"
            right={<Link className="nb-viewall" to={p('/driver/live-location')}>View location</Link>}
          />
          {live?.error && <p className="nb-alert nb-alert-error" role="alert">{live.error}</p>}
          <LiveMap key={demo ? undefined : a.id} stops={route.stops} buses={mapBuses} label={`Live map for ${route.name}`} selectedId={a.busId} recenterControl trackingControls={!demo} operationalTracking={!demo} fitRouteOnResize={!demo} />
          {demo ? (
            <div className="nb-demo-map-note">
              <span>{!d.trip ? 'Start a trip to see this bus move.' : currentBus?.position
                ? `Simulated · ${ownStatus === 'LIVE' && currentBus.position.speedMps != null ? Math.round(currentBus.position.speedMps * 3.6) + ' km/h · ' : ''}Updated ${formatKolkataTime(currentBus.position.receivedAt)} IST`
                : 'Waiting for the first simulated position.'}</span>
            </div>
          ) : <p className="nb-fineprint">
            {currentBus?.position
              ? `Bus position from GPS. Status: ${STATUS_LABEL[ownStatus]}. ${connectionText(d.telemetry)}`
              : 'No GPS position yet. The bus is not drawn until the driver shares a valid location.'}
          </p>}
        </section>

        <div className="nb-ops-side">
          <RouteProgress stops={d.stops} nextStopIndex={cursor} forecast={forecast} />
          {d.trip && d.data?.bus && (
            <div className="nb-panel nb-panel-body">
              <OccupancyForm key={d.trip.id} tripId={d.trip.id} capacity={d.data.bus.capacity} passengers={currentBus?.passengerCount ?? null} />
            </div>
          )}
        </div>
      </div>}

      <ServiceNotices />
      <div className="nb-ops-secondary">
        <AssignmentNotifications />
        <RecentAnnouncements announcements={d.announcements} error={d.announcementsError} isRead={d.isRead} markRead={d.markRead} />
      </div>
    </div>
  );
}

/** Stop-by-stop progress. Passed, next and upcoming are labelled in words, so colour is never the only signal. */
function RouteProgress({ stops, nextStopIndex, forecast }: {
  stops: { name: string; position: number }[]; nextStopIndex: number | null; forecast: BusLive['forecast'];
}) {
  const predictions = new Map(forecast?.stops.map(stop => [stop.position, stop]));
  if (stops.length === 0) {
    return (
      <section className="nb-panel nb-ops-progress" aria-labelledby="progress-heading">
        <PanelHead tone="green" icon="route" title="Stops" id="progress-heading" />
        <p className="nb-empty">No stops are published for this route.</p>
      </section>
    );
  }
  return (
    <section className="nb-panel nb-ops-progress" aria-labelledby="progress-heading">
      <PanelHead tone="green" icon="route" title="Stops" id="progress-heading" />
      {forecast && <p className="nb-fineprint">{forecast.confidence === 'low' ? 'Low' : 'Medium'} confidence · Estimated at {formatKolkataTime(forecast.generatedAt)}</p>}
      <ol className="nb-timeline" tabIndex={0} aria-label="Route stops in order">
        {stops.map((stop, index) => {
          const state = nextStopIndex === null ? 'upcoming' : index < nextStopIndex ? 'passed' : index === nextStopIndex ? 'next' : 'upcoming';
          // Stop state is shown only while a trip runs. Before that, the list is plain: no repeated labels.
          const arrival = state !== 'passed' ? predictions.get(stop.position) : null;
          const word = nextStopIndex === null ? null : state === 'passed' ? 'Passed' : state === 'next' ? 'Next' : 'Upcoming';
          return (
            <li key={`${index}-${stop.name}`} className={`nb-timeline-item is-${state}`} aria-current={state === 'next' ? 'step' : undefined}>
              <span className="nb-timeline-dot" aria-hidden="true" />
              <span className="nb-timeline-name">{stop.name}
                {arrival && <small>{shortEta(arrival.etaS)} · ±{Math.ceil(arrival.uncertaintyS / 60)} min</small>}
              </span>
              {word && <span className="nb-timeline-word">{word}</span>}
            </li>
          );
        })}
      </ol>
    </section>
  );
}

/** Persistent assignment notifications. They are read from the server, so they are still here after the driver was offline. */
function AssignmentNotifications() {
  const { notifications: n } = useDriver();
  const items = n.items;
  return (
    <section id="driver-notifications" tabIndex={-1} className="nb-panel nb-driver-notifications" aria-labelledby="notifications-heading">
      <PanelHead
        tone="sky"
        icon="bell"
        title="Assignment Notifications"
        id="notifications-heading"
        right={n.unreadCount > 0 ? <span className="nb-count-pill">{n.unreadCount} unread</span> : undefined}
      />
      <div className="nb-panel-body">
        {n.loading && items === null && <p className="nb-loading-line" role="status">Loading notifications…</p>}
        {n.loadError && (
          <div className="nb-alert nb-alert-error" role="alert">
            <p>Your notifications could not load: {n.loadError}</p>
            <button type="button" className="nb-btn" onClick={n.reload}>Try again</button>
          </div>
        )}
        {items !== null && items.length === 0 && !n.loadError && (
          <p className="nb-empty" role="status">No assignment notifications yet.</p>
        )}
        {items !== null && items.length > 0 && (
          <>
            <div className="nb-notif-toolbar">
              <button type="button" className="nb-btn" disabled={n.busy || n.unreadCount === 0} onClick={() => void n.markAllRead()}>
                Mark all as read
              </button>
              {n.loadError && <span className="nb-muted">Showing the last list loaded.</span>}
            </div>
            <ul className="nb-notif-list" aria-label="Assignment notifications">
              {items.map((item) => (
                <NotificationItem key={item.id} item={item} busy={n.busy} onRead={() => void n.markRead(item.id)} />
              ))}
            </ul>
          </>
        )}
        {n.actionError && <p className="nb-alert nb-alert-error" role="alert">{n.actionError}</p>}
      </div>
    </section>
  );
}

function NotificationItem({ item, busy, onRead }: { item: DriverNotificationDto; busy: boolean; onRead: () => void }) {
  const p = usePath();
  const revoked = item.kind === 'revoked';
  const unread = item.readAt === null;
  const stops = item.firstStop && item.lastStop ? `${item.firstStop} to ${item.lastStop}` : 'Stops not set for this route';
  const title = revoked ? 'Assignment ended' : 'Assignment received';
  return (
    <li className={`nb-notif-item${unread ? ' is-unread' : ''}`}>
      <div className="nb-notif-head">
        <h3 className="nb-notif-title">{title}</h3>
        <span className={`nb-notif-state${unread ? ' is-new' : ''}`}>{unread ? 'New' : 'Read'}</span>
      </div>
      <p>
        Bus <strong>{item.busCode}</strong> on <strong>{item.routeName}</strong>
      </p>
      <p className="nb-muted">{stops}</p>
      <p className="nb-fineprint">
        {revoked ? 'Ended' : 'Assigned'} {formatKolkataTime(item.createdAt)} IST
      </p>
      <div className="nb-notif-actions">
        {!revoked && item.assignmentActive && (
          <Link className="nb-btn nb-btn-yellow" to={p('/driver/bus')}>View current assignment</Link>
        )}
        {!revoked && !item.assignmentActive && <span className="nb-muted">This assignment has since changed. Check My Bus for your current assignment.</span>}
        {revoked && <span className="nb-muted">Check My Bus before starting a trip.</span>}
        {unread && (
          <button type="button" className="nb-btn" disabled={busy} onClick={onRead} aria-label={`Mark as read: ${title}, bus ${item.busCode}`}>
            Mark as read
          </button>
        )}
      </div>
    </li>
  );
}

function RecentAnnouncements({
  announcements,
  error,
  isRead,
  markRead
}: {
  announcements: AnnouncementDto[] | null;
  error: string | null;
  isRead: (id: number) => boolean;
  markRead: (ids: number[]) => void;
}) {
  const p = usePath();
  return (
    <section className="nb-panel nb-driver-announcements" aria-labelledby="announcements-heading">
      <PanelHead
        tone="pink"
        icon="megaphone"
        title="Recent Announcements"
        id="announcements-heading"
        right={<Link to={p('/driver/announcements')} className="nb-viewall">View all <span aria-hidden="true">→</span></Link>}
      />
      {error && announcements === null && <p className="nb-alert nb-alert-error" role="alert">{error}</p>}
      {announcements === null && !error && <p className="nb-loading-line" role="status">Loading announcements…</p>}
      {announcements !== null && announcements.length === 0 && <p className="nb-empty">No announcements right now.</p>}
      <ul className="nb-announce-list">
        {announcements?.slice(0, 3).map((a) => {
          const read = isRead(a.id);
          return (
            <li key={a.id} className={`nb-announce${read ? '' : ' unread'}`}>
              <div className="nb-announce-head">
                <h3>
                  {!read && <span className="nb-dot" aria-hidden="true" />}
                  {a.title}
                  {!read && <span className="sr-only"> (unread)</span>}
                </h3>
                <time dateTime={a.createdAt} className="nb-muted">{formatKolkataTime(a.createdAt)}</time>
              </div>
              {!read && (
                <button type="button" className="nb-link-btn" onClick={() => markRead([a.id])}>Mark as read</button>
              )}
            </li>
          );
        })}
      </ul>
    </section>
  );
}

function OccupancyForm({ tripId, capacity, passengers }: { tripId: number; capacity: number; passengers: number | null }) {
  const [entered, setEntered] = useState('');
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState('');
  return (
    <form className="nb-occupancy" onSubmit={async (event) => {
      event.preventDefault();
      setBusy(true);
      setMessage('');
      try {
        await api('PUT', `/api/driver/trips/${tripId}/occupancy`, { passengers: Number(entered) });
        setMessage('Passenger count updated.');
      } catch (error) {
        setMessage(error instanceof Error ? error.message : 'Could not update passenger count.');
      } finally {
        setBusy(false);
      }
    }}>
      <label className="nb-field">
        <span>Passengers ({passengers ?? 'unreported'} / {capacity})</span>
        <input type="number" inputMode="numeric" min={0} max={capacity} value={entered} onChange={(event) => setEntered(event.target.value)} required />
      </label>
      <button className="nb-btn" disabled={busy} type="submit">Update passenger count</button>
      {message && <p role="status" className="nb-muted">{message}</p>}
    </form>
  );
}
