import { useState } from 'react';
import { formatKolkataDateTime } from '@campusbus/shared';
import { useDriver } from '../../components/driver/DriverLayout';

/** Announcements for drivers. Read state is kept per browser, as it is for students. */
export function DriverAnnouncementsPage() {
  const { announcements, announcementsError, unreadCount, isRead, markRead } = useDriver();
  const [alertsOnly, setAlertsOnly] = useState(false);
  const visible = announcements?.filter(a => !alertsOnly || a.severity === 'alert');
  const unreadIds = (announcements ?? []).filter((a) => !isRead(a.id)).map((a) => a.id);

  return (
    <section className="nb-page" aria-labelledby="announcements-title">
      <div className="nb-page-head">
        <div>
          <h1 id="announcements-title" className="nb-page-title">Announcements</h1>
          <p className="nb-muted">Route changes, delays and transport notices for drivers.</p>
        </div>
        {unreadCount > 0 && (
          <button type="button" className="nb-btn" onClick={() => markRead(unreadIds)}>
            Mark all as read ({unreadCount})
          </button>
        )}
      </div>

      {announcementsError && <p className="nb-alert nb-alert-error" role="alert">Announcements could not load: {announcementsError}</p>}
      {announcements === null && !announcementsError && <p className="nb-loading-line" role="status">Loading announcements…</p>}
      {announcements?.length === 0 && <p className="nb-empty">No announcements right now.</p>}

      {Boolean(announcements?.length) && <label className="nb-radio">
        <input type="checkbox" checked={alertsOnly} onChange={e => setAlertsOnly(e.target.checked)} />
        Alerts only
      </label>}
      {alertsOnly && visible?.length === 0 && Boolean(announcements?.length) && <p role="status">No active alerts.</p>}
      <ul className="nb-stack" aria-label="Announcements">
        {visible?.map((a) => {
          const read = isRead(a.id);
          return (
            <li key={a.id} className={`nb-card nb-announcement${a.severity === 'alert' ? ' nb-card-alert' : ''}${read ? '' : ' unread'}`}>
              <div className="nb-announcement-head">
                <h2>
                  {!read && <span className="nb-dot" aria-hidden="true" />}
                  {a.title}
                  {!read && <span className="sr-only"> (unread)</span>}
                </h2>
                {a.severity === 'alert' && <span className="nb-tag nb-tag-pink">Alert</span>}
              </div>
              <p>{a.body}</p>
              <div className="nb-announcement-foot">
                <time dateTime={a.createdAt} className="nb-muted">{formatKolkataDateTime(a.createdAt)}</time>
                {!read && (
                  <button type="button" className="nb-link-btn" onClick={() => markRead([a.id])}>Mark as read</button>
                )}
              </div>
            </li>
          );
        })}
      </ul>
    </section>
  );
}
