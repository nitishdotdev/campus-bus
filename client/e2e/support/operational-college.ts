import { randomBytes, randomUUID } from 'node:crypto';
import pg from 'pg';
import { platformAdmin } from '../../../server/src/cli/platform-admin.ts';
import { hashPassword } from '../../../server/src/lib/passwords.ts';
import { base32Decode, stepAt, totpAt } from '../../../server/src/lib/totp.ts';

const origin = 'http://127.0.0.1:5173';
const platform = 'http://127.0.0.1:4000/api/super-admin';
const slugPrefix = 'ops-e2e-';

/** A test-only platform operator, using the same password, operator grant, enrollment token and MFA as a real operator.
 * Platform authentication deliberately runs outside browser tracing; never attach challenges or session data to CI. */
export async function operationalCollege() {
  const url = new URL(process.env.E2E_DATABASE_URL ?? 'postgres://postgres:postgres@127.0.0.1:5432/campusbus_e2e');
  if (!['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname) || url.pathname !== '/campusbus_e2e') {
    throw new Error('Operational fixtures require the dedicated loopback campusbus_e2e database');
  }
  const tag = randomUUID().slice(0, 12);
  const slug = slugPrefix + tag;
  const email = (role: string) => role + '-' + tag + '@campusbus.test';
  const operator = email('platform');
  const password = randomBytes(24).toString('base64url');
  const db = new pg.Client({ connectionString: url.href });
  await db.connect();
  let cookie = '', csrf = '';
  async function call(path: string, body: unknown, status: number, method = 'POST') {
    const res = await fetch(platform + path, { method, redirect: 'error',
      headers: { origin, 'content-type': 'application/json', ...(cookie ? { cookie, 'x-csrf-token': csrf } : {}) },
      body: JSON.stringify(body) });
    if (res.status !== status) throw new Error('Platform fixture: ' + method + ' ' + path + ' returned ' + res.status);
    const setCookie = res.headers.get('set-cookie');
    if (setCookie) cookie = setCookie.split(';')[0]!;
    return res.status === 204 ? undefined : res.json();
  }
  try {
    await db.query(`INSERT INTO public.users (college_id, role, full_name, email, password_hash)
      SELECT id, 'admin', 'Operational fixture operator', $1, $2 FROM public.colleges WHERE slug = 'existing-campus'`,
    [operator, await hashPassword(password)]);
    const env = { NODE_ENV: 'test', DATABASE_URL: url.href };
    const operatorInput = { readPassword: async () => password };
    await platformAdmin(['grant', '--email', operator], env, operatorInput);
    const authorization = await platformAdmin(['enroll-authorize', '--email', operator, '--confirm', operator], env, operatorInput);
    const enrollmentToken = authorization.split('\n').find(line => /^[A-Za-z0-9_-]{43}$/.test(line));
    if (!enrollmentToken) throw new Error('Test operator enrollment was not authorized');
    const { mfa } = await call('/login', { email: operator, password, enrollmentToken }, 200);
    const code = totpAt(base32Decode(mfa.enrollment.manualKey), stepAt(Date.now()));
    const auth = await call('/login/mfa', { challenge: mfa.challenge, code }, 200);
    csrf = auth.csrfToken;
    if (auth.scope !== 'platform' || !csrf || !cookie) throw new Error('No authenticated platform fixture session');
    const { college } = await call('/colleges', { name: 'Operational test college ' + tag, slug }, 201);
    if (college.status !== 'active') throw new Error('New college is not active');
    await call('/colleges/' + college.id + '/public-enrollment', { enabled: true }, 200, 'PUT');
    // College administrator already exists as a precondition. Real invitation delivery is a separate,
    // externally serviced gate: no external email or invented provider response in this test.
    const admin = await db.query(`INSERT INTO public.users (college_id, email, full_name, role, password_hash)
      SELECT $1, $2, 'Operational college admin', 'admin', password_hash FROM public.users
       WHERE email = 'admin@campusbus.test' RETURNING id`, [college.id, email('admin')]);
    if (admin.rowCount !== 1) throw new Error('E2E college admin fixture unavailable');
    // The platform session cookie lets a browser test drive the real Super Admin dashboard as this operator.
    return { slug, email, tag, name: college.name as string, platformCookie: cookie,
      lifecycle: (action: 'suspend' | 'reactivate') =>
        call('/colleges/' + college.id + '/lifecycle', { action, reason: 'Operational test' }, 200),
      close: async () => {
      await call('/colleges/' + college.id + '/public-enrollment', { enabled: false }, 200, 'PUT');
      await call('/logout', {}, 204);
    } };
  } finally {
    await db.end();
  }
}
