import { useEffect, useState } from 'react';

function read(key: string | null): Set<number> {
  if (!key) return new Set();
  try {
    const data: unknown = JSON.parse(localStorage.getItem(key) ?? '[]');
    return new Set(Array.isArray(data) ? data.filter(id => Number.isSafeInteger(id) && id > 0) : []);
  } catch {
    return new Set();
  }
}

/** Keep IDs only. All bus details and permission checks still come from the accessible fleet. */
export function useSavedBuses(userId?: number) {
  const key = userId ? `campusbus.savedBuses.v1.${userId}` : null;
  const [state, setState] = useState(() => ({ key, ids: read(key), error: false }));
  useEffect(() => {
    if (!key) return;
    const refresh = () => setState({ key, ids: read(key), error: false });
    const onStorage = (event: StorageEvent) => {
      if (!event.key || event.key === key) refresh();
    };
    refresh();
    window.addEventListener('storage', onStorage);
    return () => window.removeEventListener('storage', onStorage);
  }, [key]);

  function toggle(id: number) {
    if (!key) return;
    const ids = read(key);
    if (ids.has(id)) ids.delete(id);
    else ids.add(id);
    try {
      localStorage.setItem(key, JSON.stringify([...ids]));
      setState({ key, ids, error: false });
    } catch {
      setState(previous => ({ ...previous, error: true }));
    }
  }
  return { ids: state.key === key ? state.ids : new Set<number>(), error: state.error, toggle };
}
