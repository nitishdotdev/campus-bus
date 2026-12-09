import { ServiceNotices } from '../../components/ServiceNotices';
import { useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import { formatKolkataTime, STATUS_LABEL, type TrackingStatus } from '@campusbus/shared';
import { api } from '../../lib/api';
import type { DriverNotificationDto } from '../../lib/driverNotifications';
import { useAuth } from '../../lib/auth';
import { kolkataIsoWeekday, type AnnouncementDto } from '../../lib/studentData';
import { useDriver, useLiveRoute } from '../../components/driver/DriverLayout';
import { BannerArt, Icon, type IconName } from '../../components/student/Icons';
import { LiveMap, type MapBus } from '../../components/LiveMap';
import { StatusBadge } from '../../components/StatusBadge';
import { PanelHead, TripBadge, connectionText, gpsSummary, permissionText, shortEta } from '../../components/driver/DriverParts';


export function DriverDashboard() {
  const { user } = useAuth();
  const d = useDriver();
  const live = useLiveRoute();
  const a = d.data?.assignment ?? null;
  const route = d.data?.route ?? null;
  const firstName = user?.fullName.split(' ')[0] ?? 'Driver';

  const ownBus = a && live ? live.buses.find((b) => b.busId === a.busId) ?? null : null;
  const ownStatus: TrackingStatus = ownBus && live ? live.statusOf(ownBus) : 'SCHEDULED';
  const today = kolkataIsoWeekday(Date.now());
  const todaysTrips = route ? route.schedules.filter((s) => s.days.includes(today)).length : null;
  const dataReady = d.data !== null;

  const currentBus = ownBus?.tripId === d.trip?.id ? ownBus : null;
  const nextStop = d.trip
    ? currentBus?.nextStopName ?? d.stops[d.trip.nextStopIndex]?.name ?? (live?.loaded ? 'Unavailable' : 'Loading')
    : 'None';
  const eta = d.trip ? shortEta(ownStatus === 'LIVE' ? currentBus?.etaToNextStopS : null) : 'None';

  const mapBuses: MapBus[] = useMemo(
    () =>
      ownBus?.position
        ? [{ id: ownBus.busId, label: ownBus.busCode, lat: ownBus.position.lat, lng: ownBus.position.lng, status: ownStatus }]
        : [],
    [ownBus, ownStatus]
  );

  return (
    <div className="nb-dashboard">
      <h1 className="sr-only">Dashboard</h1>
      <ServiceNotices />

      <section className="nb-welcome nb-welcome-driver" aria-labelledby="welcome-heading">
        <div className="nb-welcome-text">
          <h2 id="welcome-heading">Welcome back, {firstName}! <span aria-hidden="true">👋</span></h2>
          <p>Manage your trips, share your live location and keep students updated.</p>
        </div>
        <BannerArt />
      </section>

      {d.loadError && <p className="nb-alert nb-alert-error" role="alert">Your assignment could not load: {d.loadError}</p>}

      <section className="nb-stats nb-driver-stats" aria-label="Today at a glance">
        <StatCard tone="yellow" icon="bus" label="My Bus" hint={a ? `${a.routeName}` : 'No bus assigned'} to="/driver/bus" value={a ? a.busCode : null} ready={dataReady} />
        <StatCard tone="green" icon="route" label="Today's Trips" hint="Scheduled departures today (IST)" to="/driver/trips" value={todaysTrips === null ? null : String(todaysTrips)} ready={dataReady} />
        <StatCard tone="pink" icon="pin" label="Next Stop" hint={d.trip ? 'From live GPS progress' : 'Shown during a trip'} to="/driver/live-location" value={nextStop} ready={dataReady} />
        <StatCard tone="blue" icon="clock" label="ETA" hint={d.trip ? 'To the next stop' : 'Shown during a trip'} to="/driver/live-location" value={eta} ready={dataReady} />
      </section>

      {!dataReady && !d.loadError && <p className="nb-loading-line" role="status">Loading your assignment…</p>}
      {dataReady && !a && (
        <section className="nb-panel" aria-labelledby="no-bus-title">
          <div className="nb-panel-body">
            <h2 id="no-bus-title" className="nb-card-title">No bus assigned yet</h2>
            <p className="nb-empty" role="status">You have no bus assigned. Contact the transport office to be assigned a bus.</p>
          </div>
        </section>
      )}

      <AssignmentNotifications />

      <div className="nb-driver-panels">
        <TripControls />
        <section className="nb-panel nb-map-panel nb-driver-map" aria-labelledby="live-heading">
          <PanelHead
            tone="yellow"
            icon="pin"
            title="Live Trip & Location"
            id="live-heading"
            right={a ? <StatusBadge status={ownStatus} /> : undefined}
          />
          {a && route ? (
            <>
              <div className="nb-assigned-route">
                <label htmlFor="driver-assigned-route">Campus route</label>
                <select id="driver-assigned-route" disabled aria-describedby="driver-route-note"><option>{route.name}</option></select>
                <p id="driver-route-note" className="nb-muted">Only your assigned route is available.</p>
              </div>
              {live?.error && <p className="nb-alert nb-alert-error" role="alert">{live.error}</p>}
              <LiveMap stops={route.stops} buses={mapBuses} label={`Live map for ${route.name}`} selectedId={a.busId} recenterControl />
              <p className="nb-fineprint">
                {ownBus?.position
                  ? `Bus position from GPS. Status: ${STATUS_LABEL[ownStatus]}. ${connectionText(d.telemetry)}`
                  : 'No GPS position yet. The bus is not drawn until the driver shares a valid location.'}
              </p>
            </>
          ) : (
            <p className="nb-empty">The map appears once a bus and route are assigned.</p>
          )}
        </section>

        <section className="nb-panel nb-current-trip" aria-labelledby="current-trip-heading">
          <PanelHead
            tone="green"
            icon="bus"
            title="Current Trip"
            id="current-trip-heading"
            right={<TripBadge live={Boolean(d.trip)} label={d.trip ? 'IN PROGRESS' : 'NO ACTIVE TRIP'} />}
          />
          {!a && <p className="nb-empty">No bus assigned, so no trip can be shown.</p>}
          {a && route && (
            <div className="nb-trip-body">
              {!d.trip && <p className="nb-empty">No active trip. Start a trip from Trip Controls when the bus is ready.</p>}
              {d.trip && d.data?.bus && <OccupancyForm key={d.trip.id} tripId={d.trip.id} capacity={d.data.bus.capacity} passengers={currentBus?.passengerCount ?? null} />}
              <ol className="nb-trip-route" aria-label="Route">
                <li>{route.stops[0]?.name ?? 'Origin unavailable'} <span className="nb-muted">Origin</span></li>
                <li>{route.stops[route.stops.length - 1]?.name ?? 'Destination unavailable'} <span className="nb-muted">Destination</span></li>
              </ol>
              <dl className="nb-trip-facts">
                <div>
                  <dt><Icon name="pin" size={18} /> Next stop</dt>
                  <dd>{nextStop}</dd>
                </div>
                <div>
                  <dt><Icon name="clock" size={18} /> ETA</dt>
                  <dd>{eta}</dd>
                </div>
              </dl>
              {d.trip && (
                <p className="nb-trip-since">
                  Trip active since {formatKolkataTime(d.trip.startedAt)}
                  {d.trip.source === 'simulated' ? ' · SIMULATED GPS (development)' : ''}
                </p>
              )}
              {d.trip && (
                <div className="telemetry" aria-live="polite">
                  <dl className="nb-gps-facts">
                    <dt>Permission</dt>
                    <dd>{permissionText(d.telemetry)}</dd>
                    <dt>GPS</dt>
                    <dd>{gpsSummary(d.telemetry)}</dd>
                    <dt>Connection</dt>
                    <dd>{connectionText(d.telemetry)}</dd>
                  </dl>
                </div>
              )}
              {d.trip && d.telemetry.notice && <p className="nb-alert nb-alert-warn" role="status">{d.telemetry.notice}</p>}
              <div className="nb-trip-actions">
                <button type="button" className="nb-btn nb-btn-danger" disabled={!d.trip || d.busy} onClick={() => d.openDialog('end')}>
                  <Icon name="stop" size={18} /> End Trip
                </button>
                <button type="button" className="nb-btn" disabled={!d.trip} onClick={() => d.openDialog('status')}>
                  <Icon name="refresh" size={18} /> Update Status
                </button>
              </div>
            </div>
          )}
        </section>
        <QuickActions />
        <RecentAnnouncements announcements={d.announcements} error={d.announcementsError} isRead={d.isRead} markRead={d.markRead} />
      </div>
    </div>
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
          <Link className="nb-btn nb-btn-yellow" to="/driver/bus">View current assignment</Link>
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

function TripControls() {
  const d = useDriver();
  const a = d.data?.assignment ?? null;
  const [scheduleId, setScheduleId] = useState('');
  const todaysDepartures = d.data?.route?.schedules.filter((entry) => entry.days.includes(kolkataIsoWeekday(Date.now()))) ?? [];
  const canStart = Boolean(a) && !d.trip && !d.busy && d.data !== null;
  return (
    <section className="nb-panel nb-driver-controls" aria-labelledby="controls-heading">
      <PanelHead tone="sky" icon="play" title="Trip Controls" id="controls-heading" />
      {canStart && todaysDepartures.length > 0 && <label className="nb-field">
        <span>Published departure</span>
        <select value={scheduleId} onChange={(event) => setScheduleId(event.target.value)}>
          <option value="">Unscheduled trip</option>
          {todaysDepartures.map((entry) => <option key={entry.id} value={entry.id}>{entry.departureTime} IST</option>)}
        </select>
      </label>}
      <div className="nb-control-grid">
        <button
          type="button"
          className="nb-btn nb-btn-go"
          aria-label="Start trip and share location"
          disabled={!canStart}
          onClick={() => void d.startTrip('production', Number(scheduleId) || undefined)}
        >
          <Icon name="play" size={20} /> Start Trip
        </button>
        <button type="button" className="nb-btn" disabled aria-describedby="pause-note">
          <Icon name="pause" size={20} /> Pause Trip
        </button>
        <button type="button" className="nb-btn" disabled aria-describedby="pause-note">
          <Icon name="play" size={20} /> Resume Trip
        </button>
        <button type="button" className="nb-btn nb-btn-danger" disabled={!d.trip || d.busy} onClick={() => d.openDialog('end')}>
          <Icon name="stop" size={20} /> End Trip
        </button>
      </div>
      <p id="pause-note" className="nb-fineprint">
        Pause and resume are unavailable. The trip has no paused state and GPS sharing continues until the trip ends.
      </p>
      {!a && d.data !== null && <p className="nb-muted">Start is unavailable until a bus is assigned.</p>}
      {d.simulationAllowed && !d.trip && a && d.data?.route && (
        <button type="button" className="nb-btn nb-btn-quiet" onClick={() => void d.startTrip('simulated')} disabled={d.busy}>
          Start simulated trip (dev only)
          <span className="sr-only"> Uses a simulated route, not GPS. Available only in development.</span>
        </button>
      )}
    </section>
  );
}

function QuickActions() {
  const d = useDriver();
  return (
    <section className="nb-panel nb-driver-actions" aria-labelledby="actions-heading">
      <PanelHead tone="yellow" icon="zap" title="Quick Actions" id="actions-heading" />
      <div className="nb-tiles nb-tiles-3">
        <Link to="/driver/live-location" className="nb-tile">
          <Icon name="navigate" size={26} />
          <span>Share Live Location</span>
        </Link>
        <button type="button" className="nb-tile" onClick={() => d.openDialog('update')}>
          <Icon name="megaphone" size={26} />
          <span>Send Update</span>
        </button>
        <button type="button" className="nb-tile" onClick={() => d.openDialog('issue')}>
          <Icon name="alert" size={26} />
          <span>Report Issue</span>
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
  return (
    <section className="nb-panel nb-driver-announcements" aria-labelledby="announcements-heading">
      <PanelHead
        tone="pink"
        icon="megaphone"
        title="Recent Announcements"
        id="announcements-heading"
        right={<Link to="/driver/announcements" className="nb-viewall">View All <span aria-hidden="true">→</span></Link>}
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

function StatCard({
  tone,
  icon,
  label,
  hint,
  value,
  ready,
  to
}: {
  tone: 'yellow' | 'green' | 'pink' | 'blue';
  icon: IconName;
  label: string;
  hint: string;
  value: string | null;
  ready: boolean;
  to: string;
}) {
  const shown = !ready ? 'Loading' : value ?? 'Unavailable';
  return (
    <Link to={to} className={`nb-stat nb-tone-${tone}`}>
      <Icon name={icon} size={28} />
      <span className="nb-stat-text">
        <span className="nb-stat-label">{label}</span>
        <span className={`nb-stat-value${ready && value !== null ? '' : ' nb-stat-muted'}`}>{shown}</span>
        <span className="nb-stat-hint">{hint}</span>
      </span>
    </Link>
  );
}

function OccupancyForm({ tripId, capacity, passengers }: { tripId: number; capacity: number; passengers: number | null }) {
  const [entered, setEntered] = useState('');
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState('');
  return (
    <form className="nb-toolbar" onSubmit={async (event) => {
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
      <button className="nb-btn" disabled={busy} type="submit">Update occupancy</button>
      {message && <p role="status">{message}</p>}
    </form>
  );
}
