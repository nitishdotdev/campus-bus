import { useIsDemo, usePath } from '../../lib/rolePath';
import { useThresholds } from '../../lib/config';
import { ServiceNotices } from '../../components/ServiceNotices';
import { useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import { formatKolkataTime, STATUS_LABEL, type TrackingStatus } from '@campusbus/shared';
import { api } from '../../lib/api';
import type { DriverNotificationDto } from '../../lib/driverNotifications';
import { useAuth } from '../../lib/auth';
import { kolkataIsoWeekday, type AnnouncementDto } from '../../lib/studentData';
import { useDriver, useLiveRoute } from '../../components/driver/DriverLayout';
import { Icon } from '../../components/student/Icons';
import { LiveMap, type MapBus } from '../../components/LiveMap';
import { StatusBadge } from '../../components/StatusBadge';
import { PanelHead, TripBadge, connectionText, gpsSummary, permissionText, shortEta } from '../../components/driver/DriverParts';

/**
 * Operational driver dashboard. The order is the order of a trip: which bus and route are assigned and
 * whether a trip is running, then the one primary action, then the live map and stop progress, then GPS and
 * passenger details. Secondary items (notifications, quick actions, announcements) follow. Every value comes
 * from the server or the browser's own GPS; nothing is estimated when the data is missing.
 */
export function DriverDashboard() {
  const p = usePath();
  const demo = useIsDemo();
  const { user } = useAuth();
  const d = useDriver();
  const live = useLiveRoute();
  const a = d.data?.assignment ?? null;
  const route = d.data?.route ?? null;
  const firstName = user?.fullName.split(' ')[0] ?? 'Driver';

  const ownBus = a && live ? live.buses.find((b) => b.busId === a.busId) ?? null : null;
  const currentBus = d.trip && ownBus && ownBus.tripId === d.trip.id && ownBus.tripActive ? ownBus : null;
  const ownStatus: TrackingStatus = !d.trip ? 'SCHEDULED' : currentBus && live
    ? live.statusOf(currentBus) : live?.connected === false ? 'OFFLINE' : 'UNKNOWN';
  const cursor = d.trip ? Math.max(d.trip.nextStopIndex, currentBus?.nextStopIndex ?? 0) : null;
  const dataReady = d.data !== null;
  const todaysTrips = route ? route.schedules.filter((sch) => sch.days.includes(kolkataIsoWeekday(Date.now()))).length : null;

  const nextStop = d.trip
    ? currentBus?.completed ? 'Route complete' : d.stops[cursor ?? 0]?.name ?? currentBus?.nextStopName ?? (live?.loaded ? 'Unavailable' : 'Loading')
    : 'None';
  const eta = d.trip ? shortEta(ownStatus === 'LIVE' ? currentBus?.etaToNextStopS : null) : 'None';

  const mapBuses: MapBus[] = useMemo(
    () =>
      currentBus?.position
        ? [{ id: currentBus.busId, label: currentBus.busCode, lat: currentBus.position.lat, lng: currentBus.position.lng, status: ownStatus }]
        : [],
    [currentBus, ownStatus]
  );

  return (
    <div className="nb-dashboard nb-driver-ops">
      <h1 className="sr-only">Dashboard</h1>
      <ServiceNotices />

      <section className="nb-welcome nb-welcome-driver" aria-labelledby="driver-welcome-heading">
        <div className="nb-welcome-text">
          <h2 id="driver-welcome-heading">Welcome back, {firstName}!</h2>
          <p>{demo ? 'Try a trip with simulated location. Your device GPS stays off.' : d.trip ? 'Keep this tab visible. Park safely before using controls.' : 'Check your route and allow location access before leaving.'}</p>
        </div>
      </section>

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
              You have no bus assigned, so there is no trip to run. The transport office assigns buses. Assignments appear in the notifications below when they are made.
            </p>
          </div>
        </section>
      )}

      {dataReady && a && (
        <div className="nb-duty">
          <section className="nb-panel nb-ops-hero" aria-labelledby="assignment-heading">
            <header className="nb-ops-hero-top">
              <div className="nb-ops-hero-id">
                <p className="nb-eyebrow">Assigned bus</p>
                <h2 id="assignment-heading" className="nb-ops-bus">{a.busCode}</h2>
                <p className="nb-ops-route">
                  {a.routeName} <span className="nb-muted">{a.routeCode}</span>
                </p>
                <Link className="nb-ops-bus-link" to={p('/driver/bus')}>Open My Bus · {a.busCode}</Link>
              </div>
              <TripBadge live={Boolean(d.trip)} label={d.trip ? 'TRIP IN PROGRESS' : 'NO ACTIVE TRIP'} />
            </header>
            {route && route.stops.length > 0 && (
              <div className="nb-duty-line">
                <span><small>Start</small>{route.stops[0]!.name}</span>
                <span className="nb-duty-count">{cursor === null
                  ? `${route.stops.length} stops`
                  : `${Math.min(cursor, route.stops.length)} / ${route.stops.length} reached`}</span>
                <span><small>Finish</small>{route.stops[route.stops.length - 1]!.name}</span>
                {cursor !== null && <progress aria-label="Stops reached" max={route.stops.length} value={Math.min(cursor, route.stops.length)} />}
              </div>
            )}
            <dl className="nb-ops-facts">
              <div>
                <dt>{d.trip ? 'Next stop' : 'Assignment'}</dt>
                <dd>{d.trip ? nextStop : a.acknowledgedAt ? 'Confirmed' : 'Review My Bus'}</dd>
              </div>
              <div>
                <dt>{d.trip ? 'ETA' : 'Seats'}</dt>
                <dd>{d.trip ? eta : d.data?.bus?.capacity ?? 'Unknown'}{ownStatus === 'LIVE' && currentBus?.forecast && ' · Low confidence'}</dd>
              </div>
              <div>
                <dt>Today&apos;s Trips</dt>
                <dd>{todaysTrips === null ? 'Loading' : String(todaysTrips)}</dd>
              </div>
              <div>
                <dt>Live status</dt>
                <dd><StatusBadge status={ownStatus} /></dd>
              </div>
            </dl>
            {d.trip && (
              <p className="nb-trip-since">
                Trip active since {formatKolkataTime(d.trip.startedAt)}
                {d.trip.source === 'simulated' ? ' · SIMULATED GPS (development)' : ''}
              </p>
            )}
          </section>
          <TripActions key={a.id} />
        </div>
      )}

      <div className="nb-ops-grid">
        <section className="nb-panel nb-map-panel nb-ops-map" aria-labelledby="live-heading">
          <PanelHead
            tone="yellow"
            icon="pin"
            title="Live Trip & Location"
            id="live-heading"
            right={a ? <StatusBadge status={ownStatus} /> : undefined}
          />
          {a && route ? (
            <>
              <p className="nb-ops-route-note">
                Showing <strong>{route.name}</strong>. Only your assigned route is available.
              </p>
              {live?.error && <p className="nb-alert nb-alert-error" role="alert">{live.error}</p>}
              <LiveMap stops={route.stops} buses={mapBuses} label={`Live map for ${route.name}`} selectedId={a.busId} recenterControl />
              <p className="nb-fineprint">
                {currentBus?.position
                  ? `Bus position from GPS. Status: ${STATUS_LABEL[ownStatus]}. ${connectionText(d.telemetry)}`
                  : 'No GPS position yet. The bus is not drawn until the driver shares a valid location.'}
              </p>
            </>
          ) : (
            <p className="nb-empty">The map appears once a bus and route are assigned.</p>
          )}
        </section>

        <div className="nb-ops-side">
          {a && route && <RouteProgress stops={d.stops.length ? d.stops : route.stops} nextStopIndex={cursor} />}
          {a && <GpsAndPassengers />}
        </div>
      </div>

      <AssignmentNotifications />
      <div className="nb-ops-secondary">
        <QuickActions />
        <RecentAnnouncements announcements={d.announcements} error={d.announcementsError} isRead={d.isRead} markRead={d.markRead} />
      </div>
    </div>
  );
}

