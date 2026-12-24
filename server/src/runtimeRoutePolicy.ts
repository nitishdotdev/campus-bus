/** Exact method/path pairs that need the AuthBroker rather than a tenant data worker. */
export function isTenantBrokerRoute(method: string, route: string): boolean {
  const routes: Record<string, readonly string[]> = {
    GET: ['/auth/me', '/auth/student-colleges', '/analytics-consent'],
    POST: ['/auth/login', '/auth/signup', '/auth/logout', '/auth/change-password', '/auth/socket-ticket',
      '/auth/recovery-email', '/auth/account-link', '/auth/password-recovery/start',
      '/auth/password-recovery/verify', '/auth/password-recovery/reset', '/feedback', '/analytics-campaign'],
    PUT: ['/analytics-consent'],
    DELETE: ['/analytics-consent', '/feedback']
  };
  return routes[method]?.includes(route) ?? false;
}
