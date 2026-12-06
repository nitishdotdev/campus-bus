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

      <section className="admin-card" aria-labelledby="campus-heading">
        <h2 id="campus-heading">Campus</h2>
        <p>CampusBus currently supports one campus: RKGIT. Multi-campus is not supported.</p>
      </section>

      <Unsupported title="Notification preferences">
        No per-user notification settings exist yet. Alerts and announcements are shown in this console.
      </Unsupported>
      <Unsupported title="Two-factor sign-in">
        Two-factor sign-in is not supported. Sign-in uses email and password only.
      </Unsupported>
    </div>
  );
}
