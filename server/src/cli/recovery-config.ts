/**
 * Connection string for the backup and restore drill. The drill has no built-in credential:
 * a missing or malformed value fails before any database is touched.
 */
export function recoveryBaseUrl(env: NodeJS.ProcessEnv): string {
  const value = env.RECOVERY_BASE_URL?.trim();
  if (!value) {
    throw new Error(
      'RECOVERY_BASE_URL is not set. Point it at a role that may create databases, for example ' +
      'postgres://USER:PASSWORD@127.0.0.1:5432/postgres. The drill does not supply a default credential.'
    );
  }
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    throw new Error('RECOVERY_BASE_URL is not a valid URL. Use the form postgres://USER:PASSWORD@HOST:PORT/postgres.');
  }
  if (url.protocol !== 'postgres:' && url.protocol !== 'postgresql:') {
    throw new Error('RECOVERY_BASE_URL must use the postgres:// scheme.');
  }
  if (!['127.0.0.1', '[::1]'].includes(url.hostname) || url.search || url.hash) {
    throw new Error('Recovery verification only accepts a disposable PostgreSQL on a loopback IP, with no URL options.');
  }
  return value;
}
