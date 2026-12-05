import { execFileSync } from 'node:child_process';
import { writeFileSync } from 'node:fs';

const sha = /^[a-f0-9]{40}$/;
const renderRevision = process.env.RENDER_GIT_COMMIT;
let checkoutRevision;
try {
  checkoutRevision = execFileSync('git', ['rev-parse', '--verify', 'HEAD'], {
    cwd: new URL('../', import.meta.url), encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe']
  }).trim();
} catch {
  // Render can also supply the checkout SHA when the build has no Git metadata.
}

if (renderRevision !== undefined && (!sha.test(renderRevision) || (checkoutRevision && renderRevision !== checkoutRevision))) {
  throw new Error('RENDER_GIT_COMMIT does not identify the API build checkout.');
}
const revision = checkoutRevision ?? renderRevision;
if ((revision !== undefined || process.env.RENDER === 'true') && !sha.test(revision ?? '')) {
  throw new Error('Unable to identify the API build revision.');
}
writeFileSync(new URL('../dist/release-revision', import.meta.url), revision ? `${revision}\n` : '');
