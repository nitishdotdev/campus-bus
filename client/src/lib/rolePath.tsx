import { createContext, useContext } from 'react';

/**
 * Prefix for dashboard links. Real dashboards use the empty prefix, so `/student/buses` stays `/student/buses`.
 * The public demo renders the same dashboard components under `/demo`, so their links point at `/demo/student/...`.
 */
export const PathBaseContext = createContext('');

export function usePath(): (path: string) => string {
  const base = useContext(PathBaseContext);
  return (path: string) => `${base}${path}`;
}

/** True while a public demo page is rendering the dashboard; real dashboards return false. */
export function useIsDemo(): boolean {
  return useContext(PathBaseContext) !== '';
}
