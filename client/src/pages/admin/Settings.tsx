import { useState } from 'react';
import { api } from '../../lib/api';
import { useApiData } from '../../lib/useApiData';
import { Link } from 'react-router-dom';
import { ThemeToggle } from '../../components/auth/AuthLayout';
import { AsyncStatus, PageHeader, Unsupported } from '../../components/admin/adminShared';
import { PASSWORD_CHANGE_PATH, useAuth } from '../../lib/auth';

/** Account, appearance and campus information for the signed-in administrator. Read-only apart from the theme. */
export function SettingsPage() {
  const { user } = useAuth();

  return (
    <div className="admin-page">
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
        <div className="admin-row-actions">
          <Link className="admin-btn" to={PASSWORD_CHANGE_PATH}>Change password</Link>
        </div>
      </section>

      <section className="admin-card" aria-labelledby="appearance-heading">
        <h2 id="appearance-heading">Appearance</h2>
        <div className="admin-setting">
          <p>Use the dark theme on this device. Your choice is remembered in this browser.</p>
          <ThemeToggle />
        </div>
      </section>

      <section className="admin-card" aria-labelledby="timezone-heading">
        <h2 id="timezone-heading">Time zone</h2>
        <p>Asia/Kolkata (all times are shown in this zone)</p>
      </section>

      <CampusSettings />

      <Unsupported title="Two-factor sign-in">
        Two-factor sign-in is not supported. Sign-in uses email and password only.
      </Unsupported>
    </div>
  );
}

interface Campus {
  name: string;
  transportEmail: string | null;
  chatRetentionDays: number;
}

function CampusSettings() {
  const campus = useApiData<{ campus: Campus }>('/api/campus');
  const [draft, setDraft] = useState<Campus | null>(null);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState('');
  const current = draft ?? campus.data?.campus;
  return (
    <section className="admin-card" aria-labelledby="campus-heading">
      <h2 id="campus-heading">College transport</h2>
      {campus.error && <p role="alert">{campus.error}</p>}
      {campus.loading && !current && <p role="status">Loading college settings…</p>}
      {current && <form className="admin-form" onSubmit={async (event) => {
        event.preventDefault();
        setBusy(true);
        try {
          await api('PATCH', '/api/admin/campus', { ...current, transportEmail: current.transportEmail?.trim() || null });
          setNotice('College settings saved.');
          campus.reload();
        } catch (error) {
          setNotice(error instanceof Error ? error.message : 'Could not save college settings.');
        } finally {
          setBusy(false);
        }
      }}>
        <label className="admin-field">College name <input required maxLength={120} value={current.name} onChange={(event) => setDraft({ ...current, name: event.target.value })} /></label>
        <label className="admin-field">Transport contact email <input type="email" maxLength={254} value={current.transportEmail ?? ''} onChange={(event) => setDraft({ ...current, transportEmail: event.target.value })} /></label>
        <label className="admin-field">Chat message retention (days) <input type="number" required min={1} max={90} value={current.chatRetentionDays || ''} onChange={(event) => setDraft({ ...current, chatRetentionDays: Number(event.target.value) })} /></label>
        <button className="admin-btn" type="submit" disabled={busy}>Save college settings</button>
      </form>}
      {notice && <p role="status">{notice}</p>}
    </section>
  );
}
