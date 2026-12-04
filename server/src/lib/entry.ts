import path from 'node:path';
import { pathToFileURL } from 'node:url';

/**
 * True when the module at `metaUrl` is the process entry point.
 *
 * The naive check `import.meta.url === \`file://${process.argv[1]}\`` fails for any
 * path that needs URL encoding (spaces, '#', '%') and for Windows drive paths
 * (`C:\...` vs `file:///C:/...`). When it fails, the process exits 0 without
 * starting anything, so a deploy or migration looks successful but did nothing.
 * Comparing against the canonical file URL of the resolved argv path avoids that.
 */
export function isEntrypoint(metaUrl: string, argv1: string | undefined): boolean {
  if (!argv1) return false;
  return metaUrl === pathToFileURL(path.resolve(argv1)).href;
}