/** The primary action for the trip. One clear start or end control, plus the status update while a trip runs. */
function TripActions() {
  const demo = useIsDemo();
  const d = useDriver();
  const a = d.data?.assignment ?? null;
  const [scheduleId, setScheduleId] = useState('');
  const todaysDepartures = d.data?.route?.schedules.filter((entry) => entry.days.includes(kolkataIsoWeekday(Date.now()))) ?? [];
  const selectedDeparture = todaysDepartures.find(entry => String(entry.id) === scheduleId);
  const canStart = Boolean(a) && !d.trip && !d.busy && d.data !== null;

  let hint: string;
  if (demo) hint = d.trip ? 'Demo dashboards receive simulations from this tab.' : 'Start a trip to demonstrate movement on the route.';
  else if (d.trip) hint = 'Students see accepted locations. Locking your screen or switching tabs may pause GPS.';
  else if (d.busy) hint = 'Starting…';
  else hint = 'Choose a departure if scheduled. Start while parked and wait for a server receipt.';

  return (
    <section className="nb-panel nb-ops-actions" aria-labelledby="actions-title">
      <h2 id="actions-title" className="nb-card-title">Trip Controls</h2>
      {d.trip && <DeliveryStrip />}
      {!d.trip && canStart && todaysDepartures.length > 0 && (
        <label className="nb-field nb-ops-schedule">
          <span>Published departure</span>
          <select value={selectedDeparture?.id ?? ''} onChange={(event) => setScheduleId(event.target.value)}>
            <option value="">Unscheduled trip</option>
            {todaysDepartures.map((entry) => <option key={entry.id} value={entry.id}>{entry.departureTime} IST</option>)}
          </select>
        </label>
      )}
      <div className="nb-ops-actions-row">
        {!d.trip ? (
          <button
            type="button"
            className="nb-btn nb-btn-go nb-ops-primary"
            aria-label={demo ? "Start simulated trip" : "Start trip and share location"}
            disabled={!canStart}
            onClick={() => void d.startTrip(demo ? 'simulated' : 'production', selectedDeparture?.id)}
          >
            <Icon name="play" size={22} /> {demo ? 'Start simulated trip' : 'Start Trip'}
          </button>
        ) : (
          <button type="button" className="nb-btn nb-btn-danger nb-ops-primary" disabled={d.busy} onClick={() => d.openDialog('end')}>
            <Icon name="stop" size={22} /> End Trip
          </button>
        )}
        {d.trip && (
          <button type="button" className="nb-btn nb-ops-secondary-action" onClick={() => d.openDialog('status')}>
            <Icon name="refresh" size={20} /> Update Status
          </button>
        )}
      </div>
      <p className="nb-muted nb-ops-hint" role="status">
        {!a && d.data !== null ? 'Start is unavailable until a bus is assigned.' : hint}
      </p>
      {!demo && d.simulationAllowed && !d.trip && a && d.data?.route && (
        <button type="button" className="nb-btn nb-btn-quiet nb-ops-sim" onClick={() => void d.startTrip('simulated')} disabled={d.busy}>
          Start simulated trip (dev only)
          <span className="sr-only"> Uses a simulated route, not GPS. Available only in development.</span>
        </button>
      )}
    </section>
  );
}

