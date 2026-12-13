import { useEffect, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { useApiData } from '../../lib/useApiData';
import { useAuth } from '../../lib/auth';
import { useOperationUpdates } from '../../lib/live';
import { useIsDemo, usePath } from '../../lib/rolePath';

interface Item {
  key: string;
  title: string;
  detail: string;
  href: string;
}

export function TransportNotifications() {
  const p = usePath();
  const demo = useIsDemo();
  const { user } = useAuth();
  const updates = useApiData<{ items: Item[] }>('/api/notifications');
  useOperationUpdates('all', updates.invalidate);
  const seen = useRef<Set<string> | null>(null);
  const [permissionMessage, setPermissionMessage] = useState('');
  const supported = !demo && typeof Notification !== 'undefined' && window.isSecureContext;
  const preferenceKey = `campusbus:browser-notices:${user?.id}`;

  const [enabled, setEnabled] = useState(() => {
    try {
      return supported && Notification.permission === 'granted' && localStorage.getItem(preferenceKey) === 'on';
    } catch { return false; }
  });

  useEffect(() => {
    const timer = setInterval(updates.reload, 15_000);
    return () => clearInterval(timer);
  }, [updates.reload]);

  useEffect(() => {
    const items = updates.data?.items;
    if (!items) return;
    const previous = seen.current;
    seen.current = new Set([...(previous ?? []), ...items.map((item) => item.key)]);
    try {
      if (!previous || !supported || Notification.permission !== 'granted' || localStorage.getItem(preferenceKey) !== 'on') return;
      const incoming = items.filter((item) => !previous.has(item.key));
      if (incoming.length) {
        const tag = `campusbus:${incoming[0]!.key}`;
        if ('serviceWorker' in navigator && navigator.serviceWorker.controller) {
          void navigator.serviceWorker.getRegistration()
            .then((registration) => registration?.showNotification('CampusBus transport update', { tag }))
            .catch(() => undefined);
        } else {
          new Notification('CampusBus transport update', { tag });
        }
      }
    } catch {
      // In-app updates remain available when this browser cannot show notifications.
    }
  }, [updates.data, supported, preferenceKey]);

  return (
    <section className="nb-card nb-ride-updates" aria-labelledby="transport-notices-heading">
      <h2 id="transport-notices-heading">Transport updates</h2>
      {updates.error && <p role="alert">{updates.error}</p>}
      {updates.loading && !updates.data && <p role="status">Loading transport updates…</p>}
      {updates.data?.items.length === 0 && <p>No current updates for your routes.</p>}
      <ul>
        {updates.data?.items.map((item) => <li key={item.key}><Link to={item.href}>{item.title}</Link> · {item.detail}</li>)}
      </ul>
      {supported && <button aria-pressed={enabled} className="nb-btn" type="button" onClick={async () => {
        try {
          if (enabled) {
            setEnabled(false);
            localStorage.removeItem(preferenceKey);
            setPermissionMessage('Browser alerts are off.');
            return;
          }
          const permission = await Notification.requestPermission();
          if (permission === 'granted') {
            localStorage.setItem(preferenceKey, 'on');
            setEnabled(true);
          }
          setPermissionMessage(permission === 'granted' ? 'Browser alerts are on while CampusBus is open.' : 'Browser alerts are unavailable. Updates still appear here.');
        } catch {
          setPermissionMessage('Browser alerts are unavailable. Updates still appear here.');
        }
      }}>Browser alerts · {enabled ? 'On' : 'Off'}</button>}
      {permissionMessage && <p role="status">{permissionMessage}</p>}
      <p><Link to={p('/student/settings')}>Notification settings</Link></p>
    </section>
  );
}
