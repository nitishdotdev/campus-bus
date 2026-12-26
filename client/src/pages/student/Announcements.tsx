import { Icon } from '../../components/student/Icons';
import { useIsDemo } from '../../lib/rolePath';
import { useState } from 'react';
import { formatKolkataDateTime } from '@campusbus/shared';
import { useStudent } from '../../components/student/StudentLayout';

export function StudentAnnouncementsPage() {
  const demo = useIsDemo();
  const { announcements, announcementsError, unreadCount, isRead, markRead } = useStudent();
  const [filter, setFilter] = useState('all');
  const visible = announcements?.filter(item => filter === 'all' ||
    (filter === 'alerts' ? item.severity === 'alert' : !isRead(item.id)));
  const unreadIds = (announcements ?? []).filter((a) => !isRead(a.id)).map((a) => a.id);

  return (
    <section className="nb-page" aria-labelledby="announcements-title">
      <div className="nb-page-head">
        <div>
          <h1 id="announcements-title" className="nb-page-title">Announcements</h1>
          {!demo && <p>Stay updated with the latest transport notices and important information.</p>}
        </div>
        {unreadCount > 0 && (
          <button type="button" className="nb-btn" onClick={() => markRead(unreadIds)}>
            Mark all as read ({unreadCount})
          </button>
        )}
      </div>

      <div className="nb-route-actions" role="group" aria-label="Filter announcements">
        {(['all', 'unread', 'alerts'] as const).map(value =>
          <button type="button" className="nb-btn" key={value} aria-pressed={filter === value} onClick={() => setFilter(value)}>
            {{ all: 'All updates', unread: 'Unread', alerts: 'Alerts' }[value]}
            {!demo && announcements && value !== 'all' && ` (${value === 'alerts' ? announcements.filter(a => a.severity === 'alert').length : unreadCount})`}
          </button>)}
      </div>
      {announcements && <span className="sr-only" role="status">{visible?.length} announcements shown</span>}
      {announcementsError && <p className="nb-alert nb-alert-error" role="alert">Announcements could not load: {announcementsError}</p>}
      {announcements === null && !announcementsError && <p className="nb-loading-line" role="status">Loading announcements…</p>}
      {announcements?.length === 0 && <p className="nb-empty">Nothing posted.</p>}

      {Boolean(announcements?.length) && !visible?.length && <p role="status" className="nb-empty">{filter === 'alerts' ? 'No current alerts.' : 'No unread announcements.'}</p>}
      <ul className="nb-stack" aria-label="Announcements">
        {visible?.map((a) => {
          const read = isRead(a.id);
          return (
            <li key={a.id} className={`nb-card nb-announcement${a.severity === 'alert' ? ' nb-card-alert' : ''}${read ? '' : ' unread'}`}>
              <div className="nb-announcement-head">
                {!demo && <Icon name={a.severity === 'alert' ? 'alert' : 'megaphone'} />}
                <h2 className="nb-card-title">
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
                <time dateTime={a.createdAt} className="nb-muted">{formatKolkataDateTime(a.createdAt)}</time>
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
