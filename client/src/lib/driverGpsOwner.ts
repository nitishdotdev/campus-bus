import { useEffect, useState } from 'react';

type Ownership = 'checking' | 'standby' | 'owner';
type Lease = { id: number; status: Ownership; lastSeq?: number; signal?: AbortSignal };

/** Acquire only while visible; hiding a tab must not strand GPS in that tab. */
export function startDriverGpsLease(
  locks: LockManager,
  tripId: number,
  visible: () => boolean,
  setLease: (lease: Lease | null) => void,
  getSequence: (tripId: number, signal: AbortSignal) => Promise<number | null>
) {
  const key = `campusbus:driver:gps:${tripId}`;
  let controller: AbortController | null = null;
  let restoring = false;
  function stop() {
    controller?.abort();
    controller = null;
    setLease(null);
  }
  function resume() {
    if (!visible() || controller) return;
    controller = new AbortController();
    const { signal } = controller;
    const delayed = setTimeout(() => setLease({ id: tripId, status: 'standby' }), 500);
    signal.addEventListener('abort', () => clearTimeout(delayed), { once: true });

    void locks.request(key, { signal }, async () => {
      clearTimeout(delayed);
      if (signal.aborted) return;
      setLease({ id: tripId, status: 'checking' });
      // Read the current sequence after acquiring ownership, not when joining
      // the queue. Do not send the first fix using a previous tab's snapshot.
      const lastSeq = await getSequence(tripId, signal);
      if (signal.aborted || lastSeq === null) return;
      setLease({ id: tripId, status: 'owner', lastSeq, signal });
      await new Promise<void>(resolve => signal.addEventListener('abort', () => resolve(), { once: true }));
    }).catch(() => {
      clearTimeout(delayed);
      // Unsupported/private contexts retain the existing non-lock path;
      // server authorization and ordering still apply.
      if (!signal.aborted) setLease({ id: tripId, status: 'owner', signal });
    });
  }
  return {
    resume,
    pagehide: () => { restoring = true; stop(); },
    pageshow: () => { restoring = false; resume(); },
    visibilitychange: () => {
      if (!visible()) stop();
      else if (!restoring) resume();
    },
    stop
  };
}

export function useDriverGpsOwner(
  tripId: number | null,
  getSequence: (tripId: number, signal: AbortSignal) => Promise<number | null>
): { status: Ownership; lastSeq?: number; signal?: AbortSignal } {
  const [lease, setLease] = useState<Lease | null>(null);
  useEffect(() => {
    if (tripId === null || typeof navigator.locks?.request !== 'function') return;
    const driverLease = startDriverGpsLease(navigator.locks, tripId, () => !document.hidden, setLease, getSequence);
    driverLease.resume();
    window.addEventListener('pagehide', driverLease.pagehide);
    window.addEventListener('pageshow', driverLease.pageshow);
    document.addEventListener('visibilitychange', driverLease.visibilitychange);
    return () => {
      window.removeEventListener('pagehide', driverLease.pagehide);
      window.removeEventListener('pageshow', driverLease.pageshow);
      document.removeEventListener('visibilitychange', driverLease.visibilitychange);
      driverLease.stop();
    };
  }, [tripId, getSequence]);
  if (tripId === null || typeof navigator.locks?.request !== 'function') return { status: 'owner' };
  return lease?.id === tripId ? lease : { status: 'checking' };
}
