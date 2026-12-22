import { useEffect, useState, type FormEvent } from 'react';
import { ReauthDialog } from '../../components/platform/ReauthDialog';
import { ApiError, api } from '../../lib/api';
import { usePlatformAuth } from '../../lib/platformAuth';

const endpoint = '/api/super-admin/analytics/exclusions';
const labels = { test: 'Test account', demo: 'Demo account', synthetic: 'Synthetic fixture', smoke: 'Smoke test', internal: 'Internal account' } as const;
type Category = keyof typeof labels;
type Entry = { accountId: number; reason: Category; source: 'environment' | 'policy'; updatedAt: string | null };
type Rules = { configured: boolean; items: Entry[] };
type Change = { accountId: number; reason: Category } | { accountId: number; remove: true };

export function AnalyticsExclusions({ onChanged }: { onChanged: () => void }) {
  const { reportError } = usePlatformAuth();
  const [open, setOpen] = useState(false);
  const [revision, setRevision] = useState(0);
  const [response, setResponse] = useState<{ revision: number; rules: Rules | null }>();
  const [account, setAccount] = useState('');
  const [category, setCategory] = useState<Category>('test');
  const [pending, setPending] = useState<Change | null>(null);
  const [error, setError] = useState('');
  const [success, setSuccess] = useState('');
  const rules = response?.revision === revision ? response.rules : undefined;
  const fixed = rules?.items.filter((item) => item.source === 'environment') ?? [];
  const editable = rules?.items.filter((item) => item.source === 'policy') ?? [];
  useEffect(() => {
    if (!open) return;
    const controller = new AbortController();
    queueMicrotask(() => {
      if (controller.signal.aborted) return;
      void api<Rules>('GET', endpoint, undefined, controller.signal)
        .then((value) => { if (!controller.signal.aborted) setResponse({ revision, rules: value }); })
        .catch((e: unknown) => {
          if (!controller.signal.aborted && !reportError(e)) setResponse({ revision, rules: null });
        });
    });
    return () => controller.abort();
  }, [open, revision, reportError]);

  function review(event: FormEvent) {
    event.preventDefault();
    setError('');
    setSuccess('');
    const id = Number(account);
    if (!/^[1-9]\d*$/.test(account) || !Number.isSafeInteger(id)) {
      setError('Enter a valid numeric account ID.');
      return;
    }
    if (fixed.some((entry) => entry.accountId === id)) {
      setError('This account is already excluded by deployment configuration.');
      return;
    }
    setPending({ accountId: id, reason: category });
  }

  async function apply(change: Change) {
    try {
      await api<void>('remove' in change ? 'DELETE' : 'PUT', `${endpoint}/${change.accountId}`,
        'remove' in change ? undefined : { reason: change.reason });
      setSuccess('remove' in change ? 'Exclusion removed. Consent and eligibility still apply.' : 'Exclusion saved.');
      setAccount('');
      setRevision((value) => value + 1);
      onChanged();
    } catch (e) {
      if (!reportError(e)) {
        const code = e instanceof ApiError ? e.code : '';
        setError(code === 'ANALYTICS_EXCLUSION_IMMUTABLE' ? 'Deployment-managed exclusions cannot be edited here.'
          : code === 'ANALYTICS_ACCOUNT_NOT_FOUND' ? 'No account matches that ID. Check the identifier and try again.'
          : 'The change could not be saved. Refresh the rules before retrying.');
      }
    } finally {
      setPending(null);
    }
  }

  return <section className="card sa-analytics-exclusions" aria-labelledby="sa-exclusions-heading">
    <h2 id="sa-exclusions-heading" className="card-title">Analytics exclusions</h2>
    <p>Keep selected non-production and internal accounts out of growth reports. These rules do not grant consent, legal eligibility or platform access.</p>
    <button type="button" className="btn" aria-expanded={open} aria-controls="sa-exclusions-rules"
      onClick={() => { if (!open) setRevision((value) => value + 1); setOpen(!open); }}>
      {open ? 'Hide exclusion rules' : 'Manage exclusion rules'}
    </button>
    <div id="sa-exclusions-rules" hidden={!open}>
      {open && rules === undefined && <p role="status">Loading exclusion rules…</p>}
      {open && rules === null && <div>
        <p className="alert alert-error" role="status">Exclusion rules are unavailable. No changes can be made.</p>
        <button type="button" className="btn" onClick={() => setRevision((value) => value + 1)}>Retry loading rules</button>
      </div>}
      {open && rules && <>
        {!rules.configured && <p role="status">No deployment exclusion list is confirmed. Review configuration before enabling collection.</p>}
        <h3>Deployment exclusions</h3>
        <p>These cannot be edited here.</p>
        {fixed.length > 0 ? <ul aria-label="Deployment exclusions">{fixed.map(({ accountId }) =>
          <li key={accountId}>Account {accountId} · fixed</li>)}</ul> : <p>No deployment exclusions listed.</p>}
        <h3>Managed exclusions</h3>
        {editable.length > 0 ? <ul className="sa-exclusion-list" aria-label="Managed exclusions">{editable.map(({ accountId, reason }) =>
          <li key={accountId}><span>Account {accountId} · {labels[reason]}</span>
            <div>
              <button type="button" className="btn" aria-label={`Edit exclusion for account ${accountId}`}
                onClick={() => { setAccount(String(accountId)); setCategory(reason); setError(''); setSuccess(''); }}>Edit reason</button>
              <button type="button" className="btn" aria-label={`Remove exclusion for account ${accountId}`}
                onClick={() => { setError(''); setSuccess(''); setPending({ accountId, remove: true }); }}>Remove</button>
            </div>
          </li>)}</ul> : <p>No managed exclusions.</p>}
        <form className="sa-exclusion-form" onSubmit={review} noValidate aria-label="Set analytics exclusion">
          <label className="field">Account ID
            <input inputMode="numeric" autoComplete="off" maxLength={16} value={account} onChange={(event) => setAccount(event.target.value)} required />
          </label>
          <label className="field">Exclusion category
            <select value={category} onChange={(event) => setCategory(event.target.value as Category)}>
              {Object.entries(labels).map(([value, label]) => <option key={value} value={value}>{label}</option>)}
            </select>
          </label>
          <button className="btn" type="submit">Review exclusion</button>
        </form>
      </>}
      {open && error && <p className="alert alert-error" role="alert">{error}</p>}
      {open && success && <p role="status">{success}</p>}
    </div>
    {pending && <ReauthDialog onCancel={() => setPending(null)} onConfirmed={() => apply(pending)}>
      {'remove' in pending
        ? <p>Remove the managed exclusion for account {pending.accountId}? Deleted analytics will not be restored. This does not opt the account in or grant eligibility.</p>
        : <p>Exclude account {pending.accountId} as {labels[pending.reason]}. This clears collected analytics history and consent for this account, not its core records. Confirm only if the ID and category are correct.</p>}
    </ReauthDialog>}
  </section>;
}
