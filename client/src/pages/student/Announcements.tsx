import { formatKolkataTime } from '@campusbus/shared';
import { useStudent } from '../../components/student/StudentLayout';

export function StudentAnnouncementsPage() {
  const { announcements, announcementsError, unreadCount, isRead, markRead } = useStudent();
  const unreadIds = (announcements ?? []).filter((a) => !isRead(a.id)).map((a) => a.id);

  return (
    <section className="nb-page" aria-labelledby="announcements-title">
      <div className="nb-page-head">
        <div>
          <h1 id="announcements-title" className="nb-page-title">Announcements</h1>
          <p className="nb-muted">Route changes, delays, cancelled and extra trips, and campus transport notices.</p>
        </div>
        {unreadCount > 0 && (
          <button type="button" className="nb-btn" onClick={() => markRead(unreadIds)}>
            Mark all as read ({unreadCount})
          </button>
        )}
      </div>

      {announcementsError && <p className="nb-alert nb-alert-error" role="alert">Announcements could not load: {announcementsError}</p>}
      {announcements === null && !announcementsError && <p className="nb-loading-line" role="status">Loading announcements…</p>}
      {announcements?.length === 0 && <p className="nb-empty">Nothing posted.</p>}

      <ul className="nb-stack" aria-label="Announcements">
        {announcements?.map((a) => {
          const read = isRead(a.id);
          return (
            <li key={a.id} className={`nb-card nb-announcement${a.severity === 'alert' ? ' nb-card-alert' : ''}${read ? '' : ' unread'}`}>
              <div className="nb-announcement-head">
                <h2 className="nb-card-title">
                  {!read && <span className="nb-dot" aria-hidden="true" />}
                  {a.title}
                  {!read && <span className="sr-only"> (unread)</span>}
                </h2>
                <div className="nb-tags">
                  {a.severity === 'alert' && <span className="nb-tag nb-tag-pink">Alert</span>}
                  {read ? <span className="nb-tag">Read</span> : <span className="nb-tag nb-tag-yellow">New</span>}
                </div>
              </div>
              <p className="nb-announcement-body">{a.body}</p>
              <div className="nb-announcement-foot">
                <time dateTime={a.createdAt} className="nb-muted">{formatKolkataTime(a.createdAt)}</time>
                {!read && (
                  <button type="button" className="nb-link-btn" onClick={() => markRead([a.id])}>
                    Mark as read<span className="sr-only"> {a.title}</span>
                  </button>
                )}
              </div>
            </li>
          );
        })}
      </ul>
    </section>
  );
}