/** Device fixes and server receipts can age independently. No timer in the live region. */
function DeliveryStrip() {
  const demo = useIsDemo();
  const { telemetry: t, trip } = useDriver();
  const thresholds = useThresholds();
  const blocked = ['denied', 'unsupported', 'insecure'].includes(t.permission);
  const confirmed = t.lastSuccessAgeS !== null && t.lastSuccessAgeS <= thresholds.liveMaxAgeS;
  const receipt = !t.online ? 'Offline' : t.connection === 'offline' ? 'Unreachable'
    : t.connection === 'retrying' ? 'Retrying' : t.connection === 'sending' ? 'Sending'
    : confirmed ? 'Received' : t.lastSuccessAgeS !== null ? 'Stale' : 'Waiting';
  const gps = t.permission === 'denied' ? 'Denied' : blocked ? 'Unavailable' : t.gpsFault ? 'No signal' : t.fixStale && t.fix ? 'Stale'
    : !t.fix ? 'Waiting' : t.fix.accuracyM > thresholds.poorAccuracyM ? 'Weak' : 'Acquired';
  return (
    <div className="nb-duty-signals">
      <div className={gps === 'Acquired' ? 'is-confirmed' : ''}>{trip?.source === 'simulated' ? 'Simulation' : 'Device GPS'}<strong>{gps}</strong></div>
      <div className={receipt === 'Received' ? 'is-confirmed' : ''}>{demo ? 'Demo workspace' : 'Server'}<strong>{receipt}</strong></div>
    </div>
  );
}

