// Standalone bootstrap: no app bundle, analytics, error reporting, iframe or
// externally loaded dependencies. Never render or persist authorization data.
const callbackPath = '/super-admin/search-authorization';
const endpoint = '/api/super-admin/search-authorization';
const wasReturn = !!location.search;
let returnReason = 'invalid_callback';
let reply = (() => {
  const params = new URLSearchParams(location.search);
  if (wasReturn) history.replaceState(null, '', callbackPath);
  const codes = params.getAll('code');
  const states = params.getAll('state');
  const errors = params.getAll('error');
  if (errors.length) {
    if (errors.length === 1 && !codes.length) {
      switch (errors[0]) {
        case 'access_denied': returnReason = 'provider_denied'; break;
        case 'invalid_scope': returnReason = 'provider_invalid_scope'; break;
        case 'redirect_uri_mismatch': returnReason = 'provider_redirect_mismatch'; break;
        case 'unauthorized_client': returnReason = 'provider_unauthorized_client'; break;
        default: returnReason = 'provider_error';
      }
    } else returnReason = 'provider_error';
    return null;
  }
  if (codes.length > 1 || states.length > 1) return null;
  const validCode = /^[A-Za-z0-9._~+/=-]{1,2048}$/.test(codes[0] ?? '');
  const validState = /^[A-Za-z0-9_-]{43}$/.test(states[0] ?? '');
  if (!states.length && validCode) returnReason = 'missing_state';
  else if (!codes.length && validState) returnReason = 'missing_code';
  else if (validCode && validState) return { code: codes[0], state: states[0] };
  return null;
})();
const returnMessages = {
  provider_denied: 'Bing authorization was not approved (provider_denied).',
  provider_invalid_scope: 'Bing rejected the requested scope (provider_invalid_scope).',
  provider_redirect_mismatch: 'Bing rejected the registered callback (provider_redirect_mismatch).',
  provider_unauthorized_client: 'Bing rejected the OAuth client (provider_unauthorized_client).',
  provider_error: 'Bing returned an authorization error (provider_error).',
  missing_state: 'Bing did not return the required request binding (missing_state).',
  missing_code: 'Bing did not return an authorization code (missing_code).',
  invalid_callback: 'Bing returned an invalid authorization response (invalid_callback).',
};

const status = document.getElementById('status');
const form = document.getElementById('authorize');
const password = document.getElementById('password');
const otp = document.getElementById('otp');
const begin = document.getElementById('begin');
const finish = document.getElementById('finish');
const google = document.getElementById('google');
const copy = document.getElementById('copy');
let csrf = '';
let handoff = null;
let working = false;
let timeout;

async function request(path, body) {
  const response = await fetch(path, {
    ...(body === undefined ? {} : { method: 'POST', body: JSON.stringify(body),
      headers: { 'Content-Type': 'application/json', 'X-CSRF-Token': csrf } }),
    credentials: 'same-origin', cache: 'no-store', referrerPolicy: 'no-referrer', redirect: 'error'
  });
  if (response.status === 204) return {};
  const value = await response.json();
  if (!response.ok) throw new Error(typeof value.error?.message === 'string' ? value.error.message : 'The request was refused.');
  return value;
}

async function finishVerification(action) {
  const passwordValue = password.value;
  const otpValue = otp.value;
  password.value = '';
  otp.value = '';
  await request('/api/super-admin/reauth', { password: passwordValue, code: otpValue });
  if (action === 'begin') {
    const response = await request(endpoint + '/bing/start', {});
    const url = new URL(response.authorize);
    if (url.origin !== 'https://www.bing.com' || url.pathname !== '/webmasters/oauth/authorize'
      || url.searchParams.get('scope') !== 'Webmaster.read') throw new Error('Bing authorization URL could not be verified.');
    location.assign(url.href);
  } else if (action === 'finish') {
    if (!reply) throw new Error('This Bing authorization has expired. Start again.');
    const payload = reply;
    reply = null;
    finish.hidden = true;
    const result = await request(endpoint + '/bing/complete', payload);
    handoff = result.refreshToken;
    copy.hidden = false;
    form.hidden = true;
    status.textContent = result.reportRows
      ? `Bing accepted the refresh grant and returned ${result.reportRows} report rows.`
      : 'Bing accepted the refresh grant. The report has no rows yet.';
    timeout = setTimeout(() => {
      handoff = null;
      copy.hidden = true;
      status.textContent = 'The copy window ended. Reload this page to authorize again.';
    }, 45_000);
  } else if (action === 'google') {
    const summary = await request(endpoint + '/google/check', {});
    status.textContent = summary.status === 'verified'
      ? `Google accepted the stored refresh grant and returned ${summary.rowCount} report rows.`
      : `Google verification did not pass (${summary.status}).`;
  }
}

form.addEventListener('submit', async (event) => {
  event.preventDefault();
  const action = event.submitter?.value;
  if (working || !['begin', 'finish', 'google'].includes(action)) return;
  working = true;
  status.textContent = 'Verifying authorization…';
  try {
    await finishVerification(action);
  } catch (error) {
    status.textContent = error instanceof Error ? error.message : 'Verification could not be completed.';
    if (!reply && action === 'finish') begin.hidden = false;
  } finally {
    working = false;
  }
});

copy.addEventListener('click', async () => {
  if (!handoff) return;
  const value = handoff;
  handoff = null;
  clearTimeout(timeout);
  copy.hidden = true;
  try {
    await navigator.clipboard.writeText(value);
    status.textContent = 'Copied once. Paste directly into SEARCH_BING_REFRESH_TOKEN in private production Render settings. Clear your clipboard afterward.';
  } catch {
    status.textContent = 'Clipboard access was blocked. No token was shown or retained. Reload to authorize again.';
  }
});
window.addEventListener('pagehide', () => { reply = null; handoff = null; csrf = ''; clearTimeout(timeout); });
setTimeout(() => { reply = null; finish.hidden = true; }, 4 * 60_000);

try {
  if (location.origin !== 'https://mycampusbus.vercel.app' || location.pathname !== callbackPath) throw new Error('wrong origin');
  const session = await request('/api/auth/me');
  if (session.scope !== 'platform' || !session.platformAccess || !session.csrfToken) throw new Error('no session');
  csrf = session.csrfToken;
  const checks = await request(endpoint);
  begin.hidden = !checks.bingReady || !!reply;
  finish.hidden = !checks.bingReady || !reply;
  google.hidden = !checks.googleReady;
  form.hidden = begin.hidden && finish.hidden && google.hidden;
  status.textContent = reply ? 'Confirm your identity to verify Bing’s read-only grant.'
    : wasReturn ? returnMessages[returnReason]
    : form.hidden ? 'No search authorization action is available.' : 'Choose an authorization action.';
} catch {
  status.textContent = 'Search authorization is inactive or requires a current Super Admin session.';
}
