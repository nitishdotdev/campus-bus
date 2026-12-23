import { isEntrypoint } from './lib/entry.js';

/** Production is isolated by default; development alone uses the in-process fixture runtime. */
export async function start():Promise<void> {
  if (process.env.NODE_ENV === 'production') {
    const { startIsolatedRuntime } = await import('./runtimeSupervisor.js');
    return startIsolatedRuntime();
  }
  const { start: startLegacy } = await import('./legacyRuntime.js');
  return startLegacy();
}
if (isEntrypoint(import.meta.url, process.argv[1])) {
  start().catch((err:unknown)=>{
    console.error(err instanceof Error ? err.message : err);
    process.exit(1);
  });
}
