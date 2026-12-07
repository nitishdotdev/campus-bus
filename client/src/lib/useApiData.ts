import { useCallback, useEffect, useState } from 'react';
import { api } from './api';

interface Result<T> {
  path: string | null;
  data: T | null;
  error: string | null;
  loading: boolean;
}

/** Changing paths never displays data for the previous resource. A same-path refresh may retain it. */
export function useApiData<T>(path: string | null) {
  const [result, setResult] = useState<Result<T>>({ path: null, data: null, error: null, loading: false });
  const [version, setVersion] = useState(0);

  useEffect(() => {
    if (!path) {
      setResult({ path: null, data: null, error: null, loading: false });
      return;
    }
    const controller = new AbortController();
    setResult((old) => ({ path, data: old.path === path ? old.data : null, error: null, loading: true }));
    api<T>('GET', path, undefined, controller.signal)
      .then((data) => {
        if (!controller.signal.aborted) setResult({ path, data, error: null, loading: false });
      })
      .catch((error: Error) => {
        if (!controller.signal.aborted) setResult((old) => ({ ...old, path, error: error.message, loading: false }));
      });
    return () => controller.abort();
  }, [path, version]);

  const reload = useCallback(() => setVersion((v) => v + 1), []);
  return result.path === path ? { data: result.data, error: result.error, loading: result.loading, reload }
    : { data: null, error: null, loading: path !== null, reload };
}
