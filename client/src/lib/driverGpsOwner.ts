import { useEffect, useState } from 'react';

type Ownership = 'checking' | 'standby' | 'owner';

/**
 * Within one browser, only the owner of this trip's lock should acquire GPS.
 * Queue the next tab instead of polling. Web Locks are an optimization, never
 * authorization: the API still checks ownership and ordering across devices.
 */
export function useDriverGpsOwner(tripId: number | null, refresh: () => void): Ownership {
  const [lease, setLease] = useState<{ id: number; status: Ownership } | null>(null);
  useEffect(() => {
    if (tripId === null || typeof navigator.locks?.request !== 'function') return;
    const locks = navigator.locks;
    const key = `campusbus:driver:gps:${tripId}`;
    let controller: AbortController | null = null;

    function release() {
      controller?.abort();
      controller = null;
      setLease(null);
    }

    const acquire = () => {
      if (controller) return;
      controller = new AbortController();
      const { signal } = controller;
      let queued = false;
      const delayed = window.setTimeout(() => {
        queued = true;
        setLease({ id: tripId, status: 'standby' });
      }, 500);
      signal.addEventListener('abort', () => clearTimeout(delayed), { once: true });

      void locks.request(key, { signal }, async () => {
        clearTimeout(delayed);
        if (signal.aborted) return;
        // The prior sender may have moved the sequence on while we waited.
        if (queued) refresh();
        setLease({ id: tripId, status: 'owner' });
        await new Promise<void>(resolve => signal.addEventListener('abort', () => resolve(), { once: true }));
      }).catch(() => {
        clearTimeout(delayed);
        // Browsers can expose the API but deny access in private contexts.
        if (!signal.aborted) setLease({ id: tripId, status: 'owner' });
      });
    };

    acquire();
    window.addEventListener('pagehide', release);
    window.addEventListener('pageshow', acquire);
    return () => {
      window.removeEventListener('pagehide', release);
      window.removeEventListener('pageshow', acquire);
      release();
    };
  }, [tripId, refresh]);
  if (tripId === null || typeof navigator.locks?.request !== 'function') return 'owner';
  return lease?.id === tripId ? lease.status : 'checking';
}
