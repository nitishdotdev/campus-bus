import { useEffect, useState } from 'react';

type Ownership = 'checking' | 'standby' | 'owner';
type Lease = { id: number; status: Ownership; lastSeq?: number; signal?: AbortSignal };

/** Acquire only while visible; hiding a tab must not strand GPS in that tab. */
export function startDriverGpsLease(
  locks: LockManager | undefined,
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
    if (!locks) {
      // Still cancel on hide/release in browsers without the Locks API.
      setLease({ id: tripId, status: 'checking' });
      let timer: ReturnType<typeof setTimeout> | undefined;
      const bounded = new Promise<'timeout'>((resolve) => {
        timer = setTimeout(() => resolve('timeout'), 5_000);
        signal.addEventListener('abort', () => resolve('timeout'), { once: true });
      });
      void Promise.race([
        getSequence(tripId, signal).catch(() => undefined),
        bounded
      ]).then((lastSeq) => {
        clearTimeout(timer);
        if (signal.aborted) return;
        if (lastSeq === null) {
          stop();
          return;
        }
        setLease(typeof lastSeq === 'number'
          ? { id: tripId, status: 'owner', lastSeq, signal }
          : { id: tripId, status: 'owner', signal });
      });
      return;
    }
    const delayed = setTimeout(() => setLease({ id: tripId, status: 'standby' }), 500);
    signal.addEventListener('abort', () => clearTimeout(delayed), { once: true });

    let acquired = false;
    // Older engines can throw synchronously instead of rejecting the request.
    const request = async () => locks.request(key, { signal }, async () => {
      acquired = true;
      clearTimeout(delayed);
      if (signal.aborted) return;
      setLease({ id: tripId, status: 'checking' });
      // Read the current sequence after acquiring ownership, not when joining
      // the queue. Do not send the first fix using a previous tab's snapshot.
      // A granted Web Lock lasts until this callback settles. Release it on
      // hide even if a suspended tab's network read has not settled yet.
      const released = new Promise<null>(resolve => signal.addEventListener('abort', () => resolve(null), { once: true }));
      const lastSeq = await Promise.race([getSequence(tripId, signal), released]);
      if (signal.aborted) return;
      if (lastSeq === null) {
        stop();
        return;
      }
      setLease({ id: tripId, status: 'owner', lastSeq, signal });
      await released;
    });
    void request().catch(() => {
      clearTimeout(delayed);
      // A rejection *inside* the lock callback releases the lock. Never
      // promote that tab to an unprotected owner alongside the next waiter.
      if (acquired) {
        if (!signal.aborted) stop();
        return;
      }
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
    if (tripId === null) return;
    let locks: LockManager | undefined;
    try { locks = navigator.locks; } catch { /* Some private contexts deny access to this property. */ }
    const driverLease = startDriverGpsLease(locks, tripId, () => !document.hidden, setLease, getSequence);
    driverLease.resume();
    window.addEventListener('campusbus:driver-revoked', driverLease.stop);
    window.addEventListener('pagehide', driverLease.pagehide);
    window.addEventListener('pageshow', driverLease.pageshow);
    document.addEventListener('visibilitychange', driverLease.visibilitychange);
    return () => {
      window.removeEventListener('campusbus:driver-revoked', driverLease.stop);
      window.removeEventListener('pagehide', driverLease.pagehide);
      window.removeEventListener('pageshow', driverLease.pageshow);
      document.removeEventListener('visibilitychange', driverLease.visibilitychange);
      driverLease.stop();
    };
  }, [tripId, getSequence]);
  if (tripId === null) return { status: 'owner' };
  return lease?.id === tripId ? lease : { status: 'checking' };
}