/** Stop-by-stop progress. Passed, next and upcoming are labelled in words, so colour is never the only signal. */
function RouteProgress({ stops, nextStopIndex }: { stops: { name: string }[]; nextStopIndex: number | null }) {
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
      <ol className="nb-timeline" aria-label="Route stops in order">
        {stops.map((stop, index) => {
          const state = nextStopIndex === null ? 'upcoming' : index < nextStopIndex ? 'passed' : index === nextStopIndex ? 'next' : 'upcoming';
          // Stop state is shown only while a trip runs. Before that, the list is plain: no repeated labels.
          const word = nextStopIndex === null ? null : state === 'passed' ? 'Passed' : state === 'next' ? 'Next' : 'Upcoming';
          return (
            <li key={`${index}-${stop.name}`} className={`nb-timeline-item is-${state}`} aria-current={state === 'next' ? 'step' : undefined}>
              <span className="nb-timeline-dot" aria-hidden="true" />
              <span className="nb-timeline-name">{stop.name}</span>
              {word && <span className="nb-timeline-word">{word}</span>}
            </li>
          );
        })}
      </ol>
    </section>
  );
}

/** Live GPS state and passenger count. Permission problems are stated in words with the next step. */
function GpsAndPassengers() {
  const d = useDriver();
  const live = useLiveRoute();
  const a = d.data?.assignment ?? null;
  const ownBus = a && live ? live.buses.find((b) => b.busId === a.busId) ?? null : null;
  const reported = d.trip && ownBus?.tripId === d.trip.id ? ownBus.passengerCount : null;
  const t = d.telemetry;
  const thresholds = useThresholds();
  const deliveryLate = t.lastSuccessAgeS !== null && t.lastSuccessAgeS > thresholds.liveMaxAgeS;
  const blocked = t.permission === 'denied' || t.permission === 'unsupported' || t.permission === 'insecure';
  return (
    <section className="nb-panel nb-ops-gps" aria-labelledby="gps-heading">
      <PanelHead tone="sky" icon="navigate" title="GPS and passengers" id="gps-heading" />
      <div className="nb-panel-body">
        {d.trip && blocked && !t.notice && (
          <p className="nb-alert nb-alert-error" role="alert">
            Location is not being shared. {permissionText(t)}. Check your browser settings while parked.
          </p>
        )}
        {d.trip && t.notice && <p className="nb-alert nb-alert-warn" role="status">{t.notice}</p>}
        {d.trip && !blocked && !t.notice && (deliveryLate || !t.online) && (
          <p className="nb-alert nb-alert-warn" role="status">
            Delivery interrupted. Park safely before checking signal and location permission. Keep this tab visible.
          </p>
        )}
        <div className="telemetry">
          <dl className="nb-gps-facts">
            <dt>Permission</dt>
            <dd>{d.trip ? permissionText(t) : 'Checked at start'}</dd>
            <dt>GPS</dt>
            <dd>{d.trip ? gpsSummary(t) : 'Off until trip starts'}</dd>
            <dt>Connection</dt>
            <dd><span role="status">{d.trip ? connectionText(t) : 'No transmission'}</span></dd>
            {d.trip && <>
              <dt>Server delivery</dt>
              <dd>{t.lastSuccessAgeS === null ? 'Awaiting first accepted fix' : `Last accepted ${t.lastSuccessAgeS}s ago`}</dd>
            </>}
          </dl>
        </div>
        {d.trip ? (
          <OccupancyForm key={d.trip.id} tripId={d.trip.id} capacity={d.data?.bus?.capacity ?? 0} passengers={reported ?? null} />
        ) : (
          <p className="nb-muted nb-ops-hint">Passenger count can be updated once a trip starts.</p>
        )}
      </div>
    </section>
  );
}

/** Persistent assignment notifications. They are read from the server, so they are still here after the driver was offline. */
function AssignmentNotifications() {
  const { notifications: n } = useDriver();
  const items = n.items;
  return (
    <section id="driver-notifications" className="nb-panel nb-driver-notifications" aria-labelledby="notifications-heading">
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
          <p className="nb-empty" role="status">No assignment notifications yet. You will see one here when the transport office assigns you a bus.</p>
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

function QuickActions() {
  const p = usePath();
  const d = useDriver();
  return (
    <section className="nb-panel nb-driver-actions" aria-labelledby="actions-heading">
      <PanelHead tone="yellow" icon="zap" title="Quick Actions" id="actions-heading" />
      <div className="nb-tiles nb-tiles-3">
        <Link to={p('/driver/live-location')} className="nb-tile">
          <Icon name="navigate" size={26} />
          <span>Share Live Location</span>
        </Link>
        <button type="button" className="nb-tile" onClick={() => d.openDialog('update')}>
          <Icon name="megaphone" size={26} />
          <span>Send update</span>
        </button>
        <button type="button" className="nb-tile" onClick={() => d.openDialog('issue')}>
          <Icon name="alert" size={26} />
          <span>Report issue</span>
        </button>
      </div>
    </section>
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
