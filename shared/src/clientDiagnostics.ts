/** Top-level areas a route may report. Identifiers below the area are never kept. */
export const CLIENT_ROUTE_AREAS = ['signin', 'signup', 'choose-role', 'change-password', 'student', 'driver', 'admin'] as const;

/** The allowlisted area of a route path, or "other". Query strings, fragments and path identifiers are dropped. */
export function clientDiagnosticRouteArea(raw: string): string {
  const path = raw.split(/[?#]/, 1)[0] ?? '';
  const first = path.split('/').filter(Boolean)[0] ?? '';
  if (first === '') return '/';
  return (CLIENT_ROUTE_AREAS as readonly string[]).includes(first) ? `/${first}` : '/other';
}
