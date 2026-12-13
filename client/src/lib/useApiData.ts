import { useCallback, useEffect, useRef, useState } from 'react';
import { api, ApiError } from './api';

/** After this long without an answer, `slow` turns on so the page can say the server may be waking up. */
export const SLOW_NOTICE_MS = 5_000;

/**
 * Loads JSON from the API.
 * - `reload` re-runs the request. It is ignored while a request is already in flight, so repeated clicks cannot
 *   start overlapping requests.
 * - Only the newest request may change state. An answer for an earlier path or reload is dropped, and nothing
 *   is set after unmount.
 * - `slow` is advisory only: it never replaces data or the error, and it clears when the request settles.
 * - `errorCode` tells callers which kind of failure occurred (TIMEOUT, NETWORK, BACKEND_UNAVAILABLE, UNAUTHENTICATED …).
 */
export function useApiData<T>(path: string | null) {
  const [data, setData] = useState<T | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [errorCode, setErrorCode] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [slow, setSlow] = useState(false);
  const [version, setVersion] = useState(0);
  const pending = useRef<number | null>(null);
  const queuedInvalidation = useRef(false);
  const requestSeq = useRef(0);
  const mutationEpoch = useRef(0);

  useEffect(() => {
    if (!path) return;
    let cancelled = false;
    const id = ++requestSeq.current;
    const epoch = mutationEpoch.current;
    pending.current = id;
    setLoading(true);
    setSlow(false);
    const slowTimer = window.setTimeout(() => {
      if (!cancelled) setSlow(true);
    }, SLOW_NOTICE_MS);
    const settle = () => {
      window.clearTimeout(slowTimer);
      if (pending.current !== id) return;
      pending.current = null;
      if (queuedInvalidation.current) {
        queuedInvalidation.current = false;
        if (!cancelled) setVersion((v) => v + 1);
      }
    };
    api<T>('GET', path)
      .then((r) => {
        if (cancelled || mutationEpoch.current !== epoch) return;
        setData(r);
        setError(null);
        setErrorCode(null);
      })
      .catch((e: unknown) => {
        if (cancelled || mutationEpoch.current !== epoch) return;
        setError(e instanceof Error ? e.message : 'Something went wrong. Please try again.');
        setErrorCode(e instanceof ApiError ? e.code : 'UNKNOWN');
      })
      .finally(() => {
        settle();
        if (!cancelled) {
          setLoading(false);
          setSlow(false);
        }
      });
    return () => {
      cancelled = true;
      settle();
    };
  }, [path, version]);

  const reload = useCallback(() => {
    if (pending.current !== null) return;
    setVersion((v) => v + 1);
  }, []);
  // A socket signal may arrive after the server took its snapshot but before
  // the client received it. Coalesce these signals into a single trailing read.
  const invalidate = useCallback(() => {
    if (pending.current !== null) queuedInvalidation.current = true;
    else setVersion((v) => v + 1);
  }, []);
  // A mutation has settled. A GET started before it might still resolve afterwards.
  // Discard that response while preserving ordinary coalesced reads during polling.
  const reconcile = useCallback(() => {
    mutationEpoch.current++;
    invalidate();
  }, [invalidate]);
  return { data, error, errorCode, loading, slow, reload, invalidate, reconcile, setData };
}
