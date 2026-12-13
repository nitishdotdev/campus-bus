import { useEffect, useState } from 'react';
import { DEFAULT_THRESHOLDS, type FreshnessThresholds } from '@campusbus/shared';
import { api, isDemoPath } from './api';

// Freshness thresholds come from the server so that the client and server agree on
// LIVE / DEGRADED / STALE. The request is made once per page load and cached.
let cached: Promise<FreshnessThresholds> | null = null;

export function loadThresholds(): Promise<FreshnessThresholds> {
  if (isDemoPath()) return Promise.resolve(DEFAULT_THRESHOLDS);
  cached ??= api<{ thresholds: FreshnessThresholds }>('GET', '/api/config')
    .then((r) => r.thresholds)
    .catch(() => {
      cached = null;
      return DEFAULT_THRESHOLDS;
    });
  return cached;
}

export function useThresholds(): FreshnessThresholds {
  const [thresholds, setThresholds] = useState<FreshnessThresholds>(DEFAULT_THRESHOLDS);
  useEffect(() => {
    let active = true;
    void loadThresholds().then((t) => {
      if (active) setThresholds(t);
    });
    return () => {
      active = false;
    };
  }, []);
  return thresholds;
}
