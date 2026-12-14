import { AnalyticsPrivacy } from '../../components/AnalyticsPrivacy';
import { ProductFeedback } from '../../components/ProductFeedback';
import { useIsDemo } from '../../lib/rolePath';
import { useRef, useState, type FormEvent } from 'react';
import { ApiError, api } from '../../lib/api';
import { useApiData } from '../../lib/useApiData';
import { Link } from 'react-router-dom';
import { ThemeToggle } from '../../components/auth/AuthLayout';
import { AsyncStatus, Notice, PageHeader, errText } from '../../components/admin/adminShared';
import { PASSWORD_CHANGE_PATH, useAuth } from '../../lib/auth';

/** Account, appearance and campus information for the signed-in administrator. College transport settings are saved on the server; appearance is local. */
export function SettingsPage() {
  const demo = useIsDemo();
  const { user } = useAuth();

  return (
    <div className="admin-page admin-management">
      <PageHeader title="Settings" lead="Your account, how the console looks on this device, and the campus it manages." />

      <section className="admin-card" aria-labelledby="account-heading">
        <h2 id="account-heading">Account</h2>
        {user ? (
          <dl className="admin-facts">
            <div><dt>Name</dt><dd>{user.fullName}</dd></div>
            <div><dt>Email</dt><dd>{user.email}</dd></div>
            <div><dt>Role</dt><dd>Administrator</dd></div>
          </dl>
        ) : (
          <AsyncStatus loading={false} error="Your account details are not available. Sign in again." empty={false} />
        )}
        {demo ? <p>Account passwords are not used in the demo.</p> : <div className="admin-row-actions">
          <Link className="admin-btn" to={PASSWORD_CHANGE_PATH}>Change password</Link>
        </div>}
      </section>

      {!demo && <section className="admin-card" aria-labelledby="appearance-heading">
        <h2 id="appearance-heading">Appearance</h2>
        <div className="admin-setting">
          <p>Use the dark theme on this device. Your choice is remembered in this browser.</p>
          <ThemeToggle />
        </div>
      </section>}

      <section className="admin-card" aria-labelledby="timezone-heading">
        <h2 id="timezone-heading">Time zone</h2>
        <p>Asia/Kolkata (all times are shown in this zone)</p>
      </section>

      <CampusSettings />
      <AnalyticsPrivacy />
      <ProductFeedback />
    </div>
  );
}

const validationMessages: Record<string, string> = {
  name: 'College name must be 1–120 characters.',
  transportEmail: 'Enter a valid transport contact email.',
  chatRetentionDays: 'Enter a whole number of days from 1 to 90.'
};

interface Campus {
  name: string;
  transportEmail: string | null;
  chatRetentionDays: number;
}

function CampusSettings() {
  const campus = useApiData<{ campus: Campus }>('/api/campus');
  const [draft, setDraft] = useState<Campus | null>(null);
  const saving = useRef(false);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<{ tone: 'success' | 'error'; text: string } | null>(null);
  const saved = campus.data?.campus;
  const current = draft ?? saved;
  const changes: Partial<Campus> = {};
  if (saved && current) {
    if (current.name.trim() !== saved.name) changes.name = current.name.trim();
    const email = current.transportEmail?.trim().toLowerCase() || null;
    if (email !== saved.transportEmail) changes.transportEmail = email;
    if (current.chatRetentionDays !== saved.chatRetentionDays) changes.chatRetentionDays = current.chatRetentionDays;
  }
  const dirty = Object.keys(changes).length > 0;

  function edit(next: Campus) {
    setDraft(next);
    setNotice(null);
  }

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!dirty || !current || saving.current) return;
    saving.current = true;
    setBusy(true);
    setNotice(null);
    try {
      const confirmed = await api<{ campus: Campus }>('PATCH', '/api/admin/campus', changes);
      campus.setData(confirmed);
      setDraft(null);
      setNotice({ tone: 'success', text: 'College settings saved.' });
    } catch (error) {
      // Keep the unsaved draft for retry and identify server-rejected fields (e.g. valid browser email but invalid server format).
      const reason = error instanceof ApiError && error.code === 'VALIDATION_FAILED' && Array.isArray(error.details)
        ? error.details.map((issue: { path?: string }) => validationMessages[issue.path ?? '']).filter(Boolean).join(' ') : '';
      setNotice({ tone: 'error', text: reason || errText(error) });
    } finally {
      saving.current = false;
      setBusy(false);
    }
  }

  return (
    <section className="admin-card" aria-labelledby="campus-heading">
      <h2 id="campus-heading">College transport</h2>
      {campus.error && <>
        <Notice tone="error">{campus.error}</Notice>
        <button className="admin-btn" type="button" disabled={campus.loading} onClick={campus.reload}>Retry loading settings</button>
      </>}
      {!current && !campus.error && <p role="status">Loading college settings…</p>}
      {current && <form className="admin-form" aria-label="College transport settings" aria-busy={busy} onSubmit={submit}>
        <label className="admin-field">College name <input required pattern={'.*\\S.*'} title="Enter a college name, not just spaces." maxLength={120} disabled={busy} value={current.name} onChange={(event) => edit({ ...current, name: event.target.value })} /></label>
        <label className="admin-field">Transport contact email <input type="email" maxLength={254} disabled={busy} value={current.transportEmail ?? ''} onChange={(event) => edit({ ...current, transportEmail: event.target.value })} /></label>
        <label className="admin-field">Chat message retention (days) <input type="number" required min={1} max={90} step={1} disabled={busy} value={current.chatRetentionDays || ''} onChange={(event) => edit({ ...current, chatRetentionDays: Number(event.target.value) })} /></label>
        <button className="admin-btn" type="submit" disabled={busy || !dirty}>{busy ? 'Saving…' : 'Save college settings'}</button>
      </form>}
      {notice && <Notice tone={notice.tone}>{notice.text}</Notice>}
    </section>
  );
}
