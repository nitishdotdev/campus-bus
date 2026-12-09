import { useCallback, useEffect, useRef, useState } from 'react';
import { ApiError, api } from './api';
import { ASSIGNMENT_CHANGED_EVENT } from './live';

export interface DriverNotificationDto {
  id: number;
  kind: 'assigned' | 'revoked';
  busCode: string;
  routeName: string;
  firstStop: string | null;
  lastStop: string | null;
  createdAt: string;
  readAt: string | null;
  assignmentId: number;
  /** False once the assignment has ended. Such an item must not link to a current assignment. */
  assignmentActive: boolean;
}

export interface DriverNotifications {
  /** null until the first list has loaded. */
  items: DriverNotificationDto[] | null;
  unreadCount: number;
  loading: boolean;
  /** Set when the list could not be loaded. */
  loadError: string | null;
  /** Set when a read action failed. */
  actionError: string | null;
  busy: boolean;
  reload: () => void;
  markRead: (id: number) => Promise<void>;
  markAllRead: () => Promise<void>;
}

interface ListResponse {
  items: DriverNotificationDto[];
  unreadCount: number;
}

/**
 * The signed-in driver's persistent assignment notifications. The list is read from the server on
 * every sign-in, so notifications created while the driver was offline appear on their own. It also
 * reloads on each assignment event and when the browser comes back online, which covers events that
 * were missed while the socket was down.
 */
export function useDriverNotifications(): DriverNotifications {
  const [items, setItems] = useState<DriverNotificationDto[] | null>(null);
  const [unreadCount, setUnreadCount] = useState(0);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  // Only the newest request may write state, so a slow older response cannot replace a newer list.
  const latest = useRef(0);

  const load = useCallback(async () => {
    const request = ++latest.current;
    setLoading(true);
    try {
      const r = await api<ListResponse>('GET', '/api/driver/notifications');
      if (request !== latest.current) return;
      setItems(r.items);
      setUnreadCount(r.unreadCount);
      setLoadError(null);
    } catch (err) {
      if (request !== latest.current) return;
      setLoadError(err instanceof ApiError ? err.message : 'Could not load notifications.');
    } finally {
      if (request === latest.current) setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();
    const refresh = () => void load();
    window.addEventListener(ASSIGNMENT_CHANGED_EVENT, refresh);
    window.addEventListener('online', refresh);
    return () => {
      window.removeEventListener(ASSIGNMENT_CHANGED_EVENT, refresh);
      window.removeEventListener('online', refresh);
    };
  }, [load]);

  const runAction = useCallback(
    async (path: string, failure: string) => {
      setBusy(true);
      setActionError(null);
      try {
        await api('POST', path);
        await load();
      } catch (err) {
        setActionError(err instanceof ApiError ? err.message : failure);
        // The server may have changed state before the failure, so the list is refreshed either way.
        await load();
      } finally {
        setBusy(false);
      }
    },
    [load]
  );

  const markRead = useCallback(
    (id: number) => runAction(`/api/driver/notifications/${id}/read`, 'Could not mark the notification as read.'),
    [runAction]
  );

  const markAllRead = useCallback(
    () => runAction('/api/driver/notifications/read-all', 'Could not mark notifications as read.'),
    [runAction]
  );

  return { items, unreadCount, loading, loadError, actionError, busy, reload: () => void load(), markRead, markAllRead };
}
