import { useCallback, useRef } from 'react';
import { ApiError } from '../lib/api';
import { usePlatformAuth } from './platformAuth';

export interface Pending {
  run: () => Promise<void>;
  onError: (message: string) => void;
}

/**
 * Runs a high-impact action. A session that expired ends the platform session. A REAUTH_REQUIRED answer
 * opens the step-up dialog, and the same action runs again once the operator has confirmed.
 */
export function useGuard(setPending: (p: Pending | null) => void) {
  const { reportError } = usePlatformAuth();
  // Only one sensitive action may be in flight. A second call while one is running is ignored, so a double click
  // or a repeated confirmation cannot execute the same administrative mutation twice.
  const inFlight = useRef(false);
  return useCallback(
    async (run: () => Promise<void>, onError: (message: string) => void) => {
      if (inFlight.current) return;
      inFlight.current = true;
      try {
        await run();
      } catch (err) {
        if (reportError(err)) return;
        if (err instanceof ApiError && err.code === 'REAUTH_REQUIRED') {
          setPending({ run, onError });
          return;
        }
        onError(err instanceof ApiError ? err.message : 'That did not work. Try again.');
      } finally {
        inFlight.current = false;
      }
    },
    [reportError, setPending]
  );
}
