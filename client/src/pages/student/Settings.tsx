import { Link } from 'react-router-dom';
import { useAuth } from '../../lib/auth';
import { applyTheme, currentTheme } from '../../components/student/StudentLayout';
import { useState } from 'react';

/**
 * Account settings the server supports: account details, theme on this device, and the
 * password change flow. Notification and profile preferences are not offered because the
 * backend does not store them.
 */
export function StudentSettingsPage() {
  const { user } = useAuth();
  const [theme, setTheme] = useState<'light' | 'dark'>(() => currentTheme());

  const choose = (next: 'light' | 'dark') => {
    applyTheme(next);
    setTheme(next);
  };

  return (
    <section className="nb-page" aria-labelledby="settings-title">
      <h1 id="settings-title" className="nb-page-title">Settings</h1>

      <section className="nb-panel nb-form-panel" aria-labelledby="account-heading">
        <header className="nb-panel-head nb-sky">
          <h2 id="account-heading">Account</h2>
        </header>
        <dl className="nb-kv nb-kv-wide">
          <div>
            <dt>Name</dt>
            <dd>{user?.fullName}</dd>
          </div>
          <div>
            <dt>Email</dt>
            <dd>{user?.email}</dd>
          </div>
          <div>
            <dt>Role</dt>
            <dd>Student</dd>
          </div>
        </dl>
        <p><Link className="nb-btn" to="/account/password">Change password</Link></p>
      </section>

      <section className="nb-panel nb-form-panel" aria-labelledby="theme-heading">
        <header className="nb-panel-head nb-yellow">
          <h2 id="theme-heading">Theme</h2>
        </header>
        <fieldset className="nb-fieldset">
          <legend className="sr-only">Choose a theme for this device</legend>
          <label className="nb-radio">
            <input type="radio" name="theme" value="light" checked={theme === 'light'} onChange={() => choose('light')} />
            Light
          </label>
          <label className="nb-radio">
            <input type="radio" name="theme" value="dark" checked={theme === 'dark'} onChange={() => choose('dark')} />
            Dark
          </label>
        </fieldset>
        <p className="nb-fineprint">The theme is saved on this device only.</p>
      </section>
    </section>
  );
}
